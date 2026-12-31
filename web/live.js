const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;
const POWER_SMOOTHING_TIME_SECONDS = 1.0;
const POWER_PLOT_MAX = 1.1;
const TRACKING_BAND_HEIGHT = 104;

const statusLabel = document.querySelector("#engine-status");
const microphoneToggle = document.querySelector("#microphone-toggle");
const bankSizeSelect = document.querySelector("#bank-size");
const modeSelect = document.querySelector("#bank-mode");
const blockSizeSelect = document.querySelector("#block-size");
const trackingThreshold = document.querySelector("#tracking-threshold");
const trackingThresholdValue = document.querySelector("#tracking-threshold-value");
const peakReadout = document.querySelector("#peak-readout");
const canvas = document.querySelector("#response-chart");
const context = canvas.getContext("2d");

const analysisWorker = new Worker("./live-worker.js", { type: "module" });
let selectedBinCount = Number(bankSizeSelect.value);
let selectedBlockSize = Number(blockSizeSelect.value);
let selectedThresholdDb = Number(trackingThreshold.value);
let frequencies = new Float32Array(0);
let latestResonantFrequencies = null;
let latestPower = null;
let smoothedPeakPower = 0;
let analysisSampleRate = 48000;
let pendingAnimation = 0;
let configured = null;
let audioContext = null;
let mediaStream = null;
let microphoneSource = null;
let captureNode = null;
let mutedOutput = null;
let isListening = false;
let wasmReady = false;

function frequencyToX(frequency, left, plotWidth) {
  const highFrequency = frequencies[frequencies.length - 1] || HIGH_FREQUENCY;
  const boundedFrequency = Math.max(
    LOW_FREQUENCY,
    Math.min(highFrequency, frequency),
  );
  const position =
    Math.log(boundedFrequency / LOW_FREQUENCY) /
    Math.log(highFrequency / LOW_FREQUENCY);
  return left + position * plotWidth;
}

function drawChart(power) {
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
  context.font = "11px Arial, Helvetica, sans-serif";
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (const value of [0, 0.25, 0.5, 0.75, 1, 1.1]) {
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

  if (!power || !power.length) {
    context.fillStyle = "#78717d";
    context.textAlign = "center";
    context.fillText(
      "Start the microphone to reveal live resonances",
      left + plotWidth / 2,
      top + plotHeight / 2,
    );
    drawTrackingConnectors(left, right, bottom, height, plotWidth);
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
  const normalizationPower = Math.max(smoothedPeakPower, 1e-20);

  const barWidth = Math.max(1, plotWidth / power.length - 1);
  for (let i = 0; i < power.length; i += 1) {
    const normalizedPower = Math.max(
      0,
      Math.min(1, power[i] / normalizationPower),
    );
    const barHeight = (normalizedPower / POWER_PLOT_MAX) * plotHeight;

    const frequency = latestResonantFrequencies
      ? latestResonantFrequencies[i]
      : frequencies[i];
    const x = frequencyToX(frequency, left, plotWidth);
    const y = bottom - barHeight;
    context.fillStyle = i === peakIndex ? "#563080" : "#8a70a8";
    context.fillRect(x - barWidth / 2, y, barWidth, barHeight);
  }

  const naturalFrequency = frequencies[peakIndex];
  const peakResonantFrequency = latestResonantFrequencies
    ? latestResonantFrequencies[peakIndex]
    : naturalFrequency;
  const markerX = frequencyToX(peakResonantFrequency, left, plotWidth);
  context.setLineDash([4, 4]);
  context.strokeStyle = "#563080";
  context.beginPath();
  context.moveTo(markerX, top);
  context.lineTo(markerX, bottom);
  context.stroke();
  context.setLineDash([]);
  drawTrackingConnectors(left, right, bottom, height, plotWidth);
  const frequencyReadout = latestResonantFrequencies
    ? `Natural ${naturalFrequency.toFixed(1)} Hz · resonant ${peakResonantFrequency.toFixed(1)} Hz`
    : `Frequency ${naturalFrequency.toFixed(1)} Hz`;
  const normalizedPeak = Math.min(1, maxPower / normalizationPower);
  peakReadout.textContent = `Peak ${frequencyReadout} · normalized power ${normalizedPeak.toFixed(2)}`;
}

function drawTrackingConnectors(left, right, plotBottom, height, plotWidth) {
  if (!modeSelect.checked) return;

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

  if (!frequencies.length || !latestResonantFrequencies) return;
  const count = Math.min(frequencies.length, latestResonantFrequencies.length);
  for (let i = 0; i < count; i += 1) {
    const naturalX = frequencyToX(frequencies[i], left, plotWidth);
    const trackedX = frequencyToX(latestResonantFrequencies[i], left, plotWidth);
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

function updateSmoothedPeakPower(power, sampleCount) {
  let framePeak = 0;
  for (let i = 0; i < power.length; i += 1) {
    if (Number.isFinite(power[i]) && power[i] > framePeak) framePeak = power[i];
  }
  const frameDuration = (sampleCount || selectedBlockSize) / analysisSampleRate;
  const smoothing = 1 - Math.exp(-frameDuration / POWER_SMOOTHING_TIME_SECONDS);
  smoothedPeakPower += smoothing * (framePeak - smoothedPeakPower);
  smoothedPeakPower = Math.max(1e-10, Math.min(0.25, smoothedPeakPower));
}

function requestDraw() {
  if (pendingAnimation) return;
  pendingAnimation = requestAnimationFrame(() => {
    pendingAnimation = 0;
    drawChart(latestPower);
  });
}

function configureWorker(sampleRate, binCount, tracking) {
  return new Promise((resolve, reject) => {
    configured = { resolve, reject };
    analysisWorker.postMessage({
      type: "configure",
      sampleRate,
      binCount,
      tracking,
      thresholdDb: selectedThresholdDb,
    });
  });
}

// TODO: take actual frequencies?
function setAxisLabels(highFrequency) {
  const axis = document.querySelector("#chart-axis");
  const values = [LOW_FREQUENCY, 110, 400, 1600, highFrequency];
  axis.replaceChildren(
    ...values.map((frequency) => {
      const label = document.createElement("span");
      label.textContent =
        frequency >= 1000
          ? `${(frequency / 1000).toFixed(frequency % 1000 === 0 ? 0 : 1)} kHz`
          : `${Math.round(frequency)} Hz`;
      return label;
    }),
  );
}

async function startMicrophone() {
  microphoneToggle.disabled = true;
  microphoneToggle.textContent = "Starting microphone…";
  statusLabel.textContent = "Waiting for microphone permission…";
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Microphone capture needs HTTPS or localhost and a browser that supports getUserMedia.",
      );
    }
    if (!window.AudioWorkletNode) {
      throw new Error(
        "This browser does not support AudioWorklet microphone capture.",
      );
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
    await configureWorker(
      audioContext.sampleRate,
      selectedBinCount,
      modeSelect.checked,
    );
    await audioContext.audioWorklet.addModule("./live-worklet.js");

    microphoneSource = audioContext.createMediaStreamSource(mediaStream);
    captureNode = new AudioWorkletNode(
      audioContext,
      "resonate-microphone-capture",
      {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        processorOptions: { blockSize: selectedBlockSize },
      },
    );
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
    latestPower = null;
    latestResonantFrequencies = null;
    microphoneToggle.textContent = "Stop microphone";
    microphoneToggle.disabled = false;
    statusLabel.textContent = `Listening · ${Math.round(audioContext.sampleRate / 1000)} kHz`;
    document.querySelector(".engine-dot").classList.add("ready");
    peakReadout.textContent = "Waiting for audio…";
  } catch (error) {
    await stopMicrophone();
    statusLabel.textContent =
      error.message || "Could not start microphone analysis.";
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
  if (audioContext && audioContext.state !== "closed")
    await audioContext.close();
  analysisWorker.postMessage({ type: "reset" });
  audioContext = null;
  mediaStream = null;
  microphoneSource = null;
  captureNode = null;
  mutedOutput = null;
  statusLabel.textContent = wasmReady
    ? "WebAssembly ready · microphone off"
    : "WebAssembly unavailable";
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
    await configureWorker(
      audioContext.sampleRate,
      selectedBinCount,
      modeSelect.checked,
    );
    latestPower = null;
    latestResonantFrequencies = null;
    peakReadout.textContent = "Waiting for audio…";
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    bankSizeSelect.disabled = false;
  }
});

modeSelect.addEventListener("change", async () => {
  trackingThreshold.disabled = !modeSelect.checked;
  if (!isListening || !audioContext) {
    latestPower = null;
    latestResonantFrequencies = null;
    peakReadout.textContent = "Start the microphone to see live response";
    requestDraw();
    return;
  }
  modeSelect.disabled = true;
  try {
    await configureWorker(
      audioContext.sampleRate,
      selectedBinCount,
      modeSelect.checked,
    );
    latestPower = null;
    latestResonantFrequencies = null;
    peakReadout.textContent = "Waiting for audio…";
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
  if (!isListening || !audioContext || !modeSelect.checked) return;
  trackingThreshold.disabled = true;
  try {
    await configureWorker(audioContext.sampleRate, selectedBinCount, true);
    latestPower = null;
    latestResonantFrequencies = null;
    peakReadout.textContent = "Waiting for audio…";
    requestDraw();
  } catch (error) {
    statusLabel.textContent = error.message;
  } finally {
    trackingThreshold.disabled = !modeSelect.checked;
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
    modeSelect.disabled = false;
  } else if (message.type === "configured") {
    frequencies = new Float32Array(message.frequencies);
    analysisSampleRate = message.sampleRate;
    smoothedPeakPower = 1e-4;
    latestResonantFrequencies = null;
    setAxisLabels(frequencies[frequencies.length - 1]);
    if (configured) {
      configured.resolve();
      configured = null;
    }
  } else if (message.type === "spectrum") {
    latestPower = new Float32Array(message.power);
    if (Number.isFinite(message.smoothedPeakPower))
      smoothedPeakPower = message.smoothedPeakPower;
    else updateSmoothedPeakPower(latestPower, message.sampleCount);
    latestResonantFrequencies = message.frequencies
      ? new Float32Array(message.frequencies)
      : null;
    requestDraw();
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

drawChart(null);
