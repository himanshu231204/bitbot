// Float samples from the audio thread to 16-bit little-endian chunks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { PcmChunker, MIC_SAMPLE_RATE, CHUNK_SAMPLES, CHUNK_BYTES } = require(
  join(app, "dist/shared/pcm.js"),
);

const tone = (hz, samples) =>
  Float32Array.from({ length: samples }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / MIC_SAMPLE_RATE),
  );

test("chunks are 100 ms of 16 kHz 16-bit mono", () => {
  assert.equal(MIC_SAMPLE_RATE, 16000);
  assert.equal(CHUNK_SAMPLES, 1600);
  assert.equal(CHUNK_BYTES, 3200);
});

test("a synthetic tone comes out as little-endian chunks across render quanta", () => {
  const input = tone(1000, 4000);
  const chunker = new PcmChunker();
  const chunks = [];
  // The audio thread delivers 128 samples at a time.
  for (let i = 0; i < input.length; i += 128)
    chunks.push(...chunker.push(input.subarray(i, i + 128)));
  assert.equal(chunks.length, 2);
  const out = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  assert.equal(out.length, 2 * CHUNK_BYTES);
  for (let i = 0; i < 3200; i++) {
    const s = input[i];
    assert.ok(Math.abs(out.readInt16LE(i * 2) - s * (s < 0 ? 32768 : 32767)) <= 1, `sample ${i}`);
  }
});

test("values outside the range are clamped and NaN is silence", () => {
  const input = new Float32Array(CHUNK_SAMPLES);
  input.set([2, -2, Number.NaN, 1, -1]);
  const [chunk] = new PcmChunker().push(input);
  const out = Buffer.from(chunk);
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => out.readInt16LE(i * 2)),
    [32767, -32768, 0, 32767, -32768],
  );
});
