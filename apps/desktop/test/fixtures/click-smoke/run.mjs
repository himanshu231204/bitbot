// Windows-only click smoke for #78: a native test window, clicked through the
// real UI Automation reader, gate and driver. Prints progress as it goes and
// one "BITBOT_CLICK_SMOKE ok {...}" line on success. The reader skips web page
// content on purpose (UI Automation Document), so the window is WinForms.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const dist = fileURLToPath(new URL("../../../dist/main/", import.meta.url));
const { UiaReader } = require(path.join(dist, "ui-automation.js"));
const { ScreenActions } = require(path.join(dist, "screen-actions.js"));
const { PowerShellActionDriver } = require(path.join(dist, "action-driver.js"));

const log = (line) => console.log(`click smoke: ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = () => new AbortController().signal;
const children = [];

function openWindow(plain = false) {
  const powershell = path.join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script = fileURLToPath(new URL("./fixture.ps1", import.meta.url));
  const args = ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", script];
  const child = spawn(powershell, plain ? [...args, "-Plain"] : args, { stdio: "ignore" });
  children.push(child);
}

function actionsWith(reader, options = {}) {
  const timings = [];
  const actions = new ScreenActions({
    reader,
    driver: new PowerShellActionDriver(),
    enabled: () => true,
    timing: { record: (r) => timings.push(r) },
    ...options,
  });
  return { actions, timings };
}

/** Read until the fixture button with this name is in front. */
async function readButton(actions, taskId, name, tries = 20) {
  for (let i = 1; i <= tries; i++) {
    const read = await actions.read(taskId, live());
    const line = read.ok && read.detail.split("\n").find((l) => l.endsWith(JSON.stringify(name)));
    if (line) return { snapshotId: read.snapshot_id, ref: line.split(" ")[0] };
    const seen = read.ok ? read.detail.replace(/\n/g, " | ").slice(0, 200) : read.detail;
    log(`${taskId} read ${i}: ${seen}`);
    await sleep(300);
  }
  throw new Error(`the fixture button "${name}" never appeared in front`);
}

const proposal = (snap, expected) => ({
  call_id: "c",
  based_on_frame_id: null,
  snapshot_id: snap.snapshotId,
  target: { ref: snap.ref },
  expect: { name: expected },
});
const at = (timings, stage) => timings.find((t) => t.stage === stage)?.tsMs;

async function main() {
  if (process.platform !== "win32") throw new Error("Click smoke requires Windows");
  openWindow();
  const reader = new UiaReader();
  const results = {};

  // Valid: verified only after a fresh read shows the renamed button.
  {
    const { actions, timings } = actionsWith(reader);
    const snap = await readButton(actions, "t-valid", "Turn on");
    const r = await actions.click("t-valid", proposal(snap, "Turn off"), live());
    log(`valid: ${JSON.stringify(r)}`);
    if (r.outcome !== "verified") throw new Error("valid click was not verified");
    results.valid = {
      outcome: r.outcome,
      dispatchMs: Math.round(at(timings, "input_dispatched") - at(timings, "action_proposed")),
      verifyMs: Math.round(at(timings, "verified_action") - at(timings, "input_dispatched")),
    };
  }

  // Stale: a read older than the limit is refused and nothing changes.
  {
    const { actions } = actionsWith(reader, { maxSnapshotAgeMs: 50 });
    const snap = await readButton(actions, "t-stale", "Turn off");
    await sleep(120);
    const r = await actions.click("t-stale", proposal(snap, "Turn on"), live());
    log(`stale: ${JSON.stringify(r)}`);
    if (r.outcome !== "blocked") throw new Error("stale click was not blocked");
    results.stale = { outcome: r.outcome };
  }

  // Stop once the native host has started: it is killed, the click is
  // cancelled, the button keeps its name, and a late proposal cannot run.
  {
    const stop = new AbortController();
    const real = new PowerShellActionDriver();
    let started = false;
    const { actions } = actionsWith(reader, {
      driver: {
        click: (target, signal) => {
          started = true;
          setTimeout(() => stop.abort(), 150);
          return real.click(target, signal);
        },
      },
    });
    const snap = await readButton(actions, "t-stop", "Turn off");
    const r = await actions.click("t-stop", proposal(snap, "Turn on"), stop.signal);
    actions.cancel();
    await sleep(600);
    const late = await actions.click("t-stop", proposal(snap, "Turn on"), live());
    log(`stop: ${JSON.stringify({ started, r, late })}`);
    await readButton(actionsWith(reader).actions, "t-check", "Turn off", 5);
    if (!started || r.outcome !== "cancelled" || late.outcome !== "blocked")
      throw new Error("Stop did not cancel the click");
    results.stop = { outcome: r.outcome, late: late.outcome };
  }

  // Focus changed (last, since it leaves another window in front).
  {
    const { actions } = actionsWith(reader);
    const snap = await readButton(actions, "t-focus", "Turn off");
    openWindow(true);
    await sleep(2500);
    const r = await actions.click("t-focus", proposal(snap, "Turn on"), live());
    log(`focus changed: ${JSON.stringify(r)}`);
    if (r.outcome !== "blocked") throw new Error("focus-changed click was not blocked");
    results.focusChanged = { outcome: r.outcome };
  }

  console.log(`BITBOT_CLICK_SMOKE ok ${JSON.stringify(results)}`);
}

main()
  .catch((error) => {
    console.error(error?.stack ?? String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) child.kill();
  });
