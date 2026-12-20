// Windows-only click smoke for #78: a native test window, clicked through the
// real UI Automation reader, gate and driver. Prints progress as it goes and
// one "BITBOT_CLICK_SMOKE ok {...}" line on success. The reader skips web page
// content on purpose (UI Automation Document), so the window is WinForms.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const dist = fileURLToPath(new URL("../../../dist/main/", import.meta.url));
const { UiaReader } = require(path.join(dist, "ui-automation.js"));
const { ScreenActions } = require(path.join(dist, "screen-actions.js"));
const { PowerShellActionDriver } = require(path.join(dist, "action-driver.js"));
const { powershellArgs, powershellEnv } = require(path.join(dist, "powershell-host.js"));

const log = (line) => console.log(`click smoke: ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = () => new AbortController().signal;
const children = [];

const powershell = () =>
  path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/**
 * Test-only: the reader answers "null" on any failure, on purpose. Run a copy
 * that prints the failure instead, and say which window is in front.
 */
function diagnose() {
  const source = readFileSync(path.join(dist, "uia-snapshot.ps1"), "utf8");
  const patched = source.replace(
    /'null'\s*\}\s*$/,
    '"DIAG " + $_.Exception.Message + " at line " + $_.InvocationInfo.ScriptLineNumber }',
  );
  const dir = mkdtempSync(path.join(tmpdir(), "bitbot-click-diag-"));
  const script = path.join(dir, "uia-diag.ps1");
  writeFileSync(script, patched);
  const run = (args) => {
    try {
      return execFileSync(powershell(), args, { encoding: "utf8", timeout: 20_000 }).slice(0, 1500);
    } catch (error) {
      return `failed: ${error.message}`.slice(0, 600);
    }
  };
  log(
    `reader copy says: ${run(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-MTA", "-File", script])}`,
  );
  const front = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Text;public static class F{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}'; $h=[F]::GetForegroundWindow(); $b=New-Object System.Text.StringBuilder 256; [void][F]::GetWindowText($h,$b,256); [uint32]$p=0; [void][F]::GetWindowThreadProcessId($h,[ref]$p); "front=$h title=$($b.ToString()) pid=$p"; Get-Process powershell -ErrorAction SilentlyContinue | ForEach-Object { "ps $($_.Id) $($_.MainWindowTitle)" }`;
  log(`foreground: ${run(["-NoLogo", "-NoProfile", "-Command", front])}`);
  // The reader exactly as BitBot starts it: fixed arguments, minimal environment.
  // The reader as BitBot starts it, then one change at a time, to see which
  // part of the launch makes it fail.
  const reader = path.join(dist, "uia-snapshot.ps1");
  const variants = [
    ["as BitBot runs it", powershellArgs(reader), powershellEnv()],
    ["with the inherited environment", powershellArgs(reader), process.env],
    [
      "with BitBot's environment and the inherited PATH",
      powershellArgs(reader),
      { ...powershellEnv(), Path: process.env.Path ?? process.env.PATH },
    ],
  ];
  for (const [label, args, env] of variants) {
    const started = Date.now();
    const r = spawnSync(powershell(), args, { encoding: "utf8", timeout: 6000, env, input: "" });
    log(
      `reader ${label}: ${Date.now() - started} ms status=${r.status} signal=${r.signal} error=${r.error?.code ?? ""} stdout=${(r.stdout ?? "").slice(0, 300)} stderr=${(r.stderr ?? "").slice(0, 600)}`,
    );
  }
  // Which inherited variables does PowerShell need? Start from BitBot's
  // environment plus every inherited variable it leaves out, then drop each
  // extra that is not needed to stay fast. What is left is the minimal set.
  const base = powershellEnv();
  const fast = (env) => {
    const started = Date.now();
    const r = spawnSync(powershell(), powershellArgs(reader), {
      encoding: "utf8",
      timeout: 4000,
      env,
      input: "",
    });
    return r.status === 0 && Date.now() - started < 3000;
  };
  const lower = new Set(Object.keys(base).map((k) => k.toLowerCase()));
  let extra = Object.keys(process.env).filter((k) => !lower.has(k.toLowerCase()));
  const withExtra = (names) => {
    const env = { ...base };
    for (const n of names) env[n] = process.env[n];
    return env;
  };
  if (!fast(withExtra(extra))) {
    log(`BitBot's environment plus every inherited variable is still slow`);
  } else {
    for (const name of [...extra]) {
      const without = extra.filter((n) => n !== name);
      if (fast(withExtra(without))) extra = without;
    }
    log(`variables PowerShell needs beyond BitBot's: ${extra.join(", ") || "none"}`);
  }
  const pinned = { ...process.env, PSModulePath: powershellEnv().PSModulePath };
  const started = Date.now();
  const p = spawnSync(powershell(), powershellArgs(reader), {
    encoding: "utf8",
    timeout: 20_000,
    env: pinned,
    input: "",
  });
  log(
    `reader with the inherited environment and BitBot's PSModulePath: ${Date.now() - started} ms status=${p.status}`,
  );
  log(
    `policy: ${run(["-NoLogo", "-NoProfile", "-Command", "Get-ExecutionPolicy -List | Out-String"])}`,
  );
  const walk = `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders; $n=[UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.GetName(); foreach($i in 1..2){ try { [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($n); "providers registered on try $i"; break } catch { "providers try $i failed: $($_.Exception.Message)" } }; Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class G{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();}'; $root=[System.Windows.Automation.AutomationElement]::FromHandle([G]::GetForegroundWindow()); $w=[System.Windows.Automation.TreeWalker]::ControlViewWalker; function D($e,$d){ if($d -gt 6){return}; $c=$w.GetFirstChild($e); while($null -ne $c){ try { $k=$c.Current; "$('  '*$d)$($k.ControlType.ProgrammaticName) name=[$($k.Name)] off=$($k.IsOffscreen) rid=$($c.GetRuntimeId() -join '.')" } catch { "$('  '*$d)ERR $($_.Exception.Message)" }; D $c ($d+1); $c=$w.GetNextSibling($c) } }; "root=$($root.Current.ControlType.ProgrammaticName) [$($root.Current.Name)]"; D $root 1`;
  log(`tree:\n${run(["-NoLogo", "-NoProfile", "-MTA", "-Command", walk])}`);
}

function openWindow(plain = false) {
  const script = fileURLToPath(new URL("./fixture.ps1", import.meta.url));
  const args = ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", script];
  const child = spawn(powershell(), plain ? [...args, "-Plain"] : args, { stdio: "ignore" });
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
async function readButton(actions, taskId, name, tries = 12) {
  for (let i = 1; i <= tries; i++) {
    const read = await actions.read(taskId, live());
    const line = read.ok && read.detail.split("\n").find((l) => l.endsWith(JSON.stringify(name)));
    if (line) return { snapshotId: read.snapshot_id, ref: line.split(" ")[0] };
    const seen = read.ok ? read.detail.replace(/\n/g, " | ").slice(0, 200) : read.detail;
    log(`${taskId} read ${i}: ${seen}`);
    await sleep(300);
  }
  diagnose();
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
