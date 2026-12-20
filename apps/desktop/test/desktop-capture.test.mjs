import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { test } from "node:test";

import capture from "../dist/main/capture/desktop-capture.js";

const { DesktopCapture, captureDesktop } = capture;

const primary = {
  display_id: "10",
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scale_factor: 1,
};
const secondary = {
  display_id: "20",
  bounds: { x: -2560, y: -360, width: 2560, height: 1440 },
  scale_factor: 1.5,
};
const displays = [primary, secondary];
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const RED = Buffer.from([0, 0, 255, 255]);
const GREEN = Buffer.from([0, 255, 0, 255]);

function source(display_id, color) {
  return {
    display_id,
    thumbnail: {
      isEmpty: () => false,
      resize: ({ width, height }) => ({
        toBitmap: () => Buffer.alloc(width * height * 4, color),
      }),
    },
  };
}

test("composes every monitor by display ID in physical desktop order and retains scaled metadata", async () => {
  let encoded;
  const snapshot = await captureDesktop({
    displays: () => displays,
    sources: async () => [source("20", GREEN), source("10", RED)],
    encode: (bitmap, width, height) => {
      encoded = { bitmap, width, height };
      return jpeg;
    },
  });
  assert.deepEqual(snapshot, { displays, jpeg });
  assert.deepEqual([encoded.width, encoded.height], [1280, 411]);
  const pixel = (x, y) =>
    encoded.bitmap.subarray((y * encoded.width + x) * 4, (y * encoded.width + x) * 4 + 4);
  assert.deepEqual(pixel(0, 0), GREEN);
  assert.deepEqual(pixel(731, 0), Buffer.from([0, 0, 0, 255]));
  assert.deepEqual(pixel(730, 103), GREEN);
  assert.deepEqual(pixel(731, 103), RED);
});

test("discards a snapshot if display geometry changes during capture", async () => {
  let current = displays;
  const snapshot = await captureDesktop({
    displays: () => current,
    sources: async () => {
      current = [primary];
      return [source("20", GREEN), source("10", RED)];
    },
    encode: () => assert.fail("an outdated desktop layout must not be encoded"),
  });
  assert.equal(snapshot, null);
});

test("rejects incomplete multi-monitor captures instead of guessing which screen a source belongs to", async () => {
  await assert.rejects(
    captureDesktop({
      displays: () => displays,
      sources: async () => [source("10", RED), source("", GREEN)],
      encode: () => assert.fail("an incomplete snapshot must not be encoded"),
    }),
  );
});

function stream(t, capture = async () => ({ displays, jpeg })) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const sent = [];
  const recorded = [];
  let accept = true;
  const active = new DesktopCapture({
    capture,
    captureRecorded: (metadata) => {
      recorded.push(metadata);
    },
    send: (metadata, image) => {
      sent.push({ metadata, image });
      return accept;
    },
    now: Date.now,
    failed: () => assert.fail("unexpected capture error"),
  });
  t.after(() => active.stop());
  return {
    active,
    sent,
    recorded,
    accept: (value) => {
      accept = value;
    },
    tick: async (ms) => {
      t.mock.timers.tick(ms);
      await flush();
    },
  };
}

test("skips identical snapshots and refreshes after a task at the next allowed frame time", async (t) => {
  let current = displays;
  const { active, sent, tick } = stream(t, async () => ({ displays: current, jpeg }));
  active.start();
  await flush();
  assert.equal(sent.length, 1);
  await tick(1000);
  assert.equal(sent.length, 1);
  active.refresh();
  await tick(1000);
  assert.equal(sent[1].metadata.captured_at_ms, 2000);
  assert.notEqual(sent[0].metadata.frame_id, sent[1].metadata.frame_id);
  assert.deepEqual(sent[1].metadata.displays, displays);
  assert.deepEqual(sent[1].image, jpeg);

  active.refresh();
  await tick(999);
  assert.equal(sent.length, 2);
  await tick(1);
  assert.equal(sent[2].metadata.captured_at_ms, 3000);

  current = [primary];
  await tick(1000);
  assert.deepEqual(sent[3].metadata.displays, [primary]);
});

test("retries the newest frame after backpressure and drops an in-flight capture after stop", async (t) => {
  let resolveCapture;
  let slow = false;
  const { active, sent, accept, tick } = stream(t, () =>
    slow
      ? new Promise((resolve) => {
          resolveCapture = resolve;
        })
      : Promise.resolve({ displays, jpeg }),
  );
  accept(false);
  active.start();
  await flush();
  accept(true);
  await tick(1000);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].metadata.frame_id, sent[1].metadata.frame_id);

  slow = true;
  await tick(1000);
  active.refresh();
  active.stop();
  resolveCapture({ displays, jpeg });
  await tick(3000);
  assert.equal(sent.length, 2);
});

test("a slow capture keeps the send rate capped and preserves a refresh requested while it runs", async (t) => {
  let finishFirst;
  let captures = 0;
  const { active, sent, tick } = stream(t, () => {
    captures++;
    return captures === 1
      ? new Promise((resolve) => {
          finishFirst = resolve;
        })
      : Promise.resolve({ displays, jpeg });
  });
  active.start();
  await tick(1500);
  assert.equal(captures, 1);
  active.refresh();
  finishFirst({ displays, jpeg });
  await flush();
  assert.equal(sent.length, 1);
  await tick(999);
  assert.equal(captures, 1);
  await tick(1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].metadata.captured_at_ms, 2500);
});

test("stop clears lastSent and refreshPending so resuming sends a fresh frame and discards in-flight capture", async (t) => {
  let resolveSlow;
  let slow = false;
  const { active, sent, recorded, accept, tick } = stream(t, () =>
    slow
      ? new Promise((resolve) => {
          resolveSlow = resolve;
        })
      : Promise.resolve({ displays, jpeg }),
  );
  active.start();
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].captured_at_ms, 0);

  // Identical frame is skipped and does not fire captureRecorded.
  await tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(recorded.length, 1);

  // Backpressure still fires captureRecorded before send().
  accept(false);
  active.refresh();
  await tick(1000);
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1].captured_at_ms, 2000);
  assert.equal(sent.length, 2);

  // Start an in-flight capture while refreshPending is true (preserved by failed forced send),
  // then stop() before it resolves.
  accept(true);
  slow = true;
  await tick(1000);
  active.refresh();
  active.stop();
  assert.equal(active.lastSent, undefined);
  assert.equal(active.refreshPending, false);
  resolveSlow({ displays: [primary], jpeg });
  await tick(3000);
  assert.equal(sent.length, 2);
  assert.equal(recorded.length, 2);

  // Resuming (a new DesktopCapture after pause) sends a fresh frame immediately even with the same pixels.
  const resumedSent = [];
  const resumedRecorded = [];
  const resumed = new DesktopCapture({
    capture: async () => ({ displays, jpeg }),
    captureRecorded: (metadata) => resumedRecorded.push(metadata),
    send: (metadata, image) => {
      resumedSent.push({ metadata, image });
      return true;
    },
    now: Date.now,
    failed: () => assert.fail("unexpected capture error"),
  });
  t.after(() => resumed.stop());
  resumed.start();
  await flush();
  assert.equal(resumedSent.length, 1);
  assert.equal(resumedRecorded.length, 1);
  assert.ok(resumedRecorded[0].captured_at_ms > recorded[1].captured_at_ms);
});
