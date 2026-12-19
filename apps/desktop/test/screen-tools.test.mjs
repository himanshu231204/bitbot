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

function fakeReader(result) {
  const calls = { capture: 0, invalidate: 0, signal: undefined };
  return {
    calls,
    async capture(signal) {
      calls.capture++;
      calls.signal = signal;
      if (result instanceof Error) throw result;
      return result;
    },
    invalidate() {
      calls.invalidate++;
    },
  };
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

test("invalidate delegates to the reader", () => {
  const reader = fakeReader(snapshot());
  const tools = new ScreenTools({ reader, canRead: () => true });
  tools.invalidate();
  tools.invalidate();
  assert.equal(reader.calls.invalidate, 2);
});
