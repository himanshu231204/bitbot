// Main's mic rules: what gets through to the worker, and what the dialog asks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { MicSession } = require(join(app, "dist/main/capture/mic.js"));
const { consentPrompt } = require(join(app, "dist/main/consent.js"));

const chunk = () => new ArrayBuffer(3200);

function session(consented = true) {
  const sent = [];
  const states = [];
  const mic = new MicSession((s) => states.push(s));
  mic.begin(consented);
  mic.connect((pcm) => (sent.push(pcm), true));
  return { mic, sent, states };
}

test("chunks reach the channel while the mic is live", () => {
  const { mic, sent, states } = session();
  assert.equal(mic.accept(chunk()), true);
  assert.equal(mic.accept(new Uint8Array(3200)), true);
  assert.deepEqual(
    sent.map((b) => b.length),
    [3200, 3200],
  );
  assert.deepEqual(states, ["live"]);
});

test("nothing is sent from the first chunk after mute", () => {
  const { mic, sent } = session();
  mic.setMuted(true);
  assert.equal(mic.accept(chunk()), false);
  assert.equal(sent.length, 0);
  mic.setMuted(false);
  // The chunk the worklet was filling still holds audio from the muted time.
  assert.equal(mic.accept(chunk()), false);
  assert.equal(mic.accept(chunk()), true);
  assert.equal(sent.length, 1);
});

test("unmuting a mic that was not muted drops nothing", () => {
  const { mic } = session();
  mic.setMuted(false);
  assert.equal(mic.accept(chunk()), true);
});

test("only 3200-byte binary chunks pass", () => {
  const { mic, sent } = session();
  for (const bad of [new ArrayBuffer(3198), new ArrayBuffer(6400), "x".repeat(3200), null, 3200])
    assert.equal(mic.accept(bad), false);
  assert.equal(sent.length, 0);
});

test("without consent, a channel, or after a failure, the mic is off", () => {
  const declined = session(false);
  assert.equal(declined.mic.state, "off");
  assert.equal(declined.mic.allowed, false);
  assert.equal(declined.mic.accept(chunk()), false);

  const ended = session();
  ended.mic.disconnect();
  assert.equal(ended.mic.allowed, false);
  assert.equal(ended.mic.accept(chunk()), false);
  assert.deepEqual(ended.states, ["live", "off"]);

  const failed = session();
  failed.mic.fail();
  assert.equal(failed.mic.state, "off");
  assert.equal(failed.mic.allowed, false);
});

test("a new session starts unmuted", () => {
  const { mic } = session();
  mic.setMuted(true);
  mic.disconnect();
  mic.begin(true);
  mic.connect(() => true);
  assert.equal(mic.state, "live");
});

test("the dialog offers screen with and without mic", () => {
  const prompt = consentPrompt("gemini", true);
  assert.deepEqual(prompt.buttons, ["Cancel", "Share screen only", "Share screen and mic"]);
  assert.deepEqual(prompt.choices, [
    null,
    { screen: true, mic: false },
    { screen: true, mic: true },
  ]);
  assert.match(prompt.detail, /Google/);
  assert.match(prompt.detail, /billed/);
  assert.doesNotMatch(consentPrompt("local", false).detail, /Google/);
});

test("Gemini without screen sharing asks about the mic; the fake worker does not", () => {
  const prompt = consentPrompt(null, true);
  assert.deepEqual(prompt.buttons, ["Cancel", "No mic", "Use mic"]);
  assert.deepEqual(prompt.choices, [
    null,
    { screen: false, mic: false },
    { screen: false, mic: true },
  ]);
  assert.equal(consentPrompt(null, false), null);
});
