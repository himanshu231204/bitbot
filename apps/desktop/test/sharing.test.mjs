// The line that says what is leaving the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { screenSharingLine, micSharingLine } = require(join(app, "dist/shared/sharing.js"));

test("screenSharingLine covers active, paused and off for gemini and local", () => {
  const cases = [
    [{ state: "active", to: "gemini" }, "Sharing all displays with Gemini"],
    [{ state: "active", to: "local" }, "Sharing all displays with the local test worker"],
    [{ state: "paused", to: "gemini" }, "Screen sharing paused"],
    [{ state: "paused", to: "local" }, "Screen sharing paused"],
    [{ state: "off", to: "gemini" }, "Screen off"],
    [{ state: "off", to: "local" }, "Screen off"],
  ];
  for (const [status, line] of cases) assert.equal(screenSharingLine(status), line);
});

test("one shared window is named", () => {
  const status = { state: "active", to: "gemini", window: "Notes" };
  assert.equal(screenSharingLine(status), 'Sharing only the window "Notes" with Gemini');
});

test("a privacy pause says why, and differs from the user's own pause", () => {
  const line = (reason) => screenSharingLine({ state: "paused", to: "gemini", reason });
  assert.equal(line("password"), "Paused for privacy: a password field is in front");
  assert.equal(
    line("sensitive_window"),
    "Paused for privacy: a banking or password window is in front",
  );
  assert.equal(
    line("blocked_window"),
    "Paused for privacy: a window on your block list is in front",
  );
  assert.equal(
    line("check_failed"),
    "Paused for privacy: BitBot cannot tell which window is in front",
  );
  assert.equal(
    line("list_unreadable"),
    "Paused for privacy: your block list could not be read. Save it again",
  );
  assert.equal(
    line("window_closed"),
    "Paused: the window you shared was closed. Start a new session to share again",
  );
  assert.equal(line("window_minimized"), "Paused: the window you shared is minimized");
  assert.equal(line("window_unseen"), "Paused for privacy: click the window you want to share");
  assert.equal(line("checking"), "Checking for private windows before sharing");
});

test("micSharingLine covers live, muted and off for gemini and local", () => {
  const cases = [
    [{ state: "live", to: "gemini" }, "Mic live · Gemini"],
    [{ state: "live", to: "local" }, "Mic live · the local test worker"],
    [{ state: "muted", to: "gemini" }, "Mic muted"],
    [{ state: "muted", to: "local" }, "Mic muted"],
    [{ state: "off", to: "gemini" }, "Mic off"],
    [{ state: "off", to: "local" }, "Mic off"],
  ];
  for (const [status, line] of cases) assert.equal(micSharingLine(status), line);
});
