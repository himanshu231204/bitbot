import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DesktopControl,
  validDesktopAction,
  positionRobot,
} from "../dist/main/actions/desktop-control.js";
const display = {
  display_id: "1",
  bounds: { x: 0, y: 0, width: 1000, height: 800 },
  scale_factor: 1,
};
const front = {
  windowId: "21",
  processId: 11,
  processName: "Editor",
  bounds: display.bounds,
  textAllowed: true,
};
const controller = () => new AbortController().signal;
function setup(options = {}) {
  let observed = front;
  let calls = [];
  const control = new DesktopControl({
    allowed: () => true,
    displays: () => [display],
    context: async () => observed,
    check: async () => "stable",
    confirm: async () => true,
    dispatch: async (...a) => {
      calls.push(a);
      return true;
    },
    ...options,
  });
  control.recordFrame("f1", [display]);
  return {
    control,
    calls,
    change: (v) => {
      observed = v;
    },
  };
}
test("validates bounded operations and refuses arbitrary/system actions", () => {
  assert.equal(validDesktopAction({ kind: "click", x: 500, y: 200 }), true);
  assert.equal(validDesktopAction({ kind: "click", x: 1000, y: 200 }), false);
  assert.equal(validDesktopAction({ kind: "key", key: "ctrl+alt+delete" }), false);
  assert.equal(validDesktopAction({ kind: "type", text: "a\n" }), false);
  assert.equal(validDesktopAction({ kind: "drag", x: 30, y: 20, to_x: 100, to_y: 50 }), true);
});
test("fresh observation, correct window, one use, no verification claim", async () => {
  const { control, calls } = setup();
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.ok(r.snapshot_id);
  const result = await control.invoke(
    "t1",
    "f1",
    r.snapshot_id,
    { kind: "click", x: 500, y: 250 },
    sig,
  );
  assert.equal(result.ok, true);
  assert.match(result.detail, /not independently verified/i);
  assert.deepEqual(calls[0][2], [{ x: 500, y: 200 }]);
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 500, y: 250 }, sig)).ok,
    false,
  );
});
test("denied approval or changed foreground prevents dispatch", async () => {
  const sig = controller();
  const denied = setup({ confirm: async () => false });
  const r = await denied.control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.equal(
    (await denied.control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 10, y: 10 }, sig))
      .ok,
    false,
  );
  assert.equal(denied.calls.length, 0);
  const changed = setup();
  const s = await changed.control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  changed.change({ ...front, windowId: "22" });
  assert.equal(
    (await changed.control.invoke("t1", "f1", s.snapshot_id, { kind: "click", x: 10, y: 10 }, sig))
      .ok,
    false,
  );
  assert.equal(changed.calls.length, 0);
});
test("frame, task and geometry guard blocks stale or foreign proposals", async () => {
  const { control, calls } = setup();
  const sig = controller();
  assert.equal((await control.invoke("t1", "bad", "", { kind: "observe" }, sig)).ok, false);
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.equal(
    (await control.invoke("t2", "f1", r.snapshot_id, { kind: "click", x: 10, y: 10 }, sig)).ok,
    false,
  );
  assert.equal(calls.length, 0);
});
test("fixed native input host batches drag and releases partial injected input", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL("../main/actions/desktop-control.ps1", import.meta.url),
    "utf8",
  );
  assert.match(source, /batch.Add\(Mouse\(2\)\);batch.Add\(Mouse\(0xc001/);
  assert.match(source, /batch.Add\(Mouse\(4\)\)/);
  assert.match(source, /SendInput\(1,new INPUT\[\]\{Mouse\(up\)\}/);
  assert.match(source, /NormalToken\(\$owner\)/);
});

test("changed hit target after approval is refused", async () => {
  let checks = 0;
  const { control, calls } = setup({
    check: async () => (++checks === 1 ? "original" : "changed"),
  });
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.equal(calls.length, 0);
});
test("clear aborts pending native approval and never dispatches", async () => {
  let entered;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const { control, calls } = setup({
    confirm: async (_t, _a, _p, sig) => {
      entered();
      return new Promise((resolve) =>
        sig.addEventListener("abort", () => resolve(false), { once: true }),
      );
    },
  });
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  const pending = control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig);
  await ready;
  control.clear();
  assert.equal((await pending).ok, false);
  assert.equal(calls.length, 0);
});

test("RobotJS cursor mismatch does not click", () => {
  let clicked = false;
  const robot = {
    updateScreenMetrics() {},
    setMouseDelay() {},
    setKeyboardDelay() {},
    moveMouse() {},
    getMousePos: () => ({ x: 4, y: 4 }),
    mouseClick: () => {
      clicked = true;
    },
  };
  assert.equal(positionRobot(robot, { x: 1, y: 2 }), false);
  assert.equal(clicked, false);
});

test("snapshot only permits its exact frame, not a later frame", async () => {
  const { control, calls } = setup();
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.match(r.detail, /frame_id f1/);
  control.recordFrame("f2", [display]);
  assert.equal(
    (await control.invoke("t1", "f2", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.equal(calls.length, 0);
});
test("frame age includes time before observation and after approval", async () => {
  let now = 0;
  const { control, calls } = setup({
    now: () => now,
    confirm: async () => {
      now = 15001;
      return true;
    },
  });
  const sig = controller();
  now = 10000;
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.ok(r.snapshot_id);
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.equal(calls.length, 0);
});
