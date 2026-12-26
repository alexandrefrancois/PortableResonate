const BLOCK_SIZES = [64, 128, 256, 512];

class ResonateSpectrogramCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.setBlockSize(options?.processorOptions?.blockSize ?? 128);
    this.port.onmessage = (event) => {
      if (event.data.type === "set-block-size") {
        this.setBlockSize(event.data.blockSize);
      }
    };
  }

  setBlockSize(blockSize) {
    if (!BLOCK_SIZES.includes(blockSize)) return;
    this.blockSize = blockSize;
    this.samples = new Float32Array(blockSize);
    this.offset = 0;
  }

  process(inputs, outputs) {
    for (const channel of outputs[0] || []) channel.fill(0);

    const input = inputs[0]?.[0];
    if (input) {
      let sourceIndex = 0;
      while (sourceIndex < input.length) {
        const copied = Math.min(
          this.blockSize - this.offset,
          input.length - sourceIndex,
        );
        this.samples.set(input.subarray(sourceIndex, sourceIndex + copied), this.offset);
        this.offset += copied;
        sourceIndex += copied;

        if (this.offset === this.blockSize) {
          const completeBlock = this.samples;
          this.samples = new Float32Array(this.blockSize);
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
