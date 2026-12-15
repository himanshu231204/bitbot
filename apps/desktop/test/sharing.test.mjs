// The line that says what is leaving the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { sharingLine } = require(join(app, "dist/shared/sharing.js"));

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
