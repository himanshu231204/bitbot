// Runs on the audio thread: queues 24 kHz speech and outputs silence until
// enough has arrived, or after a flush.
import { SpeechBuffer } from "../../../shared/speech";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

type PlaybackMessage = { type: "push"; samples: Float32Array } | { type: "flush" };

class SpeechProcessor extends AudioWorkletProcessor {
  private readonly buffer = new SpeechBuffer();

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<PlaybackMessage>) => {
      const message = event.data;
      if (message.type === "push") this.buffer.push(message.samples);
      else if (message.type === "flush") this.buffer.flush();
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (out) this.buffer.pull(out);
    return true;
  }
}

registerProcessor("bitbot-speech", SpeechProcessor);
