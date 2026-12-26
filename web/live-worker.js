import createResonatorModule from "./resonator.js";

const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;

let module;
let bank = 0;
let binCount = 0;
let inputPointer = 0;
let outputPointer = 0;

function releaseBank() {
  if (!module) return;
  if (bank) module._rb_destroy(bank);
  if (inputPointer) module._rb_free(inputPointer);
  if (outputPointer) module._rb_free(outputPointer);
  bank = 0;
  inputPointer = 0;
  outputPointer = 0;
}

function alphaForFrequency(frequency, sampleRate) {
  return 1 - Math.exp(-frequency / (sampleRate * Math.log10(1 + frequency)));
}

function configureBank(sampleRate, requestedCount) {
  releaseBank();
  binCount = requestedCount;
  const highFrequency = Math.min(HIGH_FREQUENCY, sampleRate * 0.45);
  const frequencies = new Float32Array(binCount);
  const alphas = new Float32Array(binCount);
  const betas = new Float32Array(binCount);
  const ratio = highFrequency / LOW_FREQUENCY;

  console.log(binCount, LOW_FREQUENCY, highFrequency);
  for (let i = 0; i < binCount; i += 1) {
    frequencies[i] = LOW_FREQUENCY * ratio ** (i / (binCount - 1));
    alphas[i] = alphaForFrequency(frequencies[i], sampleRate);
    betas[i] = alphas[i];
    console.log(i, frequencies[i]);
  }

  const frequencyPointer = module._rb_alloc_f32(binCount);
  const alphaPointer = module._rb_alloc_f32(binCount);
  const betaPointer = module._rb_alloc_f32(binCount);
  if (!frequencyPointer || !alphaPointer || !betaPointer) {
    if (frequencyPointer) module._rb_free(frequencyPointer);
    if (alphaPointer) module._rb_free(alphaPointer);
    if (betaPointer) module._rb_free(betaPointer);
    throw new Error("Could not allocate resonator configuration.");
  }

  module.HEAPF32.set(frequencies, frequencyPointer >>> 2);
  module.HEAPF32.set(alphas, alphaPointer >>> 2);
  module.HEAPF32.set(betas, betaPointer >>> 2);
  bank = module._rb_create(
    frequencyPointer,
    alphaPointer,
    betaPointer,
    binCount,
    sampleRate,
    1024,
  );
  module._rb_free(frequencyPointer);
  module._rb_free(alphaPointer);
  module._rb_free(betaPointer);
  if (!bank)
    throw new Error("The resonator bank rejected the microphone sample rate.");

  inputPointer = module._rb_alloc_f32(512);
  outputPointer = module._rb_alloc_f32(binCount);
  if (!inputPointer || !outputPointer) {
    releaseBank();
    throw new Error("Could not allocate live audio buffers.");
  }
  return frequencies;
}

self.onmessage = async (event) => {
  const message = event.data;
  try {
    if (message.type === "configure") {
      const frequencies = configureBank(message.sampleRate, message.binCount);
      self.postMessage(
        {
          type: "configured",
          frequencies: frequencies.buffer,
          sampleRate: message.sampleRate,
        },
        [frequencies.buffer],
      );
      return;
    }

    if (message.type === "reset") {
      if (bank) module._rb_reset(bank);
      return;
    }

    if (message.type === "samples" && bank) {
      const samples = new Float32Array(message.buffer);
      module.HEAPF32.set(samples, inputPointer >>> 2);
      const frames = module._rb_process_block(
        bank,
        inputPointer,
        samples.length,
        samples.length,
        outputPointer,
        binCount,
      );
      if (frames !== 1)
        throw new Error(
          "The resonator bank could not process a live audio block.",
        );
      const power = module.HEAPF32.slice(
        outputPointer >>> 2,
        (outputPointer >>> 2) + binCount,
      );
      self.postMessage({ type: "spectrum", power: power.buffer }, [
        power.buffer,
      ]);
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
    typeof module._rb_process_block !== "function"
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
