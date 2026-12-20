import assert from "node:assert/strict";
import { test } from "node:test";
import { mapTarget } from "../dist/main/overlay/pointer-geometry.js";

const rect = (x, y, width, height) => ({ x, y, width, height });
const left = {
  id: "left",
  physical: rect(-1920, 0, 1920, 1080),
  dip: rect(-1280, 0, 1280, 720),
  scaleFactor: 1.5,
};
const right = {
  id: "right",
  physical: rect(0, 0, 1920, 1080),
  dip: rect(0, 0, 1920, 1080),
  scaleFactor: 1,
};
test("negative_origin_mixed_dpi maps the target center and ring into local DIP", () => {
  assert.deepEqual(mapTarget(rect(-1800, 120, 60, 60), [left, right]), {
    displayId: "left",
    tip: { x: 100, y: 100 },
    ring: rect(80, 80, 40, 40),
  });
});
test("portrait_and_boundaries use the half-open center on the adjacent display", () => {
  const portrait = {
    id: "portrait",
    physical: rect(1920, -300, 1080, 1920),
    dip: rect(1920, -200, 720, 1280),
    scaleFactor: 1.5,
  };
  assert.deepEqual(mapTarget(rect(1910, 140, 20, 20), [right, portrait]), {
    displayId: "portrait",
    tip: { x: 0, y: 300 },
    ring: rect(0, 440 / 1.5, 10 / 1.5, 20 / 1.5),
  });
});
test("gap_and_overlap_rejected", () => {
  const gap = { ...right, physical: rect(100, 0, 1920, 1080) };
  const overlap = { ...right, physical: rect(-100, 0, 1920, 1080) };
  assert.equal(mapTarget(rect(20, 20, 40, 40), [left, gap]), null);
  assert.equal(mapTarget(rect(-80, 20, 40, 40), [left, overlap]), null);
});
test("invalid_target and invalid display metadata fail closed", () => {
  for (const target of [
    rect(NaN, 1, 2, 2),
    rect(1, Infinity, 2, 2),
    rect(1, 1, 0, 2),
    rect(1, 1, -2, 2),
    rect(Number.MAX_VALUE, 0, Number.MAX_VALUE, 10),
  ]) {
    assert.equal(mapTarget(target, [left, right]), null);
  }
  const target = rect(10, 10, 20, 20);
  assert.equal(mapTarget(target, [right, { ...right, physical: rect(1920, 0, 1920, 1080) }]), null);
  assert.equal(mapTarget(target, [{ ...right, dip: rect(0, 0, 0, 1080) }]), null);
  assert.equal(mapTarget(target, [{ ...right, scaleFactor: NaN }]), null);
  assert.equal(mapTarget(target, []), null);
});
test("span_two_displays clips the ring to the center's display", () => {
  assert.deepEqual(mapTarget(rect(-50, 40, 120, 80), [left, right]), {
    displayId: "right",
    tip: { x: 10, y: 80 },
    ring: rect(0, 40, 70, 80),
  });
});
test("actual DIP extent, not rounded scale factor, defines mapping", () => {
  const display = {
    id: "odd",
    physical: rect(100, 40, 1501, 901),
    dip: rect(75, 30, 1000, 600),
    scaleFactor: 1.5,
  };
  assert.deepEqual(mapTarget(rect(100, 40, 1501, 901), [display]), {
    displayId: "odd",
    tip: { x: 500, y: 300 },
    ring: rect(0, 0, 1000, 600),
  });
});
