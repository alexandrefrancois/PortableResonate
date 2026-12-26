const BLOCK_SIZE = 64; // 512;

class ResonateMicrophoneCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(BLOCK_SIZE);
    this.offset = 0;
  }

  process(inputs, outputs) {
    const output = outputs[0] || [];
    for (const channel of output) channel.fill(0);

    const input = inputs[0]?.[0];
    if (input) {
      let sourceIndex = 0;
      while (sourceIndex < input.length) {
        const copied = Math.min(
          BLOCK_SIZE - this.offset,
          input.length - sourceIndex,
        );
        this.samples.set(
          input.subarray(sourceIndex, sourceIndex + copied),
          this.offset,
        );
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

    // The muted output keeps the capture node in the active audio graph.
    return true;
  }
}

registerProcessor("resonate-microphone-capture", ResonateMicrophoneCapture);
