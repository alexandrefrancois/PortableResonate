import createResonatorModule from "./resonator.js";

const SAMPLE_RATE = 48000;
const SIGNAL_SECONDS = 1;
const TONE_MIN_FREQUENCY = 50;
const TONE_MAX_FREQUENCY = 8500;
const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;
const TRACKING_BAND_HEIGHT = 104;
const POWER_PLOT_MAX = 1.1;

const statusLabel = document.querySelector("#engine-status");
const frequencySlider = document.querySelector("#tone-frequency");
const frequencyValue = document.querySelector("#frequency-value");
const bankSizeSelect = document.querySelector("#bank-size");
const modeSelect = document.querySelector("#bank-mode");
const trackingThreshold = document.querySelector("#tracking-threshold");
const trackingThresholdValue = document.querySelector("#tracking-threshold-value");
// const analyzeButton = document.querySelector("#analyze");
const peakReadout = document.querySelector("#peak-readout");
const canvas = document.querySelector("#response-chart");
const context = canvas.getContext("2d");

let module;
let bank = 0;
let bankIsTracking = false;
let binCount = 0;
let inputPointer = 0;
let outputPointer = 0;
let trackedFrequencyPointer = 0;
let frequencies = [];
let lastPower = null;
let lastTrackedFrequencies = null;
let selectedThresholdDb = Number(trackingThreshold.value);

function toneFrequencyFromSlider(position) {
  const normalizedPosition = Number(position) / 1000;
  return TONE_MIN_FREQUENCY * (TONE_MAX_FREQUENCY / TONE_MIN_FREQUENCY) ** normalizedPosition;
}

function formatToneFrequency(frequency) {
  return `${Math.round(frequency).toLocaleString()} Hz`;
}

function makeLogFrequencies(count) {
  const result = new Float32Array(count);
  const ratio = HIGH_FREQUENCY / LOW_FREQUENCY;
  for (let i = 0; i < count; i += 1) {
    result[i] = LOW_FREQUENCY * ratio ** (i / (count - 1));
  }
  return result;
}

function alphaForFrequency(frequency) {
  return 1 - Math.exp(-frequency / (SAMPLE_RATE * Math.log10(1 + frequency)));
}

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

function makeBank(count) {
  releaseBank();
  binCount = count;
  bankIsTracking = modeSelect.checked;
  frequencies = makeLogFrequencies(count);
  const alphas = new Float32Array(count);
  const betas = new Float32Array(count);
  const gammas = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    alphas[i] = alphaForFrequency(frequencies[i]);
    betas[i] = alphas[i];
    gammas[i] = alphas[i] * 0.5;
  }

  const frequencyPointer = module._wasm_alloc_f32(count);
  const alphaPointer = module._wasm_alloc_f32(count);
  const betaPointer = module._wasm_alloc_f32(count);
  const gammaPointer = bankIsTracking ? module._wasm_alloc_f32(count) : 0;
  if (!frequencyPointer || !alphaPointer || !betaPointer || (bankIsTracking && !gammaPointer)) {
    if (frequencyPointer) module._wasm_free(frequencyPointer);
    if (alphaPointer) module._wasm_free(alphaPointer);
    if (betaPointer) module._wasm_free(betaPointer);
    if (gammaPointer) module._wasm_free(gammaPointer);
    throw new Error(
      "Could not allocate the bank configuration in WebAssembly memory.",
    );
  }

  // Refresh the heap view after allocations because memory growth can replace it.
  module.HEAPF32.set(frequencies, frequencyPointer >>> 2);
  module.HEAPF32.set(alphas, alphaPointer >>> 2);
  module.HEAPF32.set(betas, betaPointer >>> 2);
  if (bankIsTracking) {
    module.HEAPF32.set(gammas, gammaPointer >>> 2);
    const powerReferenceAlpha = 1 - Math.exp(-1 / SAMPLE_RATE);
    bank = module._trb_create(
      frequencyPointer,
      alphaPointer,
      betaPointer,
      gammaPointer,
      count,
      SAMPLE_RATE,
      selectedThresholdDb,
      powerReferenceAlpha,
      1024,
    );
  } else {
    bank = module._rb_create(
      frequencyPointer,
      alphaPointer,
      betaPointer,
      count,
      SAMPLE_RATE,
      1024,
    );
  }
  module._wasm_free(frequencyPointer);
  module._wasm_free(alphaPointer);
  module._wasm_free(betaPointer);
  if (gammaPointer) module._wasm_free(gammaPointer);
  if (!bank) throw new Error("The resonator bank rejected its configuration.");

  inputPointer = module._wasm_alloc_f32(SAMPLE_RATE * SIGNAL_SECONDS);
  outputPointer = module._wasm_alloc_f32(count);
  trackedFrequencyPointer = bankIsTracking ? module._wasm_alloc_f32(count) : 0;
  if (!inputPointer || !outputPointer || (bankIsTracking && !trackedFrequencyPointer)) {
    releaseBank();
    throw new Error(
      "Could not allocate the demo audio buffers in WebAssembly memory.",
    );
  }
}

function drawEmptyChart() {
  drawChart(null);
}

function frequencyToX(frequency, left, plotWidth) {
  const boundedFrequency = Math.max(
    LOW_FREQUENCY,
    Math.min(HIGH_FREQUENCY, frequency),
  );
  const position =
    Math.log(boundedFrequency / LOW_FREQUENCY) /
    Math.log(HIGH_FREQUENCY / LOW_FREQUENCY);
  return left + position * plotWidth;
}

function drawChart(power) {
  if (power) lastPower = power;
  const tracking = modeSelect.checked;
  canvas.classList.toggle("tracking-chart", tracking);
  const pixelRatio = window.devicePixelRatio || 1;
  const bounds = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.floor(bounds.width * pixelRatio));
  canvas.height = Math.max(1, Math.floor(bounds.height * pixelRatio));
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  const width = bounds.width;
  const height = bounds.height;
  const left = 42;
  const right = width - 12;
  const top = 10;
  const bottom = height - (tracking ? TRACKING_BAND_HEIGHT : 14);
  const plotWidth = right - left;
  const plotHeight = bottom - top;

  context.clearRect(0, 0, width, height);
  context.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  context.textAlign = "right";
  context.textBaseline = "middle";

  for (const value of [0, 0.25, 0.5, 0.75, 1, POWER_PLOT_MAX]) {
    const y = bottom - (value / POWER_PLOT_MAX) * plotHeight;
    context.strokeStyle = "#e5e1e9";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillStyle = "#79727f";
    context.fillText(value.toFixed(value % 1 === 0 ? 1 : 2), left - 9, y);
  }

  if (!power) {
    context.fillStyle = "#78717d";
    context.textAlign = "center";
    context.fillText(
      "Choose a tone and analyze to reveal its resonances",
      left + plotWidth / 2,
      top + plotHeight / 2,
    );
    drawTrackingConnectors(left, bottom, height, plotWidth);
    return;
  }

  let maxPower = 0;
  let peakIndex = 0;
  for (let i = 0; i < power.length; i += 1) {
    if (power[i] > maxPower) {
      maxPower = power[i];
      peakIndex = i;
    }
  }

  const barWidth = Math.max(1, plotWidth / binCount - 1);
  for (let i = 0; i < binCount; i += 1) {
    const normalizedPower = maxPower > 0 ? Math.min(1, power[i] / maxPower) : 0;
    const barHeight = (normalizedPower / POWER_PLOT_MAX) * plotHeight;

    const frequency = lastTrackedFrequencies
      ? lastTrackedFrequencies[i]
      : frequencies[i];
    const x = frequencyToX(frequency, left, plotWidth);
    const y = bottom - barHeight;
    const gradient = context.createLinearGradient(0, y, 0, bottom);
    gradient.addColorStop(0, i === peakIndex ? "#563080" : "#9b80bd");
    gradient.addColorStop(1, "#b9a8ce");
    context.fillStyle = gradient;
    context.fillRect(x - barWidth / 2, y, barWidth, barHeight);
  }

  const peakFrequency = frequencies[peakIndex];
  const peakResonantFrequency = lastTrackedFrequencies
    ? lastTrackedFrequencies[peakIndex]
    : peakFrequency;
  const markerX = frequencyToX(peakResonantFrequency, left, plotWidth);
  context.setLineDash([4, 4]);
  context.strokeStyle = "#563080";
  context.beginPath();
  context.moveTo(markerX, top);
  context.lineTo(markerX, bottom);
  context.stroke();
  context.setLineDash([]);
  drawTrackingConnectors(left, bottom, height, plotWidth);
  const frequencyReadout = lastTrackedFrequencies
    ? `Natural ${peakFrequency.toFixed(1)} Hz · resonant ${peakResonantFrequency.toFixed(1)} Hz`
    : `Frequency ${peakFrequency.toFixed(1)} Hz`;
  peakReadout.textContent = `Peak ${frequencyReadout} · power ${maxPower.toExponential(2)}`;
}

function drawTrackingConnectors(left, plotBottom, height, plotWidth) {
  if (!modeSelect.checked) return;

  const right = left + plotWidth;
  const bandTop = plotBottom + 8;
  const connectorTop = bandTop + 20;
  const connectorHeight = Math.max(1, height - connectorTop - 5);
  const naturalY = connectorTop + connectorHeight / 2;

  context.strokeStyle = "#e5e1e9";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(left, bandTop);
  context.lineTo(right, bandTop);
  context.stroke();

  context.fillStyle = "#79727f";
  context.font = "10px Arial, Helvetica, sans-serif";
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText("Natural frequency → tracked frequency", left, naturalY + 12);

  if (!frequencies.length || !lastTrackedFrequencies) return;
  const count = Math.min(frequencies.length, lastTrackedFrequencies.length);
  for (let i = 0; i < count; i += 1) {
    const naturalX = frequencyToX(frequencies[i], left, plotWidth);
    const trackedX = frequencyToX(lastTrackedFrequencies[i], left, plotWidth);
    context.globalAlpha = 0.24;
    context.strokeStyle = "#8a70a8";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(naturalX, naturalY);
    context.lineTo(trackedX, plotBottom);
    context.stroke();
    context.globalAlpha = 0.75;
    context.fillStyle = "#563080";
    context.fillRect(naturalX - 1, naturalY - 1, 2, 2);
    context.fillRect(trackedX - 1, plotBottom - 1, 2, 2);
  }
  context.globalAlpha = 1;
}

function analyze() {
  if (!bank) return;
  const toneFrequency = toneFrequencyFromSlider(frequencySlider.value);
  frequencyValue.textContent = formatToneFrequency(toneFrequency);
  const sampleCount = SAMPLE_RATE * SIGNAL_SECONDS;
  const heap = module.HEAPF32;
  const start = inputPointer >>> 2;
  for (let i = 0; i < sampleCount; i += 1) {
    heap[start + i] = Math.sin((2 * Math.PI * toneFrequency * i) / SAMPLE_RATE);
  }

  let frames;
  if (bankIsTracking) {
    module._trb_reset(bank);
    frames = module._trb_process_block(
      bank,
      inputPointer,
      sampleCount,
      sampleCount,
      outputPointer,
      binCount,
    );
    if (module._trb_copy_frequencies(bank, trackedFrequencyPointer, binCount) !== 0)
      throw new Error("The WASM bank failed to read tracked frequencies.");
    lastTrackedFrequencies = module.HEAPF32.slice(
      trackedFrequencyPointer >>> 2,
      (trackedFrequencyPointer >>> 2) + binCount,
    );
  } else {
    module._rb_reset(bank);
    frames = module._rb_process_block(
      bank,
      inputPointer,
      sampleCount,
      sampleCount,
      outputPointer,
      binCount,
    );
    lastTrackedFrequencies = null;
  }
  if (frames !== 1)
    throw new Error("The WASM bank failed to process the input block.");
  const result = module.HEAPF32.slice(
    outputPointer >>> 2,
    (outputPointer >>> 2) + binCount,
  );
  drawChart(result);
}

function setReady() {
  makeBank(Number(bankSizeSelect.value));
  statusLabel.textContent = "WASM bank ready";
  document.querySelector(".engine-dot").classList.add("ready");
  frequencySlider.disabled = false;
  bankSizeSelect.disabled = false;
  modeSelect.disabled = false;
  // analyzeButton.disabled = false;
  analyze();
}

// analyzeButton.addEventListener("click", () => {
//   try {
//     analyze();
//   } catch (error) {
//     statusLabel.textContent = error.message;
//     console.error(error);
//   }
// });

frequencySlider.addEventListener("input", () => {
  frequencyValue.textContent = formatToneFrequency(
    toneFrequencyFromSlider(frequencySlider.value),
  );
});
frequencySlider.addEventListener("change", () => {
  try {
    analyze();
  } catch (error) {
    statusLabel.textContent = error.message;
    console.error(error);
  }
});

bankSizeSelect.addEventListener("change", () => {
  try {
    makeBank(Number(bankSizeSelect.value));
    analyze();
  } catch (error) {
    statusLabel.textContent = error.message;
    console.error(error);
  }
});

modeSelect.addEventListener("change", () => {
  trackingThreshold.disabled = !modeSelect.checked;
  try {
    makeBank(Number(bankSizeSelect.value));
    analyze();
  } catch (error) {
    statusLabel.textContent = error.message;
    console.error(error);
  }
});

trackingThreshold.addEventListener("input", () => {
  selectedThresholdDb = Number(trackingThreshold.value);
  trackingThresholdValue.textContent = `${selectedThresholdDb} dB`;
});

trackingThreshold.addEventListener("change", () => {
  if (!modeSelect.checked) return;
  try {
    makeBank(Number(bankSizeSelect.value));
    analyze();
  } catch (error) {
    statusLabel.textContent = error.message;
    console.error(error);
  }
});

window.addEventListener("resize", () => drawChart(lastPower));
drawEmptyChart();

try {
  module = await createResonatorModule();
  setReady();
} catch (error) {
  statusLabel.textContent = `WASM startup error: ${error.message}`;
  console.error(error);
}
