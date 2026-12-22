// The dialogs main shows before memory is turned on and before it is wiped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { memoryEnablePrompt, memoryForgetPrompt } = require(join(app, "dist/main/consent.js"));

test("turning memory on says what is saved and that nothing but text is kept", () => {
  const p = memoryEnablePrompt(false);
  assert.match(p.detail, /text notes/);
  assert.match(p.detail, /never saves audio, screen images, passwords or keys/);
  assert.match(p.detail, /Forget everything/);
  assert.deepEqual(p.buttons, ["Cancel", "Turn on memory"]);
});

test("the Gemini session's prompt says note text goes to Google; the local one does not", () => {
  assert.match(memoryEnablePrompt(true).detail, /sends each saved note's text to Google/);
  assert.doesNotMatch(memoryEnablePrompt(false).detail, /Google/);
});

test("the local prompt does not promise what a later Gemini session would break", () => {
  assert.match(memoryEnablePrompt(false).detail, /until you start a Gemini session/);
});

test("forgetting names how many memories go and cannot be undone", () => {
  assert.match(memoryForgetPrompt(1).detail, /1 saved memory /);
  assert.match(memoryForgetPrompt(12).detail, /12 saved memories /);
  assert.match(memoryForgetPrompt(2).detail, /cannot be undone/);
  assert.deepEqual(memoryForgetPrompt(2).buttons, ["Cancel", "Forget everything"]);
});
