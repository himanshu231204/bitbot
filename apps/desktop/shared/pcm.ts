/**
 * Float samples from the audio thread to the media channel's mic format:
 * 16-bit signed little-endian mono PCM at 16 kHz, in 100 ms chunks.
 * No Electron or DOM here, so node:test can drive it.
 */

export const MIC_SAMPLE_RATE = 16000;
export const CHUNK_SAMPLES = 1600;
export const CHUNK_BYTES = CHUNK_SAMPLES * 2;

export class PcmChunker {
  private chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
  private filled = 0;

  /** Add samples and return every chunk now full. */
  push(samples: Float32Array): ArrayBuffer[] {
    const full: ArrayBuffer[] = [];
    for (const sample of samples) {
      const s = Number.isNaN(sample) ? 0 : Math.max(-1, Math.min(1, sample));
      this.chunk.setInt16(this.filled * 2, Math.round(s * (s < 0 ? 32768 : 32767)), true);
      if (++this.filled === CHUNK_SAMPLES) {
        full.push(this.chunk.buffer as ArrayBuffer);
        this.chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
        this.filled = 0;
      }
    }
    return full;
  }
}
