// Model speech samples: 24 kHz 16-bit little-endian PCM into a jitter buffer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const {
  SPEECH_SAMPLE_RATE,
  JITTER_PREFILL_MS,
  JITTER_PREFILL_FRAMES,
  pcm16ToFloat32,
  SpeechBuffer,
} = require(join(app, "dist/shared/speech.js"));

const ramp = (count, start = 0) => Float32Array.from({ length: count }, (_, i) => start + i);
const zeros = (count) => new Float32Array(count);

test("speech is 24 kHz mono PCM with a 100 ms jitter prefill", () => {
  assert.equal(SPEECH_SAMPLE_RATE, 24000);
  assert.equal(JITTER_PREFILL_MS, 100);
  assert.equal(JITTER_PREFILL_FRAMES, 2400);
});

test("16-bit little-endian PCM becomes signed float samples", () => {
  const pcm = Buffer.from([0x00, 0x00, 0xff, 0x7f, 0x00, 0x80, 0xff, 0xff, 0x01, 0x00]);
  const out = pcm16ToFloat32(new Uint8Array(pcm));
  const expected = [0, 32767 / 32768, -1, -1 / 32768, 1 / 32768];
  assert.equal(out.length, expected.length);
  expected.forEach((value, i) => assert.ok(Math.abs(out[i] - value) < 1e-7, `sample ${i}`));
});

test("playback waits for the prefill, then keeps sample order across chunks and pulls", () => {
  const buffer = new SpeechBuffer();
  const out = new Float32Array(128);
  buffer.push(ramp(JITTER_PREFILL_FRAMES - 1));
  assert.equal(buffer.pull(out), 0);
  assert.equal(buffer.started, false);
  assert.deepEqual([...out], [...zeros(128)]);
  assert.equal(buffer.bufferedFrames, JITTER_PREFILL_FRAMES - 1);

  buffer.push(new Float32Array([2399]));
  assert.equal(buffer.pull(out), 128);
  assert.equal(buffer.started, true);
  assert.deepEqual([...out], [...ramp(128)]);

  const clear = new SpeechBuffer();
  clear.push(new Float32Array(2000).fill(1));
  clear.push(new Float32Array(400).fill(2));
  const first = new Float32Array(1500);
  assert.equal(clear.pull(first), 1500);
  assert.ok(first.every((sample) => sample === 1));
  const second = new Float32Array(1000);
  assert.equal(clear.pull(second), 900);
  assert.deepEqual([...second.subarray(0, 500)], new Array(500).fill(1));
  assert.deepEqual([...second.subarray(500, 900)], new Array(400).fill(2));
  assert.deepEqual([...second.subarray(900)], new Array(100).fill(0));
  assert.equal(clear.bufferedFrames, 0);
  assert.equal(clear.started, false);
});

test("an underrun pauses until a fresh prefill arrives", () => {
  const buffer = new SpeechBuffer();
  buffer.push(ramp(JITTER_PREFILL_FRAMES, 1));
  const out = new Float32Array(128);
  assert.equal(buffer.pull(out), 128);
  assert.equal(buffer.pull(new Float32Array(JITTER_PREFILL_FRAMES)), JITTER_PREFILL_FRAMES - 128);
  assert.equal(buffer.started, false);

  buffer.push(new Float32Array(JITTER_PREFILL_FRAMES - 1).fill(3));
  assert.equal(buffer.pull(out), 0);
  assert.deepEqual([...out], [...zeros(128)]);

  buffer.push(new Float32Array([4]));
  assert.equal(buffer.pull(out), 128);
  assert.equal(buffer.started, true);
  assert.equal(out[0], 3);
  assert.equal(out[127], 3);
});

test("Stop during playback leaves no queued audio", () => {
  const buffer = new SpeechBuffer();
  buffer.push(new Float32Array(JITTER_PREFILL_FRAMES + 1000).fill(0.5));
  const out = new Float32Array(128);
  assert.equal(buffer.pull(out), 128);
  assert.equal(buffer.started, true);
  assert.ok(buffer.bufferedFrames > 0);

  buffer.push(new Float32Array(480).fill(0.25));
  buffer.flush();
  assert.equal(buffer.bufferedFrames, 0);
  assert.equal(buffer.started, false);
  assert.equal(buffer.pull(out), 0);
  assert.deepEqual([...out], [...zeros(128)]);

  // A new reply starts cleanly after the flush.
  buffer.push(new Float32Array(JITTER_PREFILL_FRAMES).fill(7));
  assert.equal(buffer.pull(out), 128);
  assert.ok(out.every((sample) => sample === 7));
});
