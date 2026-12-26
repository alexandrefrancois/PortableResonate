import createResonatorModule from "./resonator.js";

const SAMPLE_RATE = 48000;
const SIGNAL_SECONDS = 1;
const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;

const statusLabel = document.querySelector("#engine-status");
const frequencySlider = document.querySelector("#tone-frequency");
const frequencyValue = document.querySelector("#frequency-value");
const bankSizeSelect = document.querySelector("#bank-size");
const analyzeButton = document.querySelector("#analyze");
const peakReadout = document.querySelector("#peak-readout");
const canvas = document.querySelector("#response-chart");
const context = canvas.getContext("2d");

let module;
let bank = 0;
let binCount = 0;
let inputPointer = 0;
let outputPointer = 0;
let frequencies = [];
let lastPower = null;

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
  if (bank) module._rb_destroy(bank);
  if (inputPointer) module._rb_free(inputPointer);
  if (outputPointer) module._rb_free(outputPointer);
  bank = 0;
  inputPointer = 0;
  outputPointer = 0;
}

function makeBank(count) {
  releaseBank();
  binCount = count;
  frequencies = makeLogFrequencies(count);
  const alphas = new Float32Array(count);
  const betas = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    alphas[i] = alphaForFrequency(frequencies[i]);
    betas[i] = alphas[i];

    console.log(frequencies[i], alphas[i]);
  }

  const frequencyPointer = module._rb_alloc_f32(count);
  const alphaPointer = module._rb_alloc_f32(count);
  const betaPointer = module._rb_alloc_f32(count);
  if (!frequencyPointer || !alphaPointer || !betaPointer) {
    if (frequencyPointer) module._rb_free(frequencyPointer);
    if (alphaPointer) module._rb_free(alphaPointer);
    if (betaPointer) module._rb_free(betaPointer);
    throw new Error(
      "Could not allocate the bank configuration in WebAssembly memory.",
    );
  }

  // Refresh the heap view after allocations because memory growth can replace it.
  module.HEAPF32.set(frequencies, frequencyPointer >>> 2);
  module.HEAPF32.set(alphas, alphaPointer >>> 2);
  module.HEAPF32.set(betas, betaPointer >>> 2);
  bank = module._rb_create(
    frequencyPointer,
    alphaPointer,
    betaPointer,
    count,
    SAMPLE_RATE,
    1024,
  );
  module._rb_free(frequencyPointer);
  module._rb_free(alphaPointer);
  module._rb_free(betaPointer);
  if (!bank) throw new Error("The resonator bank rejected its configuration.");

  inputPointer = module._rb_alloc_f32(SAMPLE_RATE * SIGNAL_SECONDS);
  outputPointer = module._rb_alloc_f32(count);
  if (!inputPointer || !outputPointer) {
    releaseBank();
    throw new Error(
      "Could not allocate the demo audio buffers in WebAssembly memory.",
    );
  }
}

function drawEmptyChart() {
  drawChart(null);
}

function drawChart(power) {
  if (power) lastPower = power;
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
  const bottom = height - 14;
  const plotWidth = right - left;
  const plotHeight = bottom - top;

  context.clearRect(0, 0, width, height);
  context.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  context.textAlign = "right";
  context.textBaseline = "middle";

  for (const db of [0, -12, -24, -36, -48]) {
    const y = top + ((0 - db) / 48) * plotHeight;
    context.strokeStyle = "#e5e1e9";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillStyle = "#79727f";
    context.fillText(`${db} dB`, left - 9, y);
  }

  if (!power) {
    context.fillStyle = "#78717d";
    context.textAlign = "center";
    context.fillText(
      "Choose a tone and analyze to reveal its resonances",
      left + plotWidth / 2,
      top + plotHeight / 2,
    );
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
    // const db = Math.max(
    //   -48,
    //   10 * Math.log10(Math.max(power[i], 1e-20) / Math.max(maxPower, 1e-20)),
    // );
    // const normalized = (db + 48) / 48;
    // const barHeight = normalized * plotHeight;
    const barHeight = (power[i] / maxPower) * plotHeight;

    const x = left + (i / (binCount - 1)) * plotWidth;
    const y = bottom - barHeight;
    const gradient = context.createLinearGradient(0, y, 0, bottom);
    gradient.addColorStop(0, i === peakIndex ? "#563080" : "#9b80bd");
    gradient.addColorStop(1, "#b9a8ce");
    context.fillStyle = gradient;
    context.fillRect(x - barWidth / 2, y, barWidth, barHeight);
  }

  const peakFrequency = frequencies[peakIndex];
  const markerX = left + (peakIndex / (binCount - 1)) * plotWidth;
  context.setLineDash([4, 4]);
  context.strokeStyle = "#563080";
  context.beginPath();
  context.moveTo(markerX, top);
  context.lineTo(markerX, bottom);
  context.stroke();
  context.setLineDash([]);
  peakReadout.textContent = `Peak bin ${peakFrequency.toFixed(1)} Hz · peak power ${maxPower.toExponential(2)}`;
}

function analyze() {
  if (!bank) return;
  const toneFrequency = Number(frequencySlider.value);
  frequencyValue.textContent = `${toneFrequency.toLocaleString()} Hz`;
  const sampleCount = SAMPLE_RATE * SIGNAL_SECONDS;
  const heap = module.HEAPF32;
  const start = inputPointer >>> 2;
  for (let i = 0; i < sampleCount; i += 1) {
    heap[start + i] = Math.sin((2 * Math.PI * toneFrequency * i) / SAMPLE_RATE);
  }

  module._rb_reset(bank);
  const frames = module._rb_process_block(
    bank,
    inputPointer,
    sampleCount,
    sampleCount,
    outputPointer,
    binCount,
  );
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
  analyzeButton.disabled = false;
  analyze();
}

analyzeButton.addEventListener("click", () => {
  try {
    analyze();
  } catch (error) {
    statusLabel.textContent = error.message;
    console.error(error);
  }
});

frequencySlider.addEventListener("input", () => {
  frequencyValue.textContent = `${Number(frequencySlider.value).toLocaleString()} Hz`;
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

window.addEventListener("resize", () => drawChart(lastPower));
drawEmptyChart();

try {
  module = await createResonatorModule();
  setReady();
} catch (error) {
  statusLabel.textContent = `WASM startup error: ${error.message}`;
  console.error(error);
}
