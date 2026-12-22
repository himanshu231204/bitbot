// Local voice activity detection on synthetic PCM (#97). No network, no recordings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chunks, noise, silence, voice } from "./helpers/synthetic-audio.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const { VoiceActivity } = createRequire(import.meta.url)(join(app, "dist/main/voice/vad.js"));

/** Feed parts in order; returns [kind, msFromStart] for each event. */
function run(parts, vad = new VoiceActivity()) {
  const events = [];
  let clock = 0;
  for (const [audio, playing = false] of parts) {
    for (const chunk of chunks(audio)) {
      clock += 100;
      for (const e of vad.feed(chunk, clock, playing)) events.push(e);
    }
  }
  return { events, kinds: events.map((e) => e.kind), vad };
}

test("speech after silence starts quickly and ends at the last voiced sound, after the hangover", () => {
  const { events, kinds } = run([[silence(500)], [voice(800, 6000)], [silence(1000)]]);
  assert.deepEqual(kinds, ["speech_start", "speech_end"]);
  assert.ok(events[0].atMs >= 500 && events[0].atMs <= 560, `start ${events[0].atMs}`);
  assert.ok(events[1].atMs >= 1240 && events[1].atMs <= 1320, `end ${events[1].atMs}`);
});

test("a short pause inside a sentence does not end the speech", () => {
  const { kinds, vad } = run([
    [silence(300)],
    [voice(500, 6000)],
    [silence(300)],
    [voice(500, 6000)],
  ]);
  assert.deepEqual(kinds, ["speech_start"]);
  assert.equal(vad.speaking, true);
});

test("silence, steady background noise, hiss and a click are not speech", () => {
  assert.deepEqual(run([[silence(3000)]]).kinds, []);
  assert.deepEqual(run([[noise(3000, 400)]]).kinds, []);
  assert.deepEqual(run([[silence(500)], [noise(1500, 9000)]]).kinds, []);
  assert.deepEqual(run([[silence(500)], [voice(40, 12000)], [silence(960)]]).kinds, []);
});

test("speech is found over steady room noise", () => {
  const mix = (a, b) => {
    const out = Buffer.alloc(a.length);
    for (let i = 0; i < a.length; i += 2)
      out.writeInt16LE(Math.max(-32768, Math.min(32767, a.readInt16LE(i) + b.readInt16LE(i))), i);
    return out;
  };
  const { kinds } = run([[noise(2000, 500)], [mix(voice(800, 7000), noise(800, 500, 9))]]);
  assert.deepEqual(kinds, ["speech_start"]);
});

test("speech during playback is a barge-in, reported once", () => {
  const { events, kinds } = run([
    [silence(500), false],
    [silence(1000), true],
    [voice(1000, 6000), true],
  ]);
  assert.deepEqual(
    kinds.filter((k) => k === "barge_in"),
    ["barge_in"],
  );
  const barge = events.find((e) => e.kind === "barge_in");
  assert.ok(barge.sinceMs >= 1500 && barge.sinceMs <= 1560, `since ${barge.sinceMs}`);
  assert.ok(barge.atMs - barge.sinceMs <= 400, `took ${barge.atMs - barge.sinceMs}`);
});

test("BitBot's own voice leaking into the mic does not interrupt it", () => {
  // Residual echo after the browser's echo cancellation, at a steady level.
  assert.deepEqual(run([[silence(500)], [voice(8000, 1500), true]]).kinds, []);
  // A leak loud enough to pass the fixed floor is learnt from the start of playback.
  assert.deepEqual(run([[silence(500)], [voice(8000, 5000), true]]).kinds, []);
});

test("the user talking well above the echo still interrupts", () => {
  const { kinds } = run([
    [silence(500)],
    [voice(2000, 1500), true],
    [voice(800, 9000, { pitch: 190 }), true],
  ]);
  assert.ok(kinds.includes("barge_in"), kinds.join());
});

test("a cough-length sound during playback does not interrupt", () => {
  const { kinds } = run([
    [silence(500)],
    [silence(500), true],
    [voice(120, 9000), true],
    [silence(780), true],
  ]);
  assert.ok(!kinds.includes("barge_in"), kinds.join());
});

test("reset forgets speech in progress; a chunk that is not whole samples is ignored", () => {
  const { vad } = run([[silence(300)], [voice(500, 6000)]]);
  assert.equal(vad.speaking, true);
  vad.reset();
  assert.equal(vad.speaking, false);
  assert.deepEqual(vad.feed(Buffer.alloc(3), 10, false), []);
});
