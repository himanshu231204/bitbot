// Opt-in on a disposable Windows desktop only. Uses a uniquely named blank
// Notepad file, not an existing document. Leaves the test window for inspection.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UiaReader } from "../../../dist/main/actions/ui-automation.js";
import { PowerShellActionDriver } from "../../../dist/main/actions/action-driver.js";
import { DispatchGate } from "../../../dist/main/actions/dispatch-gate.js";
import { ScreenActions } from "../../../dist/main/actions/screen-actions.js";

assert.equal(process.platform, "win32");
assert.equal(
  process.env.BITBOT_NATIVE_INPUT_SMOKE,
  "1",
  "Run only on a disposable Windows desktop",
);
const dir = mkdtempSync(path.join(tmpdir(), "bitbot-input-"));
const title = path.basename(dir) + ".txt";
const file = path.join(dir, title);
writeFileSync(file, "");
const powershell = path.join(
  process.env.SystemRoot,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const inspect = () =>
  JSON.parse(
    execFileSync(
      powershell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-MTA",
        "-File",
        fileURLToPath(new URL("./inspect.ps1", import.meta.url)),
        title,
      ],
      { encoding: "utf8", timeout: 10000 },
    ),
  ).value;
const child = spawn(path.join(process.env.SystemRoot, "System32", "notepad.exe"), [file], {
  detached: true,
  stdio: "ignore",
});
child.unref();
const live = () => new AbortController().signal;
const actions = new ScreenActions({
  reader: new UiaReader(),
  driver: new PowerShellActionDriver(),
  enabled: () => true,
  canClick: () => true,
  gate: new DispatchGate({ isActive: () => true }),
});
let read;
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    assert.equal(inspect().trim(), "");
    read = await actions.read("fixture", live());
    if (read.ok && /Supported focused editor available/.test(read.detail)) break;
  } catch {
    /* Not in the isolated fixture yet. */
  }
}
assert.ok(
  read?.ok && /Supported focused editor available/.test(read.detail),
  "Synthetic Notepad focus not eligible",
);
assert.equal(inspect().trim(), "");
const propose = (snapshot, input) => ({
  call_id: "test",
  based_on_frame_id: null,
  snapshot_id: snapshot.snapshot_id,
  input,
});
const result = await actions.input(
  "fixture",
  propose(read, { kind: "type_text", text: "BitBot synthetic input" }),
  live(),
);
assert.equal(result.outcome, "not_verified");
assert.equal(inspect().trim(), "BitBot synthetic input");
const fresh = await actions.read("fixture", live());
const key = await actions.input(
  "fixture",
  propose(fresh, { kind: "press_key", key: "Home" }),
  live(),
);
assert.equal(key.outcome, "not_verified");
assert.equal(inspect().trim(), "BitBot synthetic input");
const afterHome = await actions.read("fixture", live());
const marker = await actions.input(
  "fixture",
  propose(afterHome, { kind: "type_text", text: "START " }),
  live(),
);
assert.equal(marker.outcome, "not_verified");
assert.equal(inspect().trim(), "START BitBot synthetic input");
actions.cancel();
assert.equal(
  (
    await actions.input(
      "fixture",
      propose(fresh, { kind: "scroll", direction: "down", pages: 1 }),
      live(),
    )
  ).outcome,
  "blocked",
);
console.log("BITBOT_INPUT_SMOKE ok (synthetic fixture; leave open for manual cleanup)");
