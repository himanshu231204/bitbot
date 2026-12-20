import assert from "node:assert/strict";
import { test } from "node:test";
import { ScreenTools } from "../dist/main/actions/screen-tools.js";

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
  const tools = new ScreenTools({
    canActions: () => false,
    launcher,
  });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, false);
  assert.match(result.detail, /not allowed|actions/);
  assert.equal(launcher.calls.resolve, 0);
  assert.equal(launcher.calls.launch, 0);
});

test("openApp refuses an unknown app name", async () => {
  const launcher = fakeLauncher({ kind: "none" }, false);
  const tools = new ScreenTools({
    canActions: () => true,
    launcher,
  });
  const result = await tools.openApp("NoSuchApp");
  assert.equal(result.ok, false);
  assert.match(result.detail, /NoSuchApp|don't have|allowlist/);
  assert.equal(launcher.calls.launch, 0);
});

test("openApp refuses an ambiguous app name", async () => {
  const launcher = fakeLauncher({ kind: "ambiguous" }, false);
  const tools = new ScreenTools({
    canActions: () => true,
    launcher,
  });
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
  const tools = new ScreenTools({
    canActions: () => true,
    launcher,
  });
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
  const tools = new ScreenTools({
    canActions: () => true,
    editor,
  });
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
  const tools = new ScreenTools({
    canActions: () => true,
    launcher,
    editor,
  });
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
  const tools = new ScreenTools({ canActions: () => true, launcher });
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
  const tools = new ScreenTools({ canActions: () => true, launcher });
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
  const tools = new ScreenTools({ canActions: () => consent, launcher });
  assert.equal((await tools.openApp("Notepad", () => false)).ok, false);
  const revoked = {
    resolve: async () => {
      consent = false;
      return { kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } };
    },
    launch: launcher.launch,
  };
  const tools2 = new ScreenTools({ canActions: () => consent, launcher: revoked });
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
  const tools = new ScreenTools({ canActions: () => true, launcher });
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
