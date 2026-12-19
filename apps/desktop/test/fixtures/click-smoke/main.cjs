// Windows-only Electron app for #78: a synthetic window whose button renames
// itself, clicked through the real UI Automation reader, gate and driver.
// No worker, media or private data. Prints one JSON line with the results.
const { app, BrowserWindow } = require("electron");
const { UiaReader } = require("../../../dist/main/ui-automation.js");
const { ScreenActions } = require("../../../dist/main/screen-actions.js");
const { PowerShellActionDriver } = require("../../../dist/main/action-driver.js");

const PAGE = `<!doctype html><title>BitBot click fixture</title>
<body style="margin:0;display:grid;place-items:center;height:100vh;font:20px sans-serif">
<button id="b" style="font-size:20px;padding:12px 24px"
  onclick="this.textContent = this.textContent === 'Turn on' ? 'Turn off' : 'Turn on'">Turn on</button>
</body>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = () => new AbortController().signal;
const trace = [];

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

/** Read until the fixture's button is in front, focusing the window meanwhile. */
async function readButton(actions, taskId, win, name) {
  for (let i = 0; i < 40; i++) {
    if (win) {
      win.show();
      win.focus();
    }
    const read = await actions.read(taskId, live());
    const line = read.ok && read.detail.split("\n").find((l) => l.endsWith(JSON.stringify(name)));
    if (line) return { snapshotId: read.snapshot_id, ref: line.split(" ")[0] };
    trace.push(`read ${i}: ${read.ok ? read.detail.slice(0, 200) : read.detail}`);
    await sleep(250);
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

app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(async () => {
    if (process.platform !== "win32") throw new Error("Click smoke requires Windows");
    app.setAccessibilitySupportEnabled(true);
    const win = new BrowserWindow({
      width: 520,
      height: 320,
      show: true,
      title: "BitBot click fixture",
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
    const reader = new UiaReader();
    const results = {};

    // Valid: verified only after a fresh read shows the renamed button.
    {
      const { actions, timings } = actionsWith(reader);
      const snap = await readButton(actions, "t-valid", win, "Turn on");
      const r = await actions.click("t-valid", proposal(snap, "Turn off"), live());
      if (r.outcome !== "verified") throw new Error(`valid click: ${JSON.stringify(r)}`);
      results.valid = {
        outcome: r.outcome,
        dispatchMs: Math.round(at(timings, "input_dispatched") - at(timings, "action_proposed")),
        verifyMs: Math.round(at(timings, "verified_action") - at(timings, "input_dispatched")),
      };
    }

    // Stale: a read older than the limit is refused and nothing changes.
    {
      const { actions } = actionsWith(reader, { maxSnapshotAgeMs: 50 });
      const snap = await readButton(actions, "t-stale", win, "Turn off");
      await sleep(120);
      const r = await actions.click("t-stale", proposal(snap, "Turn on"), live());
      if (r.outcome !== "blocked") throw new Error(`stale click: ${JSON.stringify(r)}`);
      results.stale = { outcome: r.outcome };
    }

    // Focus changed: another window in front blocks the click.
    {
      const { actions } = actionsWith(reader);
      const snap = await readButton(actions, "t-focus", win, "Turn off");
      const other = new BrowserWindow({ width: 300, height: 200, show: true, title: "Other" });
      await other.loadURL("data:text/html,<title>Other</title><p>Other window</p>");
      other.focus();
      await sleep(400);
      const r = await actions.click("t-focus", proposal(snap, "Turn on"), live());
      other.destroy();
      if (r.outcome !== "blocked") throw new Error(`focus-changed click: ${JSON.stringify(r)}`);
      results.focusChanged = { outcome: r.outcome };
    }

    // Stop once the native host has started: it is killed, the click is
    // cancelled, the button keeps its name, and a late proposal from that
    // read cannot run.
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
      const snap = await readButton(actions, "t-stop", win, "Turn off");
      const r = await actions.click("t-stop", proposal(snap, "Turn on"), stop.signal);
      if (!started) throw new Error(`stop: the driver never started: ${JSON.stringify(r)}`);
      actions.cancel();
      await sleep(600);
      const late = await actions.click("t-stop", proposal(snap, "Turn on"), live());
      const check = actionsWith(reader).actions;
      const still = await readButton(check, "t-check", win, "Turn off");
      if (r.outcome !== "cancelled" || late.outcome !== "blocked" || !still)
        throw new Error(`stop: ${JSON.stringify({ r, late })}`);
      results.stop = { outcome: r.outcome, late: late.outcome };
    }

    console.log(`BITBOT_CLICK_SMOKE ok ${JSON.stringify(results)}`);
    app.exit(0);
  })
  .catch((error) => {
    console.error(error?.stack ?? String(error));
    console.error(trace.slice(-12).join("\n"));
    app.exit(1);
  });
