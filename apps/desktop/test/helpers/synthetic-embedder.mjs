// A deterministic stand-in for the Gemini embedding API. Words in one group
// land on the same dimension, so "browser" is close to "Brave" with no
// shared keyword. Synthetic data only; no network, no key.
const GROUPS = [
  ["browser", "brave", "chrome", "firefox"],
  ["diagram", "flow", "chart", "drawing"],
  ["music", "song", "playlist"],
];
export const DIMS = 8;

export function vectorFor(text) {
  const v = new Float32Array(DIMS);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const group = GROUPS.findIndex((g) => g.includes(word));
    if (group >= 0) v[group] += 1;
    else {
      let h = 0;
      for (const ch of word) h = (h * 31 + ch.codePointAt(0)) >>> 0;
      v[GROUPS.length + (h % (DIMS - GROUPS.length))] += 0.25;
    }
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export function syntheticEmbedder({ fail = false } = {}) {
  const calls = [];
  return {
    model: "synthetic-1",
    dims: DIMS,
    calls,
    async embed(text, task) {
      calls.push({ text, task });
      if (fail) throw new Error("embedding unavailable");
      return vectorFor(text);
    },
  };
}
