const LOW_FREQUENCY = 32.7;
const HIGH_FREQUENCY = 8868.97656;

const statusLabel = document.querySelector("#engine-status");
const microphoneToggle = document.querySelector("#microphone-toggle");
const bankSizeSelect = document.querySelector("#bank-size");
const blockSizeSelect = document.querySelector("#block-size");
const peakReadout = document.querySelector("#peak-readout");
const canvas = document.querySelector("#response-chart");
const context = canvas.getContext("2d");

const analysisWorker = new Worker("./live-worker.js", { type: "module" });
let selectedBinCount = Number(bankSizeSelect.value);
let selectedBlockSize = Number(blockSizeSelect.value);
let frequencies = new Float32Array(0);
let latestPower = null;
let pendingAnimation = 0;
let configured = null;
let audioContext = null;
let mediaStream = null;
let microphoneSource = null;
let captureNode = null;
let mutedOutput = null;
let isListening = false;
let wasmReady = false;

function drawChart(power) {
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
  context.font = "11px Arial, Helvetica, sans-serif";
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

  if (!power || !power.length) {
    context.fillStyle = "#78717d";
    context.textAlign = "center";
    context.fillText(
      "Start the microphone to reveal live resonances",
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
  maxPower = 0.0001;

  const barWidth = Math.max(1, plotWidth / power.length - 1);
  for (let i = 0; i < power.length; i += 1) {
    // const db = Math.max(
    //   -48,
    //   10 * Math.log10(Math.max(power[i], 1e-20) / Math.max(maxPower, 1e-20)),
    // );
    // const barHeight = ((db + 48) / 48) * plotHeight;

    const barHeight = (power[i] / maxPower) * plotHeight;

    const x = left + (i / (power.length - 1)) * plotWidth;
    const y = bottom - barHeight;
    context.fillStyle = i === peakIndex ? "#563080" : "#8a70a8";
    context.fillRect(x - barWidth / 2, y, barWidth, barHeight);
  }

  const peakFrequency = frequencies[peakIndex];
  const markerX = left + (peakIndex / (power.length - 1)) * plotWidth;
  context.setLineDash([4, 4]);
  context.strokeStyle = "#563080";
  context.beginPath();
  context.moveTo(markerX, top);
  context.lineTo(markerX, bottom);
  context.stroke();
  context.setLineDash([]);
  peakReadout.textContent = `Peak bin ${peakFrequency.toFixed(1)} Hz · power ${maxPower.toExponential(2)}`;
}

function requestDraw() {
  if (pendingAnimation) return;
  pendingAnimation = requestAnimationFrame(() => {
    pendingAnimation = 0;
    drawChart(latestPower);
  });
}

function configureWorker(sampleRate, binCount) {
  return new Promise((resolve, reject) => {
    configured = { resolve, reject };
    analysisWorker.postMessage({ type: "configure", sampleRate, binCount });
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
    await configureWorker(audioContext.sampleRate, selectedBinCount);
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
    await configureWorker(audioContext.sampleRate, selectedBinCount);
    latestPower = null;
    peakReadout.textContent = "Waiting for audio…";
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
    setAxisLabels(frequencies[frequencies.length - 1]);
    if (configured) {
      configured.resolve();
      configured = null;
    }
  } else if (message.type === "spectrum") {
    latestPower = new Float32Array(message.power);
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
