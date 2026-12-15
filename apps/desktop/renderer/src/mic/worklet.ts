// Runs on the audio thread: turns the mic's samples into PCM chunks.
import { PcmChunker } from "../../../shared/pcm";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class PcmProcessor extends AudioWorkletProcessor {
  private readonly chunker = new PcmChunker();

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (samples) {
      for (const chunk of this.chunker.push(samples)) this.port.postMessage(chunk, [chunk]);
    }
    return true;
  }
}

registerProcessor("bitbot-pcm", PcmProcessor);
