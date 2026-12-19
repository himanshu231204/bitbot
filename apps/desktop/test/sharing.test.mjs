// The line that says what is leaving the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { sharingLine, screenSharingLine, micSharingLine } = require(
  join(app, "dist/shared/sharing.js"),
);

test("the sharing line covers screen and mic", () => {
  const to = "gemini";
  const cases = [
    ["gemini", "live", "Sharing all displays and your mic with Gemini"],
    ["gemini", "muted", "Sharing all displays with Gemini · mic muted"],
    ["gemini", "off", "Sharing all displays with Gemini"],
    [null, "live", "Sharing your mic with Gemini"],
    [null, "muted", "Mic muted"],
    [null, "off", ""],
  ];
  for (const [screen, state, line] of cases) assert.equal(sharingLine(screen, { state, to }), line);
  assert.equal(
    sharingLine("local", { state: "live", to: "local" }),
    "Sharing all displays and your mic with the local test worker",
  );
});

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
