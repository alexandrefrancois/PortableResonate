import createResonatorModule from "./resonator.js";

const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;

let module;
let bank = 0;
let bankIsTracking = false;
let binCount = 0;
let inputPointer = 0;
let outputPointer = 0;
let trackedFrequencyPointer = 0;

function releaseBank() {
  if (!module) return;
  if (bank) {
    if (bankIsTracking) module._trb_destroy(bank);
    else module._rb_destroy(bank);
  }
  if (inputPointer) module._wasm_free(inputPointer);
  if (outputPointer) module._wasm_free(outputPointer);
  if (trackedFrequencyPointer) module._wasm_free(trackedFrequencyPointer);
  bank = 0;
  inputPointer = 0;
  outputPointer = 0;
  trackedFrequencyPointer = 0;
}

function alphaForFrequency(frequency, sampleRate) {
  return 1 - Math.exp(-frequency / (sampleRate * Math.log10(1 + frequency)));
}

function configureBank(sampleRate, requestedCount, tracking, thresholdDb = -60) {
  releaseBank();
  binCount = requestedCount;
  bankIsTracking = tracking === true;
  tracking = bankIsTracking;
  const highFrequency = Math.min(HIGH_FREQUENCY, sampleRate * 0.45);
  const frequencies = new Float32Array(binCount);
  const alphas = new Float32Array(binCount);
  const betas = new Float32Array(binCount);
  const gammas = new Float32Array(binCount);
  const ratio = highFrequency / LOW_FREQUENCY;

  console.log(binCount, LOW_FREQUENCY, highFrequency);
  for (let i = 0; i < binCount; i += 1) {
    frequencies[i] = LOW_FREQUENCY * ratio ** (i / (binCount - 1));
    alphas[i] = alphaForFrequency(frequencies[i], sampleRate);
    betas[i] = alphas[i];
    gammas[i] = alphas[i] * 0.5;
  }

  const frequencyPointer = module._wasm_alloc_f32(binCount);
  const alphaPointer = module._wasm_alloc_f32(binCount);
  const betaPointer = module._wasm_alloc_f32(binCount);
  const gammaPointer = tracking ? module._wasm_alloc_f32(binCount) : 0;
  if (!frequencyPointer || !alphaPointer || !betaPointer || (tracking && !gammaPointer)) {
    if (frequencyPointer) module._wasm_free(frequencyPointer);
    if (alphaPointer) module._wasm_free(alphaPointer);
    if (betaPointer) module._wasm_free(betaPointer);
    if (gammaPointer) module._wasm_free(gammaPointer);
    throw new Error("Could not allocate resonator configuration.");
  }

  module.HEAPF32.set(frequencies, frequencyPointer >>> 2);
  module.HEAPF32.set(alphas, alphaPointer >>> 2);
  module.HEAPF32.set(betas, betaPointer >>> 2);
  if (tracking) {
    module.HEAPF32.set(gammas, gammaPointer >>> 2);
    const powerReferenceAlpha = 1 - Math.exp(-1 / sampleRate);
    bank = module._trb_create(
      frequencyPointer,
      alphaPointer,
      betaPointer,
      gammaPointer,
      binCount,
      sampleRate,
      thresholdDb,
      powerReferenceAlpha,
      1024,
    );
  } else {
    bank = module._rb_create(
      frequencyPointer,
      alphaPointer,
      betaPointer,
      binCount,
      sampleRate,
      1024,
    );
  }
  module._wasm_free(frequencyPointer);
  module._wasm_free(alphaPointer);
  module._wasm_free(betaPointer);
  if (gammaPointer) module._wasm_free(gammaPointer);
  if (!bank)
    throw new Error("The resonator bank rejected the microphone sample rate.");

  inputPointer = module._wasm_alloc_f32(512);
  outputPointer = module._wasm_alloc_f32(binCount);
  trackedFrequencyPointer = tracking ? module._wasm_alloc_f32(binCount) : 0;
  if (!inputPointer || !outputPointer || (tracking && !trackedFrequencyPointer)) {
    releaseBank();
    throw new Error("Could not allocate live audio buffers.");
  }
  return { frequencies, tracking };
}

self.onmessage = async (event) => {
  const message = event.data;
  try {
    if (message.type === "configure") {
      const configuredBank = configureBank(
        message.sampleRate,
        message.binCount,
        message.tracking,
        message.thresholdDb,
      );
      self.postMessage(
        {
          type: "configured",
          frequencies: configuredBank.frequencies.buffer,
          sampleRate: message.sampleRate,
          tracking: configuredBank.tracking,
        },
        [configuredBank.frequencies.buffer],
      );
      return;
    }

    if (message.type === "reset") {
      if (bank) {
        if (bankIsTracking) module._trb_reset(bank);
        else module._rb_reset(bank);
      }
      return;
    }

    if (message.type === "samples" && bank) {
      const samples = new Float32Array(message.buffer);
      module.HEAPF32.set(samples, inputPointer >>> 2);
      let frames;
      let trackedFrequencies = null;
      if (bankIsTracking) {
        frames = module._trb_process_block(
          bank,
          inputPointer,
          samples.length,
          samples.length,
          outputPointer,
          binCount,
        );
        if (module._trb_copy_frequencies(bank, trackedFrequencyPointer, binCount) !== 0)
          throw new Error("The tracking bank could not read tracked frequencies.");
        trackedFrequencies = module.HEAPF32.slice(
          trackedFrequencyPointer >>> 2,
          (trackedFrequencyPointer >>> 2) + binCount,
        );
      } else {
        frames = module._rb_process_block(
          bank,
          inputPointer,
          samples.length,
          samples.length,
          outputPointer,
          binCount,
        );
      }
      if (frames !== 1)
        throw new Error(
          "The resonator bank could not process a live audio block.",
        );
      const power = module.HEAPF32.slice(
        outputPointer >>> 2,
        (outputPointer >>> 2) + binCount,
      );
      const response = {
        type: "spectrum",
        power: power.buffer,
        sampleCount: samples.length,
      };
      if (bankIsTracking)
        response.smoothedPeakPower = module._trb_smoothed_peak_power(bank);
      const transfers = [power.buffer];
      if (trackedFrequencies) {
        response.frequencies = trackedFrequencies.buffer;
        transfers.push(trackedFrequencies.buffer);
      }
      self.postMessage(response, transfers);
    }
  } catch (error) {
    self.postMessage({ type: "error", message: error.message });
  }
};

try {
  module = await createResonatorModule();
  if (
    !module.HEAPF32 ||
    typeof module._rb_create !== "function" ||
    typeof module._rb_destroy !== "function" ||
    typeof module._rb_reset !== "function" ||
    typeof module._rb_process_block !== "function" ||
    typeof module._trb_create !== "function" ||
    typeof module._trb_destroy !== "function" ||
    typeof module._trb_reset !== "function" ||
    typeof module._trb_process_block !== "function" ||
    typeof module._trb_copy_frequencies !== "function" ||
    typeof module._trb_smoothed_peak_power !== "function" ||
    typeof module._wasm_alloc_f32 !== "function" ||
    typeof module._wasm_free !== "function"
  ) {
    throw new Error(
      "This WASM build is missing exported functions or HEAPF32; rebuild it using the README command.",
    );
  }
  self.postMessage({ type: "module-ready" });
} catch (error) {
  self.postMessage({
    type: "error",
    message: `WASM load failed: ${error.message}`,
  });
}
