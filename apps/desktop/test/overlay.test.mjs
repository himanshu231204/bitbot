// Pure virtual-screen geometry for the click-through overlay window.
import assert from "node:assert/strict";
import { test } from "node:test";
import { virtualScreenBounds } from "../dist/main/overlay.js";

test("virtualScreenBounds unions a negative-origin secondary display", () => {
  const bounds = virtualScreenBounds([
    { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { bounds: { x: -1280, y: -200, width: 1280, height: 1024 } },
  ]);
  assert.deepEqual(bounds, { x: -1280, y: -200, width: 3200, height: 1280 });
});

test("virtualScreenBounds passes a single display through and handles none", () => {
  const only = { x: 100, y: 50, width: 800, height: 600 };
  assert.deepEqual(virtualScreenBounds([{ bounds: only }]), only);
  assert.deepEqual(virtualScreenBounds([]), { x: 0, y: 0, width: 0, height: 0 });
});
