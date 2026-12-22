// Synthetic 16 kHz PCM for voice tests. No recordings.
const RATE = 16000;

/** Voiced-like sound: harmonics of a pitch under a syllable-rate envelope. */
export function voice(ms, level, { pitch = 140, from = 0 } = {}) {
  return pcm(ms, (t) => {
    const at = t + from / 1000;
    const envelope = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * at);
    let s = 0;
    for (const [k, a] of [
      [1, 0.5],
      [2, 0.4],
      [4, 0.35],
      [7, 0.2],
    ])
      s += a * Math.sin(2 * Math.PI * pitch * k * at);
    return level * envelope * s;
  });
}

/** Deterministic white noise. */
export function noise(ms, level, seed = 1) {
  let x = seed;
  return pcm(ms, () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return level * ((x / 0x7fffffff) * 2 - 1);
  });
}

export function silence(ms) {
  return Buffer.alloc((RATE * 2 * ms) / 1000);
}

function pcm(ms, sample) {
  const n = (RATE * ms) / 1000;
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample(i / RATE)))), i * 2);
  return out;
}

/** The buffer as the mic sends it: 100 ms chunks. */
export function chunks(buffer) {
  const out = [];
  for (let i = 0; i < buffer.length; i += 3200) out.push(buffer.subarray(i, i + 3200));
  return out;
}
