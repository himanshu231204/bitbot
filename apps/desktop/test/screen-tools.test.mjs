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
