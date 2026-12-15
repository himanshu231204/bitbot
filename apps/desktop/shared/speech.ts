/**
 * Model speech samples: 24 kHz, 16-bit signed little-endian mono PCM into a
 * small jitter buffer. No Electron or DOM here, so the audio worklet and
 * node:test use the same buffer.
 */

export const SPEECH_SAMPLE_RATE = 24000;
export const JITTER_PREFILL_MS = 100;
export const JITTER_PREFILL_FRAMES = (SPEECH_SAMPLE_RATE * JITTER_PREFILL_MS) / 1000;

/** Convert 16-bit little-endian mono PCM to floats in [-1, 1). */
export function pcm16ToFloat32(pcm: Uint8Array): Float32Array {
  const frames = Math.floor(pcm.byteLength / 2);
  const out = new Float32Array(frames);
  const view = new DataView(pcm.buffer, pcm.byteOffset, frames * 2);
  for (let i = 0; i < frames; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

/**
 * Holds speech samples until there is enough to start playing, then hands
 * them out in order. If it runs dry mid-reply it pauses and waits for the
 * prefill again, so speech does not trickle or stutter.
 */
export class SpeechBuffer {
  private chunks: Float32Array[] = [];
  private offset = 0;
  private frames = 0;
  private playing = false;

  constructor(private readonly prefillFrames: number = JITTER_PREFILL_FRAMES) {}

  get bufferedFrames(): number {
    return this.frames;
  }

  get started(): boolean {
    return this.playing;
  }

  push(samples: Float32Array): void {
    if (samples.length === 0) return;
    this.chunks.push(samples);
    this.frames += samples.length;
  }

  /**
   * Fill `out` with the next samples, or silence while waiting for the
   * prefill. Returns how many real samples were written (the rest is zero).
   */
  pull(out: Float32Array): number {
    out.fill(0);
    if (!this.playing) {
      if (this.frames < this.prefillFrames) return 0;
      this.playing = true;
    }
    let written = 0;
    while (written < out.length && this.chunks.length > 0) {
      const chunk = this.chunks[0]!;
      const take = Math.min(chunk.length - this.offset, out.length - written);
      out.set(chunk.subarray(this.offset, this.offset + take), written);
      written += take;
      this.offset += take;
      this.frames -= take;
      if (this.offset === chunk.length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    if (this.frames === 0) this.playing = false;
    return written;
  }

  /** Drop every queued sample and wait for a fresh prefill before playing again. */
  flush(): void {
    this.chunks = [];
    this.offset = 0;
    this.frames = 0;
    this.playing = false;
  }
}
