// Pure drawing maths: frame checks, mapping to physical pixels and diagram layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const drawing = require(join(app, "dist/main/overlay/drawing.js"));
const geometry = require(join(app, "overlay/geometry.js"));

const rect = (x, y, width, height) => ({ x, y, width, height });
const display = (id, bounds, scale = 1) => ({ display_id: id, bounds, scale_factor: scale });
// A 1920x1080 monitor to the left of the primary, so the origin is negative.
const LEFT = display("1", rect(-1920, 0, 1920, 1080), 1);
const MAIN = display("2", rect(0, 0, 2880, 1620), 1.5);

test("shapes map across the whole virtual desktop, including a negative origin", () => {
  const [box] = drawing.mapShapes([{ kind: "box", at: [0, 0], size: [500, 500] }], [LEFT, MAIN]);
  // The desktop spans x -1920..2880 (4800 wide) and y 0..1620.
  assert.equal(box.x, -1920);
  assert.equal(box.y, 0);
  assert.equal(box.w, 2400);
  assert.equal(box.h, 810);
  assert.equal(box.color, "mint");
});

test("an arrow, a stroke and text keep their points", () => {
  const shapes = drawing.mapShapes(
    [
      { kind: "arrow", from: [0, 0], to: [1000, 1000], color: "red", label: "Here" },
      {
        kind: "stroke",
        points: [
          [500, 500],
          [1000, 0],
        ],
      },
      { kind: "text", at: [1000, 1000], text: "End" },
    ],
    [MAIN],
  );
  assert.deepEqual(shapes[0], {
    kind: "arrow",
    color: "red",
    x1: 0,
    y1: 0,
    x2: 2880,
    y2: 1620,
    label: "Here",
  });
  assert.deepEqual(shapes[1].points, [
    [1440, 810],
    [2880, 0],
  ]);
  assert.deepEqual(shapes[2], { kind: "text", color: "mint", x: 2880, y: 1620, text: "End" });
});

test("a shape that lies only in a gap between monitors is not visible", () => {
  // A 1080p monitor at the top left and a 1080p monitor at the bottom right leave gaps.
  const a = rect(0, 0, 1000, 1000);
  const b = rect(2000, 2000, 1000, 1000);
  const gap = { kind: "box", color: "mint", x: 1200, y: 1200, w: 300, h: 300 };
  assert.equal(drawing.visibleOn(gap, [a, b]), false);
  assert.equal(drawing.visibleOn({ ...gap, x: 900, y: 900 }, [a, b]), true);
  // A vertical line exactly on a monitor's edge still counts.
  assert.equal(
    drawing.visibleOn({ kind: "arrow", color: "mint", x1: 0, y1: 0, x2: 0, y2: 500 }, [a]),
    true,
  );
});

test("the frame ledger accepts a recent frame on unchanged monitors", () => {
  const ledger = new drawing.FrameLedger();
  ledger.record("f-1", [LEFT, MAIN], 1000);
  const found = ledger.lookup("f-1", [MAIN, LEFT], 2000); // order does not matter
  assert.equal(found.ok, true);
});

test("the frame ledger refuses unknown, old and out-of-date frames", () => {
  const ledger = new drawing.FrameLedger();
  ledger.record("f-1", [LEFT, MAIN], 1000);
  assert.match(ledger.lookup("nope", [LEFT, MAIN], 1100).detail, /not known/);
  assert.match(
    ledger.lookup("f-1", [LEFT, MAIN], 1000 + drawing.MAX_FRAME_AGE_MS + 1).detail,
    /too old/,
  );
  const moved = { ...MAIN, bounds: rect(10, 0, 2880, 1620) };
  assert.match(ledger.lookup("f-1", [LEFT, moved], 1100).detail, /monitors changed/);
  const scaled = { ...MAIN, scale_factor: 2 };
  assert.match(ledger.lookup("f-1", [LEFT, scaled], 1100).detail, /monitors changed/);
});

test("the frame ledger keeps only the most recent frames", () => {
  const ledger = new drawing.FrameLedger();
  for (let i = 0; i < 12; i++) ledger.record(`f-${i}`, [MAIN], 1000 + i);
  assert.equal(ledger.lookup("f-0", [MAIN], 1100).ok, false);
  assert.equal(ledger.lookup("f-11", [MAIN], 1100).ok, true);
});

const overlayDisplay = (physical, scale) => ({ id: "2", dip: physical, physical, scale });

test("a diagram is centred on the monitor and sized by its scale factor", () => {
  const on = overlayDisplay(rect(0, 0, 2880, 1620), 1.5);
  const shapes = drawing.diagramToShapes(
    {
      nodes: [
        { id: "a", label: "Mic" },
        { id: "b", label: "Model" },
      ],
      edges: [{ from: "a", to: "b", label: "audio" }],
    },
    on,
  );
  const [a, b, arrow] = shapes;
  assert.equal(a.w, 300); // 200 DIP at 150%
  assert.equal(a.h, 84);
  assert.equal(a.inside, true);
  // Two boxes and a gap, centred horizontally.
  const total = b.x + b.w - a.x;
  assert.equal(a.x, (2880 - total) / 2);
  // The arrow runs from a's right edge to b's left edge, leaving a small gap.
  assert.ok(arrow.x1 > a.x + a.w && arrow.x1 < b.x);
  assert.ok(arrow.x2 < b.x && arrow.x2 > arrow.x1);
  assert.equal(arrow.label, "audio");
  assert.equal(arrow.y1, a.y + a.h / 2);
});

test("a long diagram wraps to rows, never past 16 nodes, and stays on the monitor", () => {
  const on = overlayDisplay(rect(-1280, 0, 1280, 720), 1);
  const nodes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, label: `Step ${i}` }));
  const edges = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
  const shapes = drawing.diagramToShapes({ nodes, edges }, on);
  const boxes = shapes.filter((s) => s.kind === "box");
  assert.equal(boxes.length, 16);
  assert.ok(new Set(boxes.map((b) => b.y)).size > 1);
  // The arrow to the dropped 17th node is skipped, not drawn to nowhere.
  assert.equal(shapes.filter((s) => s.kind === "arrow").length, 15);
  for (const b of boxes) assert.ok(b.x >= -1280 && b.x + b.w <= 0, "box inside the monitor");
});

test("overlay geometry lands a point on a left monitor at 150% where the spec says", () => {
  // Physical bounds (-1920,0,1920x1080) shown in a window 1280x720 DIP (150%):
  // physical (-1770, 150) is local (100, 100), from the pointer-engine spec.
  const scale = geometry.makeScale(rect(-1920, 0, 1920, 1080), 1280, 720);
  const [x, y] = geometry.localPoint(scale, -1770, 150);
  assert.ok(Math.abs(x - 100) < 1e-9);
  assert.ok(Math.abs(y - 100) < 1e-9);
});

test("the arrow head sits at the tip, pointing along the line", () => {
  const [tip, left, right] = geometry.arrowHead(0, 0, 100, 0, 10);
  assert.deepEqual(tip, [100, 0]);
  assert.ok(left[0] < 100 && right[0] < 100);
  assert.ok(Math.abs(left[1] + right[1]) < 1e-9);
});
