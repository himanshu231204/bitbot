import assert from "node:assert/strict";
import { test } from "node:test";
import { ScreenTools } from "../dist/main/actions/screen-tools.js";
import { DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { openGate } from "./fixtures/gate.mjs";

function fakeTiming() {
  const records = [];
  return { records, record: (input) => records.push(input) };
}

// ---- openApp (#31 Stage 3) ----

function fakeLauncher(resolution, verified, calls = { resolve: 0, launch: 0 }) {
  return {
    calls,
    resolve: async (name) => {
      calls.resolve++;
      return resolution;
    },
    launch: async (app) => {
      calls.launch++;
      return { launched: true, verified };
    },
  };
}

test("openApp refuses when actions are not allowed", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\x\\notepad.exe" } },
    true,
  );
  const tools = new ScreenTools({ gate: openGate(), canActions: () => false, launcher });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, false);
  assert.match(result.detail, /not allowed|actions/);
  assert.equal(launcher.calls.resolve, 0);
  assert.equal(launcher.calls.launch, 0);
});

test("openApp refuses an unknown app name", async () => {
  const launcher = fakeLauncher({ kind: "none" }, false);
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  const result = await tools.openApp("NoSuchApp");
  assert.equal(result.ok, false);
  assert.match(result.detail, /NoSuchApp|don't have|allowlist/);
  assert.equal(launcher.calls.launch, 0);
});

test("openApp refuses an ambiguous app name", async () => {
  const launcher = fakeLauncher({ kind: "ambiguous" }, false);
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  const result = await tools.openApp("Foo");
  assert.equal(result.ok, false);
  assert.match(result.detail, /Foo|more than one|either/);
  assert.equal(launcher.calls.launch, 0);
});

test("openApp opens and verifies the app is in front, recording verified_action timing", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    true,
  );
  const timing = fakeTiming();
  const tools = new ScreenTools({
    gate: openGate(),
    canActions: () => true,
    launcher,
    timing,
    now: () => 4242,
  });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, true);
  assert.match(result.detail, /opened Notepad and verified it is in front/);
  assert.equal(launcher.calls.launch, 1);
  assert.deepEqual(timing.records, [{ domain: "desktop", tsMs: 4242, stage: "verified_action" }]);
});

test("openApp opens but could not verify is still ok, recording verified_action timing", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    false,
  );
  const timing = fakeTiming();
  const tools = new ScreenTools({
    gate: openGate(),
    canActions: () => true,
    launcher,
    timing,
    now: () => 4242,
  });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, true);
  assert.match(result.detail, /could not verify/);
  assert.equal(launcher.calls.launch, 1);
  assert.deepEqual(timing.records, [{ domain: "desktop", tsMs: 4242, stage: "verified_action" }]);
});

test("openApp refuses beyond the per-session launch cap", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    true,
  );
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  for (let i = 0; i < 10; i++) {
    const result = await tools.openApp("Notepad");
    assert.equal(result.ok, true);
  }
  assert.equal(launcher.calls.launch, 10);

  const refused = await tools.openApp("Notepad");
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /cap|limit|session/);
  assert.equal(launcher.calls.launch, 10);
});

// ---- editFile busy guard (#31 Stage 3) ----

function busyEditor(result) {
  const calls = [];
  let holdRelease;
  const hold = new Promise((r) => {
    holdRelease = r;
  });
  let startRelease;
  const started = new Promise((r) => {
    startRelease = r;
  });
  const editor = {
    calls,
    editFile: async (relPath, content) => {
      calls.push({ relPath, content });
      startRelease();
      await hold;
      return result;
    },
  };
  return { editor, release: holdRelease, started };
}

test("editFile refuses while another action is in flight, then the first completes", async () => {
  const { editor, release, started } = busyEditor({ ok: true, detail: "5 bytes, 1 lines" });
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, editor });
  const first = tools.editFile("notes.txt", "hello", () => true);
  await started; // first editFile is awaiting confirmation: busy = true
  const second = tools.editFile("notes.txt", "world", () => true);
  const r2 = await second;
  assert.equal(r2.ok, false);
  assert.match(r2.detail, /busy/i);
  assert.equal(editor.calls.length, 1, "the second call never reached the editor");
  release();
  const r1 = await first;
  assert.equal(r1.ok, true);
  assert.equal(editor.calls.length, 1);
});

test("openApp refuses busy while editFile is in flight", async () => {
  const { editor, release, started } = busyEditor({ ok: true, detail: "5 bytes, 1 lines" });
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    true,
  );
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher, editor });
  const first = tools.editFile("notes.txt", "hello", () => true);
  await started;
  const refused = await tools.openApp("Notepad");
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /busy/i);
  assert.equal(launcher.calls.launch, 0, "no launch while an edit is pending");
  release();
  await first;
});

test("editFile refuses busy while openApp is in flight", async () => {
  const { editor, release, started } = busyEditor({ ok: true, detail: "5 bytes, 1 lines" });
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    true,
  );
  let launchHoldRelease;
  const launchHold = new Promise((r) => {
    launchHoldRelease = r;
  });
  let resolveStartRelease;
  const resolveStarted = new Promise((r) => {
    resolveStartRelease = r;
  });
  const holdLauncher = {
    ...launcher,
    resolve: async (name) => {
      resolveStartRelease();
      return launcher.resolve(name);
    },
    launch: async (app) => {
      launcher.calls.launch++;
      await launchHold;
      return { launched: true, verified: true };
    },
  };
  const tools = new ScreenTools({
    gate: openGate(),
    canActions: () => true,
    launcher: holdLauncher,
    editor,
  });
  const first = tools.openApp("Notepad");
  await resolveStarted; // openApp has resolved and is launching: busy = true
  const refused = await tools.editFile("notes.txt", "hello", () => true);
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /busy/i);
  launchHoldRelease();
  const r1 = await first;
  assert.equal(r1.ok, true);
});

test("a launch the launcher refused is reported as not opened, and a new session resets the launcher", async () => {
  let resets = 0;
  const launcher = {
    resolve: async () => ({ kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } }),
    launch: async () => ({ launched: false, verified: false }),
    resetCount: () => resets++,
  };
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.detail, /opened/);
  assert.match(result.detail, /limit/);
  tools.resetLaunchCount();
  assert.equal(resets, 1);
});

test("Stop while open_app is resolving the name opens nothing", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let launches = 0;
  const launcher = {
    resolve: async () => {
      await gate;
      return { kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } };
    },
    launch: async () => {
      launches++;
      return { launched: true, verified: true };
    },
  };
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  const stop = new AbortController();
  const pending = tools.openApp("Notepad", () => !stop.signal.aborted, stop.signal);
  stop.abort();
  release();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(launches, 0, "nothing was launched after Stop");
});

test("open_app for a task that is no longer current opens nothing", async () => {
  let launches = 0;
  const launcher = {
    resolve: async () => ({ kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } }),
    launch: async () => {
      launches++;
      return { launched: true, verified: true };
    },
  };
  let consent = true;
  const tools = new ScreenTools({ gate: openGate(), canActions: () => consent, launcher });
  assert.equal((await tools.openApp("Notepad", () => false)).ok, false);
  const revoked = {
    resolve: async () => {
      consent = false;
      return { kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } };
    },
    launch: launcher.launch,
  };
  const tools2 = new ScreenTools({
    gate: openGate(),
    canActions: () => consent,
    launcher: revoked,
  });
  consent = true;
  assert.equal((await tools2.openApp("Notepad", () => true)).ok, false);
  assert.equal(launches, 0);
});

test("a launch from the last session that finishes late does not use the new session's budget", async () => {
  let releaseLate;
  let held = true;
  const launcher = {
    resolve: async () => ({ kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } }),
    launch: async () => {
      if (held) {
        held = false;
        await new Promise((r) => (releaseLate = r));
      }
      return { launched: true, verified: true };
    },
    resetCount: () => {},
  };
  const tools = new ScreenTools({ gate: openGate(), canActions: () => true, launcher });
  const late = tools.openApp("Notepad");
  await new Promise((r) => setTimeout(r, 10));
  tools.resetLaunchCount(); // the session ended and a new one began
  releaseLate();
  await late;
  for (let i = 0; i < 10; i++) {
    const r = await tools.openApp("Notepad");
    assert.equal(r.ok, true, `launch ${i + 1} of the new session: ${r.detail}`);
  }
  const over = await tools.openApp("Notepad");
  assert.equal(over.ok, false);
  assert.match(over.detail, /limit/);
});

// ---- The dispatch gate (#36) and the action log (#99) ----

function gatedTools(options = {}) {
  const logged = [];
  const world = { active: "t-1" };
  const gate = new DispatchGate({
    isActive: (taskId) => taskId === world.active,
    log: { record: (e) => logged.push(e) },
  });
  const stop = new AbortController();
  const h = { gate, stop, world };
  const written = [];
  const name = options.app ?? "Notepad";
  const launcher = fakeLauncher({ kind: "one", app: { name, targetPath: "C:\\x.exe" } }, true);
  const resolve = launcher.resolve;
  launcher.resolve = async (...args) => {
    options.onResolve?.(h);
    return resolve(...args);
  };
  const editor = {
    editFile: async (file, content, isCurrent) => {
      const answer = options.onConfirm ? options.onConfirm(h) : true;
      if (!isCurrent()) return { ok: false, detail: "not current" };
      if (!answer) return { ok: false, outcome: "declined", detail: "Edit cancelled" };
      written.push(file);
      return { ok: true, detail: "5 bytes, 1 lines" };
    },
  };
  const review = options.review && ((request) => options.review(request, h));
  const tools = new ScreenTools({ canActions: () => true, launcher, editor, gate, review });
  const current = () => !stop.signal.aborted;
  return {
    ...h,
    logged,
    written,
    launcher,
    open: () => tools.openApp(name, current, stop.signal, "t-1", "c-9"),
    edit: () => tools.editFile("notes/plan.txt", "private words", current, stop.signal, "t-1"),
  };
}

test("an app and an edit that run are logged with the name and length, not the content", async () => {
  const h = gatedTools();
  assert.equal((await h.open()).ok, true);
  assert.equal((await h.edit()).ok, true);
  assert.deepEqual(h.written, ["notes/plan.txt"]);
  assert.deepEqual(h.logged, [
    { taskId: "t-1", kind: "open_app", app: "Notepad", outcome: "verified" },
    {
      taskId: "t-1",
      kind: "edit_file",
      element: "plan.txt",
      textLength: 13,
      outcome: "verified",
    },
  ]);
});

test("an app that could not be seen in front is not logged as verified", async () => {
  const logged = [];
  const tools = new ScreenTools({
    gate: openGate(),
    canActions: () => true,
    launcher: fakeLauncher({ kind: "one", app: { name: "Paint", targetPath: "C:\\p.exe" } }, false),
    gate: openGate({ log: { record: (e) => logged.push(e) } }),
  });
  assert.equal((await tools.openApp("Paint")).ok, true);
  assert.equal(logged[0].outcome, "not_verified");
});

test("a shell is not opened, because nothing can review it", async () => {
  const h = gatedTools({ app: "Windows PowerShell" });
  const result = await h.open();
  assert.deepEqual([result.ok, result.outcome], [false, "blocked"]);
  assert.equal(h.launcher.calls.launch, 0);
  assert.equal(h.logged[0].reason, "review_unavailable");
});

test("a shell opens only after the user approves exactly that program", async () => {
  const asked = [];
  const yes = gatedTools({
    app: "Windows PowerShell",
    review: (request) => (asked.push(request), "approved"),
  });
  assert.equal((await yes.open()).ok, true);
  assert.equal(yes.launcher.calls.launch, 1);
  assert.deepEqual(asked, [
    {
      taskId: "t-1",
      callId: "c-9",
      kind: "open_app",
      destination: "Windows PowerShell",
      summary: "Open Windows PowerShell",
      content: [
        { label: "App", value: "Windows PowerShell" },
        { label: "Program", value: "C:\\x.exe" },
      ],
      risk: "run_command",
    },
  ]);
  for (const [answer, outcome, reason] of [
    ["declined", "declined", "declined"],
    ["expired", "declined", "review_expired"],
    ["invalidated", "blocked", "review_closed"],
  ]) {
    const no = gatedTools({ app: "Windows PowerShell", review: () => answer });
    assert.equal((await no.open()).outcome, outcome);
    assert.equal(no.launcher.calls.launch, 0);
    assert.equal(no.logged[0].reason, reason);
  }
  const plain = gatedTools({ review: () => assert.fail("a plain app is not asked about") });
  assert.equal((await plain.open()).ok, true);
});

for (const [what, interrupt, outcome] of [
  ["Stop", ({ stop }) => stop.abort(), "cancelled"],
  ["a takeover", ({ gate }) => gate.pause(), "paused"],
])
  test(`${what} while the shell's review is open: an approval that raced it opens nothing`, async () => {
    const h = gatedTools({
      app: "Windows PowerShell",
      review: (_request, inner) => (interrupt(inner), "approved"),
    });
    assert.equal((await h.open()).outcome, outcome);
    assert.equal(h.launcher.calls.launch, 0);
  });

test("declining the edit is told to the model as declined", async () => {
  const h = gatedTools({ onConfirm: () => false });
  assert.equal((await h.edit()).outcome, "declined");
  assert.deepEqual(h.written, []);
  assert.equal(h.logged[0].reason, "declined");
});

for (const [what, interrupt, outcome] of [
  ["Stop", ({ stop }) => stop.abort(), "cancelled"],
  ["a takeover", ({ gate }) => gate.pause(), "paused"],
  ["a newer task", ({ world }) => (world.active = "t-2"), "cancelled"],
])
  test(`${what} before the launch or during the edit's dialog: nothing opens, nothing is written`, async () => {
    const h = gatedTools({ onResolve: interrupt });
    assert.equal((await h.open()).outcome, outcome);
    assert.equal(h.launcher.calls.launch, 0);
    const e = gatedTools({ onConfirm: (x) => (interrupt(x), true) });
    assert.equal((await e.edit()).outcome, outcome);
    assert.deepEqual(e.written, []);
    assert.deepEqual([h.logged[0].outcome, e.logged[0].outcome], [outcome, outcome]);
  });
