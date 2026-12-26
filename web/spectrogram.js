const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;
const DB_RANGE = 54;
const MAX_CANVAS_WIDTH = 2048;
const MAX_CANVAS_HEIGHT = 1024;

const statusLabel = document.querySelector("#engine-status");
const microphoneToggle = document.querySelector("#microphone-toggle");
const bankSizeSelect = document.querySelector("#bank-size");
const blockSizeSelect = document.querySelector("#block-size");
const readout = document.querySelector("#spectrogram-readout");
const frequencyAxis = document.querySelector("#spectrogram-frequency-axis");
const canvas = document.querySelector("#spectrogram-chart");
const context = canvas.getContext("2d", { alpha: false });
const analysisWorker = new Worker("./live-worker.js", { type: "module" });

let selectedBinCount = Number(bankSizeSelect.value);
let selectedBlockSize = Number(blockSizeSelect.value);
let frequencies = new Float32Array(0);
const historyCanvas = document.createElement("canvas");
const historyContext = historyCanvas.getContext("2d", { alpha: false });
let historyImage = null;
const palette = Array.from({ length: 256 }, (_, value) => {
  const level = value / 255;
  if (level < 0.02) return [17, 16, 26];
  if (level < 0.33) {
    const amount = level / 0.33;
    return [
      Math.round(23 + amount * 41),
      Math.round(22 + amount * 22),
      Math.round(40 + amount * 80),
    ];
  }
  if (level < 0.72) {
    const amount = (level - 0.33) / 0.39;
    return [
      Math.round(64 - amount * 5),
      Math.round(44 + amount * 148),
      Math.round(120 + amount * 89),
    ];
  }
  const amount = (level - 0.72) / 0.28;
  return [
    Math.round(59 + amount * 196),
    Math.round(192 + amount * 51),
    Math.round(209 - amount * 149),
  ];
});
let pendingAnimation = 0;
let configured = null;
let audioContext = null;
let mediaStream = null;
let microphoneSource = null;
let captureNode = null;
let mutedOutput = null;
let isListening = false;
let wasmReady = false;

function renderFrequencyAxis(bankFrequencies) {
  const minimum = bankFrequencies[0];
  const maximum = bankFrequencies.at(-1);
  const tickFrequencies = [
    minimum,
    ...[50, 100, 250, 500, 1000, 2000, 5000].filter(
      (frequency) => frequency > minimum && frequency < maximum,
    ),
    maximum,
  ];

  frequencyAxis.replaceChildren();
  for (const [index, frequency] of tickFrequencies.entries()) {
    const tick = document.createElement("span");
    tick.className = "spectrogram-frequency-tick";
    tick.style.top = `${(Math.log(maximum / frequency) / Math.log(maximum / minimum)) * 100}%`;
    if (index === 0) tick.classList.add("spectrogram-frequency-tick--bottom");
    if (index === tickFrequencies.length - 1) {
      tick.classList.add("spectrogram-frequency-tick--top");
    }
    tick.textContent =
      frequency >= 1000
        ? `${(frequency / 1000).toFixed(frequency >= 10000 ? 0 : 1)} kHz`
        : `${frequency.toFixed(frequency < 100 ? 1 : 0)} Hz`;
    frequencyAxis.append(tick);
  }
}

renderFrequencyAxis([LOW_FREQUENCY, HIGH_FREQUENCY]);

function resizeCanvas() {
  const pixelRatio = Number.isFinite(window.devicePixelRatio)
    ? Math.min(3, Math.max(1, window.devicePixelRatio))
    : 1;
  const bounds = canvas.getBoundingClientRect();
  const displayWidth = Number.isFinite(bounds.width) ? Math.max(1, bounds.width) : 740;
  const displayHeight = Number.isFinite(bounds.height) ? Math.max(1, bounds.height) : 285;
  const width = Math.min(MAX_CANVAS_WIDTH, Math.max(1, Math.floor(displayWidth * pixelRatio)));
  const height = Math.min(MAX_CANVAS_HEIGHT, Math.max(1, Math.floor(displayHeight * pixelRatio)));
  const historyWidth = Math.min(MAX_CANVAS_WIDTH, Math.max(1, Math.floor(displayWidth)));
  if (
    canvas.width === width &&
    canvas.height === height &&
    historyCanvas.width === historyWidth &&
    historyCanvas.height === selectedBinCount
  ) {
    context.setTransform(width / displayWidth, 0, 0, height / displayHeight, 0, 0);
    return;
  }

  canvas.width = width;
  canvas.height = height;
  context.setTransform(width / displayWidth, 0, 0, height / displayHeight, 0, 0);
  historyCanvas.width = historyWidth;
  historyCanvas.height = selectedBinCount;
  historyImage = historyContext.createImageData(historyWidth, selectedBinCount);
  for (let index = 0; index < historyImage.data.length; index += 4) {
    historyImage.data[index] = 17;
    historyImage.data[index + 1] = 16;
    historyImage.data[index + 2] = 26;
    historyImage.data[index + 3] = 255;
  }
  historyContext.putImageData(historyImage, 0, 0);
}

function addColumn(power) {
  let maximum = 0;
  let peakIndex = 0;
  for (let i = 0; i < power.length; i += 1) {
    if (power[i] > maximum) {
      maximum = power[i];
      peakIndex = i;
    }
  }

  const levels = new Uint8Array(power.length);
  if (maximum > 1e-20) {
    const floor = maximum * 10 ** (-DB_RANGE / 10);
    for (let i = 0; i < power.length; i += 1) {
      const db = 10 * Math.log10(Math.max(power[i], floor) / maximum);
      levels[i] = Math.max(0, Math.min(255, Math.round(((db + DB_RANGE) / DB_RANGE) * 255)));
    }
  }

  const width = historyCanvas.width;
  const rowStride = width * 4;
  for (let row = 0; row < selectedBinCount; row += 1) {
    const rowStart = row * rowStride;
    historyImage.data.copyWithin(rowStart, rowStart + 4, rowStart + rowStride);
  }
  for (let bin = 0; bin < levels.length; bin += 1) {
    const level = levels[bin];
    const row = selectedBinCount - 1 - bin;
    const pixel = row * rowStride + (width - 1) * 4;
    const [red, green, blue] = palette[level];
    historyImage.data[pixel] = red;
    historyImage.data[pixel + 1] = green;
    historyImage.data[pixel + 2] = blue;
    historyImage.data[pixel + 3] = 255;
  }
  historyContext.putImageData(historyImage, 0, 0);

  if (maximum > 1e-20 && frequencies[peakIndex]) {
    readout.textContent = `Peak ${frequencies[peakIndex].toFixed(1)} Hz · ${maximum.toExponential(2)}`;
  } else {
    readout.textContent = "Listening · waiting for a clear signal";
  }
  requestDraw();
}

function drawSpectrogram() {
  resizeCanvas();
  const bounds = canvas.getBoundingClientRect();
  const width = bounds.width;
  const height = bounds.height;
  context.fillStyle = "#11101a";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = false;
  context.drawImage(historyCanvas, 0, 0, width, height);
}

function requestDraw() {
  if (pendingAnimation) return;
  pendingAnimation = requestAnimationFrame(() => {
    pendingAnimation = 0;
    drawSpectrogram();
  });
}

function configureWorker(sampleRate, binCount) {
  return new Promise((resolve, reject) => {
    configured = { resolve, reject };
    analysisWorker.postMessage({ type: "configure", sampleRate, binCount });
  });
}

async function startMicrophone() {
  microphoneToggle.disabled = true;
  microphoneToggle.textContent = "Starting microphone…";
  statusLabel.textContent = "Waiting for microphone permission…";
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture needs HTTPS or localhost and a browser that supports getUserMedia.");
    }
    if (!window.AudioWorkletNode) {
      throw new Error("This browser does not support AudioWorklet microphone capture.");
    }
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: { ideal: 1 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    audioContext = new AudioContext({ latencyHint: "interactive" });
    await audioContext.resume();
    await configureWorker(audioContext.sampleRate, selectedBinCount);
    await audioContext.audioWorklet.addModule("./spectrogram-worklet.js");

    microphoneSource = audioContext.createMediaStreamSource(mediaStream);
    captureNode = new AudioWorkletNode(audioContext, "resonate-spectrogram-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      processorOptions: { blockSize: selectedBlockSize },
    });
    mutedOutput = audioContext.createGain();
    mutedOutput.gain.value = 0;

    captureNode.port.onmessage = (event) => {
      if (event.data.type === "samples") {
        analysisWorker.postMessage(event.data, [event.data.buffer]);
      }
    };
    captureNode.addEventListener("processorerror", async () => {
      await stopMicrophone();
      statusLabel.textContent = "The audio processor stopped unexpectedly.";
    });

    microphoneSource.connect(captureNode);
    captureNode.connect(mutedOutput);
    mutedOutput.connect(audioContext.destination);
    isListening = true;
    resizeCanvas();
    requestDraw();
    microphoneToggle.textContent = "Stop microphone";
    microphoneToggle.disabled = false;
    statusLabel.textContent = `Listening · ${Math.round(audioContext.sampleRate / 1000)} kHz`;
    document.querySelector(".engine-dot").classList.add("ready");
    readout.textContent = "Waiting for audio…";
  } catch (error) {
    await stopMicrophone();
    statusLabel.textContent = error.message || "Could not start microphone analysis.";
    microphoneToggle.disabled = false;
    microphoneToggle.textContent = "Start microphone";
  }
}

async function stopMicrophone() {
  isListening = false;
  if (captureNode) captureNode.port.onmessage = null;
  if (microphoneSource) microphoneSource.disconnect();
  if (captureNode) captureNode.disconnect();
  if (mutedOutput) mutedOutput.disconnect();
  if (mediaStream) mediaStream.getTracks().forEach((track) => track.stop());
  if (audioContext && audioContext.state !== "closed") await audioContext.close();
  analysisWorker.postMessage({ type: "reset" });
  audioContext = null;
  mediaStream = null;
  microphoneSource = null;
  captureNode = null;
  mutedOutput = null;
  statusLabel.textContent = wasmReady ? "WebAssembly ready · microphone off" : "WebAssembly unavailable";
  microphoneToggle.textContent = "Start microphone";
  microphoneToggle.disabled = false;
  document.querySelector(".engine-dot").classList.remove("ready");
}

microphoneToggle.addEventListener("click", () => {
  if (isListening) stopMicrophone();
  else startMicrophone();
});

bankSizeSelect.addEventListener("change", async () => {
  selectedBinCount = Number(bankSizeSelect.value);
  if (!isListening || !audioContext) return;
  bankSizeSelect.disabled = true;
  try {
    await configureWorker(audioContext.sampleRate, selectedBinCount);
    resizeCanvas();
    readout.textContent = "Waiting for audio…";
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    bankSizeSelect.disabled = false;
  }
});

blockSizeSelect.addEventListener("change", () => {
  selectedBlockSize = Number(blockSizeSelect.value);
  captureNode?.port.postMessage({
    type: "set-block-size",
    blockSize: selectedBlockSize,
  });
});

analysisWorker.onmessage = (event) => {
  const message = event.data;
  if (message.type === "module-ready") {
    wasmReady = true;
    statusLabel.textContent = "WebAssembly ready · microphone off";
    microphoneToggle.disabled = false;
    bankSizeSelect.disabled = false;
  } else if (message.type === "configured") {
    frequencies = new Float32Array(message.frequencies);
    renderFrequencyAxis(frequencies);
    if (configured) {
      configured.resolve();
      configured = null;
    }
  } else if (message.type === "spectrum") {
    addColumn(new Float32Array(message.power));
  } else if (message.type === "error") {
    statusLabel.textContent = message.message;
    if (!wasmReady) {
      microphoneToggle.disabled = true;
      bankSizeSelect.disabled = true;
    }
    if (configured) {
      configured.reject(new Error(message.message));
      configured = null;
    }
  }
};

analysisWorker.onerror = (event) => {
  statusLabel.textContent = `WASM worker error: ${event.message}`;
  microphoneToggle.disabled = true;
};

window.addEventListener("resize", requestDraw);
window.addEventListener("beforeunload", () => {
  if (mediaStream) mediaStream.getTracks().forEach((track) => track.stop());
  analysisWorker.terminate();
});

resizeCanvas();
drawSpectrogram();
