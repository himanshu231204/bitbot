import assert from "node:assert/strict";
import { test } from "node:test";
import { ScreenTools } from "../dist/main/screen-tools.js";

const element = (i) => ({
  ref: `e${i + 1}`,
  name: `Control ${i + 1}`,
  type: "Button",
  bounds: { x: i * 10, y: 0, width: 50, height: 20 },
});
const snapshot = (elements = [element(0), element(1)]) => ({
  id: "snap-1",
  dpi: 144,
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  elements,
});

function fakeReader(result, resolved = null) {
  const calls = { capture: 0, invalidate: 0, signal: undefined, resolve: [] };
  return {
    calls,
    async capture(signal) {
      calls.capture++;
      calls.signal = signal;
      if (result instanceof Error) throw result;
      return result;
    },
    async resolve(snapshotId, ref, signal) {
      calls.resolve.push({ snapshotId, ref, signal });
      return resolved;
    },
    invalidate() {
      calls.invalidate++;
    },
  };
}

function fakeOverlay() {
  const calls = { show: [], clear: 0, destroy: 0 };
  return {
    calls,
    show(bounds, label) {
      calls.show.push({ bounds, label });
    },
    clear() {
      calls.clear++;
    },
    destroy() {
      calls.destroy++;
    },
  };
}

function fakeTiming() {
  const records = [];
  return { records, record: (input) => records.push(input) };
}

test("canRead false refuses without touching the reader", async () => {
  const reader = fakeReader(snapshot());
  const tools = new ScreenTools({ reader, canRead: () => false });
  const result = await tools.readScreen();
  assert.equal(result.ok, false);
  assert.match(result.detail, /not available yet/);
  assert.equal(result.snapshotId, undefined);
  assert.equal(reader.calls.capture, 0);
});

test("canRead true returns the snapshot as JSON detail with snapshotId, forwarding the signal", async () => {
  const reader = fakeReader(snapshot());
  const tools = new ScreenTools({ reader, canRead: () => true });
  const controller = new AbortController();
  const result = await tools.readScreen(controller.signal);
  assert.equal(result.ok, true);
  assert.equal(result.snapshotId, "snap-1");
  assert.equal(reader.calls.signal, controller.signal);
  assert.deepEqual(JSON.parse(result.detail), {
    elements: [element(0), element(1)],
    truncated: false,
  });
});

test("a full 80-element snapshot is marked truncated", async () => {
  const reader = fakeReader(snapshot(Array.from({ length: 80 }, (_, i) => element(i))));
  const tools = new ScreenTools({ reader, canRead: () => true });
  const result = await tools.readScreen();
  assert.equal(result.ok, true);
  const parsed = JSON.parse(result.detail);
  assert.equal(parsed.elements.length, 80);
  assert.equal(parsed.truncated, true);
});

test("a capture that yields nothing, or throws, fails closed with no snapshotId", async () => {
  for (const result of [null, new Error("host gone")]) {
    const reader = fakeReader(result);
    const tools = new ScreenTools({ reader, canRead: () => true });
    const refusal = await tools.readScreen();
    assert.equal(refusal.ok, false);
    assert.equal(refusal.snapshotId, undefined);
    assert.equal(typeof refusal.detail, "string");
    assert.ok(refusal.detail.length > 0);
  }
});

test("consent flipping mid-capture refuses and invalidates the just-taken snapshot", async () => {
  let allowed = true;
  const reader = fakeReader(snapshot());
  const capture = reader.capture.bind(reader);
  reader.capture = async (signal) => {
    allowed = false;
    return capture(signal);
  };
  const tools = new ScreenTools({ reader, canRead: () => allowed });
  const result = await tools.readScreen();
  assert.equal(result.ok, false);
  assert.equal(result.snapshotId, undefined);
  assert.equal(reader.calls.invalidate, 1);
});

test("showAnnotation resolves fresh and shows the ring once with bounds and trimmed label", async () => {
  const target = element(1);
  const reader = fakeReader(snapshot(), target);
  const overlay = fakeOverlay();
  const timing = fakeTiming();
  const tools = new ScreenTools({
    reader,
    overlay,
    timing,
    now: () => 4242,
    canRead: () => true,
  });
  const controller = new AbortController();
  const result = await tools.showAnnotation("snap-1", "e2", "  Play  ", controller.signal);
  assert.equal(result.ok, true);
  assert.equal(result.snapshotId, undefined);
  assert.ok(result.detail.length > 0);
  assert.deepEqual(reader.calls.resolve, [
    { snapshotId: "snap-1", ref: "e2", signal: controller.signal },
  ]);
  assert.deepEqual(overlay.calls.show, [{ bounds: target.bounds, label: "Play" }]);
  assert.deepEqual(timing.records, [{ domain: "desktop", tsMs: 4242, stage: "overlay_display" }]);
});

test("showAnnotation on a stale snapshot (resolve null) refuses, shows nothing, invalidates", async () => {
  const reader = fakeReader(snapshot(), null);
  const overlay = fakeOverlay();
  const timing = fakeTiming();
  const tools = new ScreenTools({ reader, overlay, timing, canRead: () => true });
  const result = await tools.showAnnotation("snap-1", "e2", "Play");
  assert.equal(result.ok, false);
  assert.equal(result.snapshotId, undefined);
  assert.equal(overlay.calls.show.length, 0);
  assert.equal(reader.calls.resolve.length, 1);
  assert.ok(reader.calls.invalidate >= 1);
  assert.equal(timing.records.length, 0);
});

test("showAnnotation re-checks the gate after resolving: consent flipping mid-resolve refuses", async () => {
  let allowed = true;
  const reader = fakeReader(snapshot(), element(0));
  const resolve = reader.resolve.bind(reader);
  reader.resolve = async (...args) => {
    allowed = false;
    return resolve(...args);
  };
  const overlay = fakeOverlay();
  const tools = new ScreenTools({ reader, overlay, canRead: () => allowed });
  const result = await tools.showAnnotation("snap-1", "e1", "Play");
  assert.equal(result.ok, false);
  assert.equal(overlay.calls.show.length, 0);
  assert.ok(reader.calls.invalidate >= 1);
});

test("showAnnotation refuses without touching reader or overlay when it may not read", async () => {
  const reader = fakeReader(snapshot(), element(0));
  const overlay = fakeOverlay();
  const tools = new ScreenTools({ reader, overlay, canRead: () => false });
  const result = await tools.showAnnotation("snap-1", "e1", "Play");
  assert.equal(result.ok, false);
  assert.equal(reader.calls.resolve.length, 0);
  assert.equal(overlay.calls.show.length, 0);
});

test("showAnnotation validates ref shape and label length before resolving", async () => {
  const bad = [
    ["", "e1", "Play"],
    ["snap-1", "x1", "Play"],
    ["snap-1", "e", "Play"],
    ["snap-1", "e1 ", "Play"],
    ["snap-1", "e1", ""],
    ["snap-1", "e1", "   "],
    ["snap-1", "e1", "x".repeat(81)],
  ];
  for (const [snapshotId, ref, label] of bad) {
    const reader = fakeReader(snapshot(), element(0));
    const overlay = fakeOverlay();
    const tools = new ScreenTools({ reader, overlay, canRead: () => true });
    const result = await tools.showAnnotation(snapshotId, ref, label);
    assert.equal(result.ok, false, JSON.stringify([snapshotId, ref, label]));
    assert.equal(reader.calls.resolve.length, 0);
    assert.equal(overlay.calls.show.length, 0);
  }
});

test("clearAnnotations clears the overlay and is ok even when nothing was shown", async () => {
  const reader = fakeReader(snapshot(), element(0));
  const overlay = fakeOverlay();
  const tools = new ScreenTools({ reader, overlay, canRead: () => true });
  const shown = await tools.showAnnotation("snap-1", "e1", "Play");
  assert.equal(shown.ok, true);
  assert.equal(overlay.calls.show.length, 1);
  const cleared = tools.clearAnnotations();
  assert.equal(cleared.ok, true);
  assert.equal(overlay.calls.clear, 1);

  // Nothing shown on this instance: still ok, still clears.
  const freshOverlay = fakeOverlay();
  const fresh = new ScreenTools({
    reader: fakeReader(snapshot()),
    overlay: freshOverlay,
    canRead: () => false,
  });
  assert.equal(fresh.clearAnnotations().ok, true);
  assert.equal(freshOverlay.calls.clear, 1);
});

test("a throwing overlay refuses with a fixed detail and records no timing", async () => {
  const reader = fakeReader(snapshot(), element(0));
  const overlay = fakeOverlay();
  overlay.show = () => {
    throw new Error("window gone");
  };
  const timing = fakeTiming();
  const tools = new ScreenTools({ reader, overlay, timing, canRead: () => true });
  const result = await tools.showAnnotation("snap-1", "e1", "Play");
  assert.equal(result.ok, false);
  assert.match(result.detail, /could not point/);
  assert.equal(timing.records.length, 0);
});

test("invalidate also clears the overlay", () => {
  const reader = fakeReader(snapshot());
  const overlay = fakeOverlay();
  const tools = new ScreenTools({ reader, overlay, canRead: () => true });
  tools.invalidate();
  assert.equal(reader.calls.invalidate, 1);
  assert.equal(overlay.calls.clear, 1);
});

test("invalidate delegates to the reader", () => {
  const reader = fakeReader(snapshot());
  const tools = new ScreenTools({ reader, canRead: () => true });
  tools.invalidate();
  tools.invalidate();
  assert.equal(reader.calls.invalidate, 2);
});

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
      return { verified };
    },
  };
}

test("openApp refuses when actions are not allowed", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\x\\notepad.exe" } },
    true,
  );
  const tools = new ScreenTools({
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
    reader: fakeReader(snapshot()),
    canRead: () => true,
    canActions: () => true,
    launcher,
    timing,
    now: () => 4242,
  });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, true);
  assert.match(result.detail, /opened Notepad and verified it is in front/);
  assert.equal(launcher.calls.launch, 1);
  assert.deepEqual(timing.records, [
    { domain: "desktop", tsMs: 4242, stage: "verified_action" },
  ]);
});

test("openApp opens but could not verify is still ok, recording verified_action timing", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    false,
  );
  const timing = fakeTiming();
  const tools = new ScreenTools({
    reader: fakeReader(snapshot()),
    canRead: () => true,
    canActions: () => true,
    launcher,
    timing,
    now: () => 4242,
  });
  const result = await tools.openApp("Notepad");
  assert.equal(result.ok, true);
  assert.match(result.detail, /could not verify/);
  assert.equal(launcher.calls.launch, 1);
  assert.deepEqual(timing.records, [
    { domain: "desktop", tsMs: 4242, stage: "verified_action" },
  ]);
});

test("openApp refuses beyond the per-session launch cap", async () => {
  const launcher = fakeLauncher(
    { kind: "one", app: { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" } },
    true,
  );
  const tools = new ScreenTools({
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
      return { verified: true };
    },
  };
  const tools = new ScreenTools({
    reader: fakeReader(snapshot()),
    canRead: () => true,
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
