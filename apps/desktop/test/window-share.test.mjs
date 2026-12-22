// Sharing one chosen window instead of the whole desktop (#43).
import assert from "node:assert/strict";
import { test } from "node:test";

import windows from "../dist/main/capture/window-share.js";
import consent from "../dist/main/consent.js";

const { WindowPicker, captureWindow, identifyWindow } = windows;
const { consentPrompt } = consent;
const image = (width = 640, height = 400) => ({
  isEmpty: () => width === 0,
  getSize: () => ({ width, height }),
});
const source = (id, name, thumbnail = image()) => ({ id: `window:${id}:0`, name, thumbnail });

test("captures only the chosen window, sized to that window", async () => {
  const chosen = image(640, 400);
  const encoded = [];
  const snapshot = await captureWindow("22", {
    sources: async () => [source("11", "Mail"), source("22", "Notes", chosen)],
    encode: (thumbnail) => (encoded.push(thumbnail), Buffer.from([0xff, 0xd8])),
  });
  assert.equal(encoded.length, 1);
  assert.equal(encoded[0], chosen);
  assert.deepEqual(snapshot.displays, [
    { display_id: "window", bounds: { x: 0, y: 0, width: 640, height: 400 }, scale_factor: 1 },
  ]);
});

test("a window that is gone, minimized or blank gives no frame, never another window or a screen", async () => {
  const encode = () => assert.fail("nothing else may be encoded");
  for (const sources of [
    [],
    [source("11", "Mail")],
    [{ id: "screen:0:0", name: "Screen 1", thumbnail: image() }],
    [{ id: "screen:22:0", name: "Screen 22", thumbnail: image() }],
    [source("22", "Notes", image(0, 0))],
  ])
    assert.equal(await captureWindow("22", { sources: async () => sources, encode }), null);
});

test("the picker lists other programs' windows and accepts only one it offered", async () => {
  let sources = [
    source("5", "BitBot"),
    source("11", "Mail"),
    source("22", "  "),
    source("33", "a\u202egnp.exe\u0007"),
    { id: "screen:1:0", name: "Entire screen" },
    { id: "window:bad:0", name: "Odd" },
  ];
  const picker = new WindowPicker({ sources: async () => sources, own: () => ["window:5:1"] });
  assert.equal(picker.choose("11"), false, "nothing was offered yet");
  assert.deepEqual(await picker.list(), [
    { id: "11", title: "Mail" },
    { id: "33", title: "agnp.exe" },
  ]);
  for (const bad of ["5", "99", "", 11, {}, undefined]) assert.equal(picker.choose(bad), false);
  assert.equal(picker.chosen, null);
  assert.equal(picker.choose("11"), true);
  assert.deepEqual(picker.chosen, { id: "11", title: "Mail" });
  sources = [];
  await picker.list();
  assert.deepEqual(
    picker.chosen,
    { id: "11", title: "Mail" },
    "the choice is never dropped quietly",
  );
  assert.equal(picker.choose(null), true);
  assert.equal(picker.chosen, null);
});

test("a window is identified by its process before consent, or not at all", async () => {
  const shared = { processId: 7, processName: "notepad.exe", title: "Notes", minimized: false };
  const asked = [];
  assert.deepEqual(await identifyWindow("22", async (id) => (asked.push(id), { shared })), {
    windowId: "22",
    processId: 7,
    processName: "notepad.exe",
    title: "Notes",
  });
  assert.deepEqual(asked, ["22"]);
  assert.equal(await identifyWindow("22", async () => null), null);
  assert.equal(await identifyWindow("22", async () => ({ shared: null })), null);
});

test("whole-desktop consent names Google and the whole desktop", () => {
  const prompt = consentPrompt("gemini", true);
  assert.match(prompt.message, /whole desktop/);
  assert.match(prompt.detail, /every display/);
  assert.match(prompt.detail, /Google/);
  assert.equal(prompt.choices[0], null, "Cancel starts nothing");
});

test("one-window consent names Google, the window and its program, and nothing more", () => {
  const target = { windowId: "22", processId: 7, processName: "notepad.exe", title: "Notes\u202e" };
  const prompt = consentPrompt("gemini", true, { window: target });
  assert.match(prompt.message, /one window/);
  assert.match(prompt.detail, /Google/);
  assert.match(prompt.detail, /"Notes"/);
  assert.match(prompt.detail, /notepad\.exe/);
  assert.doesNotMatch(prompt.detail, /every display|\u202e/);
  assert.deepEqual(prompt.choices, consentPrompt("gemini", true).choices);
  assert.doesNotMatch(consentPrompt("local", false, { window: target }).detail, /Google/);
});

test("offline consent says what is shared and that it stays on this computer", () => {
  const window = { windowId: "22", processId: 7, processName: "notepad.exe", title: "Notes" };
  const whole = consentPrompt("ollama", false, { offline: true });
  assert.match(whole.message, /whole desktop/);
  assert.match(whole.detail, /every display/);
  const one = consentPrompt("ollama", false, { offline: true, window });
  assert.match(one.message, /one window/);
  assert.match(one.detail, /"Notes" \(notepad\.exe\)/);
  assert.doesNotMatch(one.detail, /every display/);
  for (const { detail } of [whole, one]) {
    assert.match(detail, /on this computer\. Nothing is sent to the internet/);
    assert.doesNotMatch(detail, /Google|Gemini/);
  }
});
