const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;
const DISPLAY_LOW_FREQUENCY = 20;
const DISPLAY_HIGH_FREQUENCY = 20000;
const POWER_TIME_CONSTANT_SECONDS = 1;
const MAX_CANVAS_WIDTH = 2048;
const MAX_CANVAS_HEIGHT = 1024;
const HISTORY_COLUMNS_PER_DISPLAY_PIXEL = 1;

const statusLabel = document.querySelector("#engine-status");
const microphoneToggle = document.querySelector("#microphone-toggle");
const bankSizeSelect = document.querySelector("#bank-size");
const modeSelect = document.querySelector("#bank-mode");
const blockSizeSelect = document.querySelector("#block-size");
const trackingThreshold = document.querySelector("#tracking-threshold");
const trackingThresholdValue = document.querySelector("#tracking-threshold-value");
const floorDbSlider = document.querySelector("#spectrogram-floor-db");
const floorDbValue = document.querySelector("#spectrogram-floor-value");
const legendValues = document.querySelector("#spectrogram-legend-values");
const frequencyAxis = document.querySelector("#spectrogram-frequency-axis");
const canvas = document.querySelector("#spectrogram-chart");
const context = canvas.getContext("2d", { alpha: false });
const analysisWorker = new Worker("./live-worker.js", { type: "module" });

let selectedBinCount = Number(bankSizeSelect.value);
let selectedBlockSize = Number(blockSizeSelect.value);
let selectedTracking = false;
let selectedThresholdDb = Number(trackingThreshold.value);
let selectedFloorDb = Number(floorDbSlider.value);
let frequencies = new Float32Array(0);
let smoothedMaxPower = 0;
let analysisSampleRate = 0;
const pendingColumns = [];
const historyCanvas = document.createElement("canvas");
const historyContext = historyCanvas.getContext("2d", { alpha: false });
let historyImage = null;
const palette = [
  [0, 0, 4],
  [1, 0, 5],
  [1, 1, 6],
  [1, 1, 8],
  [2, 1, 9],
  [2, 2, 11],
  [2, 2, 13],
  [3, 3, 15],
  [3, 3, 18],
  [4, 4, 20],
  [5, 4, 22],
  [6, 5, 24],
  [6, 5, 26],
  [7, 6, 28],
  [8, 7, 30],
  [9, 7, 32],
  [10, 8, 34],
  [11, 9, 36],
  [12, 9, 38],
  [13, 10, 41],
  [14, 11, 43],
  [16, 11, 45],
  [17, 12, 47],
  [18, 13, 49],
  [19, 13, 52],
  [20, 14, 54],
  [21, 14, 56],
  [22, 15, 59],
  [24, 15, 61],
  [25, 16, 63],
  [26, 16, 66],
  [28, 16, 68],
  [29, 17, 71],
  [30, 17, 73],
  [32, 17, 75],
  [33, 17, 78],
  [34, 17, 80],
  [36, 18, 83],
  [37, 18, 85],
  [39, 18, 88],
  [41, 17, 90],
  [42, 17, 92],
  [44, 17, 95],
  [45, 17, 97],
  [47, 17, 99],
  [49, 17, 101],
  [51, 16, 103],
  [52, 16, 105],
  [54, 16, 107],
  [56, 16, 108],
  [57, 15, 110],
  [59, 15, 112],
  [61, 15, 113],
  [63, 15, 114],
  [64, 15, 116],
  [66, 15, 117],
  [68, 15, 118],
  [69, 16, 119],
  [71, 16, 120],
  [73, 16, 120],
  [74, 16, 121],
  [76, 17, 122],
  [78, 17, 123],
  [79, 18, 123],
  [81, 18, 124],
  [82, 19, 124],
  [84, 19, 125],
  [86, 20, 125],
  [87, 21, 126],
  [89, 21, 126],
  [90, 22, 126],
  [92, 22, 127],
  [93, 23, 127],
  [95, 24, 127],
  [96, 24, 128],
  [98, 25, 128],
  [100, 26, 128],
  [101, 26, 128],
  [103, 27, 128],
  [104, 28, 129],
  [106, 28, 129],
  [107, 29, 129],
  [109, 29, 129],
  [110, 30, 129],
  [112, 31, 129],
  [114, 31, 129],
  [115, 32, 129],
  [117, 33, 129],
  [118, 33, 129],
  [120, 34, 129],
  [121, 34, 130],
  [123, 35, 130],
  [124, 35, 130],
  [126, 36, 130],
  [128, 37, 130],
  [129, 37, 129],
  [131, 38, 129],
  [132, 38, 129],
  [134, 39, 129],
  [136, 39, 129],
  [137, 40, 129],
  [139, 41, 129],
  [140, 41, 129],
  [142, 42, 129],
  [144, 42, 129],
  [145, 43, 129],
  [147, 43, 128],
  [148, 44, 128],
  [150, 44, 128],
  [152, 45, 128],
  [153, 45, 128],
  [155, 46, 127],
  [156, 46, 127],
  [158, 47, 127],
  [160, 47, 127],
  [161, 48, 126],
  [163, 48, 126],
  [165, 49, 126],
  [166, 49, 125],
  [168, 50, 125],
  [170, 51, 125],
  [171, 51, 124],
  [173, 52, 124],
  [174, 52, 123],
  [176, 53, 123],
  [178, 53, 123],
  [179, 54, 122],
  [181, 54, 122],
  [183, 55, 121],
  [184, 55, 121],
  [186, 56, 120],
  [188, 57, 120],
  [189, 57, 119],
  [191, 58, 119],
  [192, 58, 118],
  [194, 59, 117],
  [196, 60, 117],
  [197, 60, 116],
  [199, 61, 115],
  [200, 62, 115],
  [202, 62, 114],
  [204, 63, 113],
  [205, 64, 113],
  [207, 64, 112],
  [208, 65, 111],
  [210, 66, 111],
  [211, 67, 110],
  [213, 68, 109],
  [214, 69, 108],
  [216, 69, 108],
  [217, 70, 107],
  [219, 71, 106],
  [220, 72, 105],
  [222, 73, 104],
  [223, 74, 104],
  [224, 76, 103],
  [226, 77, 102],
  [227, 78, 101],
  [228, 79, 100],
  [229, 80, 100],
  [231, 82, 99],
  [232, 83, 98],
  [233, 84, 98],
  [234, 86, 97],
  [235, 87, 96],
  [236, 88, 96],
  [237, 90, 95],
  [238, 91, 94],
  [239, 93, 94],
  [240, 95, 94],
  [241, 96, 93],
  [242, 98, 93],
  [242, 100, 92],
  [243, 101, 92],
  [244, 103, 92],
  [244, 105, 92],
  [245, 107, 92],
  [246, 108, 92],
  [246, 110, 92],
  [247, 112, 92],
  [247, 114, 92],
  [248, 116, 92],
  [248, 118, 92],
  [249, 120, 93],
  [249, 121, 93],
  [249, 123, 93],
  [250, 125, 94],
  [250, 127, 94],
  [250, 129, 95],
  [251, 131, 95],
  [251, 133, 96],
  [251, 135, 97],
  [252, 137, 97],
  [252, 138, 98],
  [252, 140, 99],
  [252, 142, 100],
  [252, 144, 101],
  [253, 146, 102],
  [253, 148, 103],
  [253, 150, 104],
  [253, 152, 105],
  [253, 154, 106],
  [253, 155, 107],
  [254, 157, 108],
  [254, 159, 109],
  [254, 161, 110],
  [254, 163, 111],
  [254, 165, 113],
  [254, 167, 114],
  [254, 169, 115],
  [254, 170, 116],
  [254, 172, 118],
  [254, 174, 119],
  [254, 176, 120],
  [254, 178, 122],
  [254, 180, 123],
  [254, 182, 124],
  [254, 183, 126],
  [254, 185, 127],
  [254, 187, 129],
  [254, 189, 130],
  [254, 191, 132],
  [254, 193, 133],
  [254, 194, 135],
  [254, 196, 136],
  [254, 198, 138],
  [254, 200, 140],
  [254, 202, 141],
  [254, 204, 143],
  [254, 205, 144],
  [254, 207, 146],
  [254, 209, 148],
  [254, 211, 149],
  [254, 213, 151],
  [254, 215, 153],
  [254, 216, 154],
  [253, 218, 156],
  [253, 220, 158],
  [253, 222, 160],
  [253, 224, 161],
  [253, 226, 163],
  [253, 227, 165],
  [253, 229, 167],
  [253, 231, 169],
  [253, 233, 170],
  [253, 235, 172],
  [252, 236, 174],
  [252, 238, 176],
  [252, 240, 178],
  [252, 242, 180],
  [252, 244, 182],
  [252, 246, 184],
  [252, 247, 185],
  [252, 249, 187],
  [252, 251, 189],
  [252, 253, 191],
];
let pendingAnimation = 0;
let configured = null;
let audioContext = null;
let mediaStream = null;
let microphoneSource = null;
let captureNode = null;
let mutedOutput = null;
let isListening = false;
let wasmReady = false;

function displayFrequencyRange() {
  const nyquist = analysisSampleRate > 0 ? analysisSampleRate / 2 : Infinity;
  return {
    minimum: DISPLAY_LOW_FREQUENCY,
    maximum: Math.min(DISPLAY_HIGH_FREQUENCY, nyquist),
  };
}

function renderFrequencyAxis() {
  const { minimum, maximum } = displayFrequencyRange();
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

function renderColorLegend(floorDb) {
  const tickCount = 5;
  const ticks = Array.from({ length: tickCount }, (_, index) => {
    const value = floorDb + ((-floorDb) * index) / (tickCount - 1);
    const label = Number.isInteger(value) ? String(value) : value.toFixed(1);
    const tick = document.createElement("span");
    tick.textContent = `${label} dB`;
    return tick;
  });
  legendValues.replaceChildren(...ticks);
}

renderFrequencyAxis();
renderColorLegend(selectedFloorDb);

function resizeCanvas() {
  const pixelRatio = Number.isFinite(window.devicePixelRatio)
    ? Math.min(3, Math.max(1, window.devicePixelRatio))
    : 1;
  const bounds = canvas.getBoundingClientRect();
  const displayWidth = Number.isFinite(bounds.width) ? Math.max(1, bounds.width) : 740;
  const displayHeight = Number.isFinite(bounds.height) ? Math.max(1, bounds.height) : 285;
  const width = Math.min(MAX_CANVAS_WIDTH, Math.max(1, Math.floor(displayWidth * pixelRatio)));
  const height = Math.min(MAX_CANVAS_HEIGHT, Math.max(1, Math.floor(displayHeight * pixelRatio)));
  const historyWidth = Math.min(
    MAX_CANVAS_WIDTH,
    Math.max(1, Math.floor(displayWidth * HISTORY_COLUMNS_PER_DISPLAY_PIXEL)),
  );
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

function clearHistory() {
  pendingColumns.length = 0;
  smoothedMaxPower = 0;
  if (!historyImage) return;
  for (let pixel = 0; pixel < historyImage.data.length; pixel += 4) {
    historyImage.data[pixel] = 17;
    historyImage.data[pixel + 1] = 16;
    historyImage.data[pixel + 2] = 26;
    historyImage.data[pixel + 3] = 255;
  }
  historyContext.putImageData(historyImage, 0, 0);
}

function addColumn(power, trackedFrequencies = null, bankSmoothedPeakPower, sampleCount) {
  if (!isListening || analysisSampleRate <= 0) return;

  const linePower = new Float32Array(power.length);
  const columnFrequencies = trackedFrequencies ?? frequencies;
  if (columnFrequencies.length === power.length) {
    const { minimum, maximum } = displayFrequencyRange();
    const logRange = Math.log(maximum / minimum);
    for (let i = 0; i < power.length; i += 1) {
      const frequency = Math.max(
        minimum,
        Math.min(maximum, columnFrequencies[i]),
      );
      const line = Math.max(
        0,
        Math.min(
          power.length - 1,
          Math.round((Math.log(frequency / minimum) / logRange) * (power.length - 1)),
        ),
      );
      if (power[i] > linePower[line]) linePower[line] = power[i];
    }
  } else {
    linePower.set(power);
  }

  let maximum = 0;
  for (let i = 0; i < linePower.length; i += 1) {
    if (linePower[i] > maximum) {
      maximum = linePower[i];
    }
  }

  if (Number.isFinite(bankSmoothedPeakPower)) {
    smoothedMaxPower = bankSmoothedPeakPower;
  } else if (smoothedMaxPower === 0 && maximum > 0) {
    smoothedMaxPower = maximum;
  } else {
    const blockDuration = (sampleCount || selectedBlockSize) / analysisSampleRate;
    const alpha = 1 - Math.exp(-blockDuration / POWER_TIME_CONSTANT_SECONDS);
    smoothedMaxPower = (1 - alpha) * smoothedMaxPower + alpha * maximum;
  }

  const levels = new Uint8Array(power.length);
  if (smoothedMaxPower > 0) {
    const floor = smoothedMaxPower * 10 ** (selectedFloorDb / 10);
    for (let i = 0; i < power.length; i += 1) {
      const db = 10 * Math.log10(Math.max(linePower[i], floor) / smoothedMaxPower);
      const normalizedPower = Math.max(
        0,
        Math.min(1, (db - selectedFloorDb) / -selectedFloorDb),
      );
      levels[i] = Math.round(normalizedPower * 255);
    }
  }

  pendingColumns.push(levels);
  requestDraw();
}

function flushHistoryColumns() {
  if (pendingColumns.length === 0) return;

  const width = historyCanvas.width;
  const columnCount = Math.min(pendingColumns.length, width);
  const firstColumn = pendingColumns.length - columnCount;
  const rowStride = width * 4;

  if (pendingColumns.length >= width) {
    for (let pixel = 0; pixel < historyImage.data.length; pixel += 4) {
      historyImage.data[pixel] = 17;
      historyImage.data[pixel + 1] = 16;
      historyImage.data[pixel + 2] = 26;
      historyImage.data[pixel + 3] = 255;
    }
  } else {
    const shiftBytes = columnCount * 4;
    for (let row = 0; row < selectedBinCount; row += 1) {
      const rowStart = row * rowStride;
      historyImage.data.copyWithin(
        rowStart,
        rowStart + shiftBytes,
        rowStart + rowStride,
      );
    }
  }

  for (let column = 0; column < columnCount; column += 1) {
    const levels = pendingColumns[firstColumn + column];
    const x = width - columnCount + column;
    for (let bin = 0; bin < levels.length; bin += 1) {
      const [red, green, blue] = palette[levels[bin]];
      const row = selectedBinCount - 1 - bin;
      const pixel = row * rowStride + x * 4;
      historyImage.data[pixel] = red;
      historyImage.data[pixel + 1] = green;
      historyImage.data[pixel + 2] = blue;
      historyImage.data[pixel + 3] = 255;
    }
  }
  historyContext.putImageData(historyImage, 0, 0);
  pendingColumns.length = 0;
}

function drawSpectrogram() {
  resizeCanvas();
  flushHistoryColumns();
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

function configureWorker(sampleRate, binCount, tracking, preserveHistory = false) {
  return new Promise((resolve, reject) => {
    configured = { resolve, reject, preserveHistory };
    analysisWorker.postMessage({
      type: "configure",
      sampleRate,
      binCount,
      tracking,
      thresholdDb: selectedThresholdDb,
    });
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
    await configureWorker(audioContext.sampleRate, selectedBinCount, selectedTracking);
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
  } catch (error) {
    await stopMicrophone();
    statusLabel.textContent = error.message || "Could not start microphone analysis.";
    microphoneToggle.disabled = false;
    microphoneToggle.textContent = "Start microphone";
  }
}

async function stopMicrophone() {
  isListening = false;
  smoothedMaxPower = 0;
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
  clearHistory();
  if (!isListening || !audioContext) {
    requestDraw();
    return;
  }
  bankSizeSelect.disabled = true;
  try {
    await configureWorker(audioContext.sampleRate, selectedBinCount, selectedTracking);
    resizeCanvas();
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    bankSizeSelect.disabled = false;
  }
});

modeSelect.addEventListener("change", async () => {
  selectedTracking = modeSelect.checked;
  trackingThreshold.disabled = !selectedTracking;
  renderFrequencyAxis();
  smoothedMaxPower = 0;
  if (!isListening || !audioContext) {
    requestDraw();
    return;
  }
  modeSelect.disabled = true;
  try {
    await configureWorker(audioContext.sampleRate, selectedBinCount, selectedTracking, true);
    resizeCanvas();
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    modeSelect.disabled = false;
  }
});

trackingThreshold.addEventListener("input", () => {
  selectedThresholdDb = Number(trackingThreshold.value);
  trackingThresholdValue.textContent = `${selectedThresholdDb} dB`;
});

trackingThreshold.addEventListener("change", async () => {
  if (!isListening || !audioContext || !selectedTracking) return;
  trackingThreshold.disabled = true;
  try {
    await configureWorker(audioContext.sampleRate, selectedBinCount, selectedTracking, true);
    resizeCanvas();
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    trackingThreshold.disabled = !selectedTracking;
  }
});

floorDbSlider.addEventListener("input", () => {
  floorDbValue.textContent = `${floorDbSlider.value} dB`;
  renderColorLegend(Number(floorDbSlider.value));
});

floorDbSlider.addEventListener("change", () => {
  selectedFloorDb = Number(floorDbSlider.value);
  clearHistory();
  requestDraw();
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
    modeSelect.disabled = false;
  } else if (message.type === "configured") {
    frequencies = new Float32Array(message.frequencies);
    analysisSampleRate = message.sampleRate;
    if (!configured?.preserveHistory) clearHistory();
    renderFrequencyAxis();
    if (configured) {
      configured.resolve();
      configured = null;
    }
  } else if (message.type === "spectrum") {
    addColumn(
      new Float32Array(message.power),
      message.frequencies ? new Float32Array(message.frequencies) : null,
      message.smoothedPeakPower,
      message.sampleCount,
    );
  } else if (message.type === "error") {
    statusLabel.textContent = message.message;
    if (!wasmReady) {
      microphoneToggle.disabled = true;
      bankSizeSelect.disabled = true;
      modeSelect.disabled = true;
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
