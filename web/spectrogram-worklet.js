const BLOCK_SIZE = 64;

class ResonateSpectrogramCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(BLOCK_SIZE);
    this.offset = 0;
  }

  process(inputs, outputs) {
    for (const channel of outputs[0] || []) channel.fill(0);

    const input = inputs[0]?.[0];
    if (input) {
      let sourceIndex = 0;
      while (sourceIndex < input.length) {
        const copied = Math.min(
          BLOCK_SIZE - this.offset,
          input.length - sourceIndex,
        );
        this.samples.set(input.subarray(sourceIndex, sourceIndex + copied), this.offset);
        this.offset += copied;
        sourceIndex += copied;

        if (this.offset === BLOCK_SIZE) {
          const completeBlock = this.samples;
          this.samples = new Float32Array(BLOCK_SIZE);
          this.offset = 0;
          this.port.postMessage(
            { type: "samples", buffer: completeBlock.buffer },
            [completeBlock.buffer],
          );
        }
      }
    }

    return true;
  }
}

registerProcessor("resonate-spectrogram-capture", ResonateSpectrogramCapture);
