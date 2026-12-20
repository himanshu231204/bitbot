// DesktopOverlay and DesktopDrawing with fake windows: safety order, clearing and frame checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { DesktopOverlay, DEFAULT_TTL_MS } = require(
  join(app, "dist/main/overlay/desktop-overlay.js"),
);
const { DesktopDrawing } = require(join(app, "dist/main/overlay/desktop-drawing.js"));
const { MAX_PAINT_SHAPES } = require(join(app, "dist/main/overlay/drawing.js"));

const rect = (x, y, width, height) => ({ x, y, width, height });
const od = (id, physical, scale = 1) => ({ id, dip: physical, physical, scale });
const LEFT = od("1", rect(-1920, 0, 1920, 1080));
const MAIN = od("2", rect(0, 0, 1920, 1080));
const box = (x, y) => ({ kind: "box", color: "mint", x, y, w: 100, h: 100 });

function rig({ displays = [LEFT, MAIN], protectFails = false } = {}) {
  const log = [];
  const windows = [];
  const timers = [];
  let list = displays;
  const overlay = new DesktopOverlay({
    displays: () => list,
    createWindow: (display) => {
      const w = { id: display.id, painted: [] };
      windows.push(w);
      const note = (what) => log.push(`${display.id}:${what}`);
      return {
        protect() {
          note("protect");
          if (protectFails) throw new Error("not protected");
        },
        clickThrough: () => note("clickThrough"),
        place: () => note("place"),
        paint: (payload) => {
          note("paint");
          w.painted.push(payload);
        },
        show: () => note("show"),
        hide: () => note("hide"),
        close: () => note("close"),
      };
    },
    setTimeout: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => {
      t.live = false;
    },
    visible: (on) => log.push(`visible:${on}`),
  });
  return { overlay, log, windows, timers, setDisplays: (d) => (list = d) };
}

test("a window is capture-protected and click-through before it is placed, painted or shown", () => {
  const { overlay, log } = rig();
  const result = overlay.show([box(100, 100)], "replace");
  assert.equal(result.ok, true);
  assert.deepEqual(log, [
    "2:protect",
    "2:clickThrough",
    "2:place",
    "2:paint",
    "2:show",
    "visible:true",
  ]);
});

test("only monitors with shapes get a window, and each gets only its own shapes", () => {
  const { overlay, windows } = rig();
  overlay.show([box(-1000, 100), box(500, 500)], "replace");
  assert.equal(windows.length, 2);
  for (const w of windows) assert.equal(w.painted[0].shapes.length, 1);
  assert.deepEqual(windows.find((w) => w.id === "1").painted[0].origin, LEFT.physical);
});

test("if capture protection fails nothing is shown and the call fails", () => {
  const { overlay, log } = rig({ protectFails: true });
  const result = overlay.show([box(100, 100)], "replace");
  assert.equal(result.ok, false);
  assert.ok(!log.includes("2:show"));
  assert.ok(!log.includes("2:paint"));
  assert.equal(overlay.active, false);
});

test("shapes that fall in no monitor are refused", () => {
  const { overlay, windows } = rig({ displays: [MAIN] });
  const result = overlay.show([box(5000, 5000)], "replace");
  assert.equal(result.ok, false);
  assert.equal(windows.length, 0);
});

test("add keeps earlier shapes, replace drops them, and the total is capped", () => {
  const { overlay, windows } = rig({ displays: [MAIN] });
  overlay.show([box(10, 10)], "replace");
  overlay.show([box(200, 10)], "add");
  assert.equal(windows[0].painted.at(-1).shapes.length, 2);
  overlay.show([box(400, 10)], "replace");
  assert.equal(windows[0].painted.at(-1).shapes.length, 1);
  overlay.show(
    Array.from({ length: MAX_PAINT_SHAPES }, (_, i) => box(i, 10)),
    "add",
  );
  assert.equal(windows[0].painted.at(-1).shapes.length, MAX_PAINT_SHAPES);
});

test("clear closes every window and is safe to repeat", () => {
  const { overlay, log } = rig();
  overlay.show([box(-1000, 100), box(500, 500)], "replace");
  overlay.clear();
  assert.equal(log.filter((l) => l.endsWith(":close")).length, 2);
  assert.equal(log.at(-1), "visible:false");
  overlay.clear();
  assert.equal(overlay.active, false);
});

test("drawings expire after the time limit, which each new paint restarts", () => {
  const { overlay, timers } = rig({ displays: [MAIN] });
  overlay.show([box(10, 10)], "replace");
  overlay.show([box(20, 10)], "add");
  assert.equal(timers[0].live, false);
  assert.equal(timers[1].ms, DEFAULT_TTL_MS);
  timers[1].fn();
  assert.equal(overlay.active, false);
});

test("a monitor change clears everything", () => {
  const { overlay, log, setDisplays } = rig();
  overlay.show([box(500, 500)], "replace");
  setDisplays([MAIN]);
  overlay.displaysChanged();
  assert.ok(log.includes("2:close"));
  assert.equal(overlay.active, false);
});

test("a window is rebuilt when its monitor's geometry differs from when it was created", () => {
  const { overlay, windows, setDisplays } = rig({ displays: [MAIN] });
  overlay.show([box(10, 10)], "replace");
  setDisplays([od("2", rect(0, 0, 2880, 1620), 1.5)]);
  overlay.show([box(10, 10)], "add");
  assert.equal(windows.length, 2);
});

// --- DesktopDrawing ---------------------------------------------------------

function drawingRig({ enabled = true, now = { t: 1000 } } = {}) {
  const r = rig({ displays: [MAIN] });
  const frames = [{ display_id: "2", bounds: MAIN.physical, scale_factor: 1 }];
  const drawing = new DesktopDrawing({
    overlay: r.overlay,
    frameDisplays: () => frames,
    overlayDisplays: () => [MAIN],
    now: () => now.t,
    enabled,
  });
  return { ...r, drawing, frames, now };
}

const request = (extra = {}) => ({
  basedOnFrameId: "f-1",
  mode: "replace",
  shapes: [{ kind: "ellipse", at: [100, 100], size: [100, 100], label: "Here" }],
  ...extra,
});

test("draw maps the model's 0-1000 shapes onto the frame's monitors and paints them", () => {
  const { drawing, frames, windows } = drawingRig();
  drawing.recordFrame("f-1", frames);
  const result = drawing.draw(request());
  assert.equal(result.ok, true);
  const [shape] = windows[0].painted[0].shapes;
  assert.equal(shape.x, 192);
  assert.equal(shape.w, 192);
});

test("draw is refused for an unknown frame, an old frame, changed monitors, or when turned off", () => {
  const a = drawingRig();
  assert.match(a.drawing.draw(request()).detail, /not known/);
  a.drawing.recordFrame("f-1", a.frames);
  a.now.t += 60_000;
  assert.match(a.drawing.draw(request()).detail, /too old/);
  const b = drawingRig();
  b.drawing.recordFrame("f-1", b.frames);
  b.frames[0] = { ...b.frames[0], scale_factor: 2 };
  assert.match(b.drawing.draw(request()).detail, /monitors changed/);
  const c = drawingRig({ enabled: false });
  c.drawing.recordFrame("f-1", c.frames);
  assert.match(c.drawing.draw(request()).detail, /turned off/);
  for (const r of [a, b, c]) assert.equal(r.windows.length, 0);
});

test("a diagram is drawn on the preferred monitor, and not at all when drawing is off", () => {
  const a = drawingRig();
  const diagram = { nodes: [{ id: "a", label: "A" }], edges: [] };
  assert.equal(a.drawing.showDiagram(diagram, "2"), true);
  assert.equal(a.windows.length, 1);
  assert.equal(drawingRig({ enabled: false }).drawing.showDiagram(diagram, "2"), false);
});

test("a monitor change forgets old frames as well as clearing the overlay", () => {
  const { drawing, frames, overlay } = drawingRig();
  drawing.recordFrame("f-1", frames);
  drawing.draw(request());
  drawing.displaysChanged();
  assert.equal(overlay.active, false);
  assert.match(drawing.draw(request()).detail, /not known/);
});
