import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DesktopControl,
  validDesktopAction,
  positionRobot,
} from "../dist/main/actions/desktop-control.js";
import { DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { openGate } from "./fixtures/gate.mjs";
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
    gate: openGate(),
    allowed: () => true,
    displays: () => [display],
    context: async () => observed,
    restore: async () => true,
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
test("a proposal for a frame past its age limit is refused before approval", async () => {
  let now = 0;
  let asked = false;
  const { control, calls } = setup({
    now: () => now,
    confirm: async () => {
      asked = true;
      return true;
    },
  });
  const sig = controller();
  now = 10000;
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.ok(r.snapshot_id);
  now = 15001;
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.equal(asked, false);
  assert.equal(calls.length, 0);
});
test("the wait for approval does not use up the frame budget", async () => {
  let now = 0;
  const { control, calls } = setup({
    now: () => now,
    confirm: async () => {
      now = 24000;
      return true;
    },
  });
  const sig = controller();
  now = 10000;
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  const result = await control.invoke(
    "t1",
    "f1",
    r.snapshot_id,
    { kind: "click", x: 20, y: 20 },
    sig,
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
});
test("steps after approval have their own age limit", async () => {
  let now = 0;
  const { control, calls } = setup({
    now: () => now,
    confirm: async () => {
      now = 5000;
      return true;
    },
    restore: async () => {
      now = 20001;
      return true;
    },
  });
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.equal(calls.length, 0);
});
test("approval that cannot hand the foreground back never dispatches", async () => {
  const restored = [];
  const { control, calls } = setup({
    restore: async (target) => {
      restored.push(target.windowId);
      return false;
    },
  });
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  assert.equal(
    (await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig)).ok,
    false,
  );
  assert.deepEqual(restored, ["21"]);
  assert.equal(calls.length, 0);
});
test("a dispatch stopped part way says it may already have taken effect", async () => {
  let control;
  ({ control } = setup({
    dispatch: async () => {
      control.clear();
      return true;
    },
  }));
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  const result = await control.invoke(
    "t1",
    "f1",
    r.snapshot_id,
    { kind: "click", x: 20, y: 20 },
    sig,
  );
  assert.equal(result.ok, false);
  assert.match(result.detail, /may already have taken effect/);
});
test("the native host restores only the observed window", async () => {
  const { readFileSync } = await import("node:fs");
  const ps = readFileSync(new URL("../main/actions/desktop-control.ps1", import.meta.url), "utf8");
  assert.match(ps, /\$req\.kind -ceq 'focus'/);
  assert.match(ps, /SetForegroundWindow\(\$want\)/);
});
test("dispatch gets a Stop signal apart from its deadline", async () => {
  const { control, calls } = setup();
  const sig = controller();
  const r = await control.invoke("t1", "f1", "", { kind: "observe" }, sig);
  await control.invoke("t1", "f1", r.snapshot_id, { kind: "click", x: 20, y: 20 }, sig);
  const [, , , deadline, , stop] = calls[0];
  assert.notEqual(stop, deadline);
  assert.equal(stop.aborted, false);
  control.clear();
  assert.equal(stop.aborted, true);
});

// --- The dispatch gate (#36, #33) and the action log (#99) ---

const hit = (name, type = "ControlType.Button") => JSON.stringify([{ type, name }]);
async function gatedInvoke(action, options = {}) {
  const logged = [];
  const world = { active: "t1" };
  const gate = new DispatchGate({
    isActive: (taskId) => taskId === world.active,
    log: { record: (e) => logged.push(e) },
  });
  const sig = new AbortController();
  const asked = [];
  const h = setup({
    gate,
    check: async () => options.proof ?? hit("Play"),
    confirm: async (...args) => {
      asked.push(args);
      return options.answer ? options.answer({ gate, stop: sig, world, change: h.change }) : true;
    },
    restore: async () => {
      options.onRestore?.({ gate, stop: sig, world });
      return true;
    },
  });
  const read = await h.control.invoke("t1", "f1", "", { kind: "observe" }, sig.signal);
  options.beforeAction?.({ gate, change: h.change });
  const result = await h.control.invoke("t1", "f1", read.snapshot_id, action, sig.signal);
  return { result, logged, asked, calls: h.calls };
}
const tap = { kind: "click", x: 20, y: 20 };

test("an approved visual click runs once and is logged without the claim of a check", async () => {
  const { result, calls, logged } = await gatedInvoke(tap, { proof: hit("Send") });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(logged, [
    {
      taskId: "t1",
      kind: "desktop_action",
      operation: "click",
      app: "Editor",
      element: "Send",
      outcome: "not_verified",
    },
  ]);
});

test("a bulk delete is refused before the user is even asked", async () => {
  for (const name of ["Delete all", "सभी हटाएं"]) {
    const { result, calls, asked, logged } = await gatedInvoke(tap, { proof: hit(name) });
    assert.deepEqual([result.ok, result.outcome], [false, "blocked"]);
    assert.equal(asked.length, 0);
    assert.equal(calls.length, 0);
    assert.equal(logged[0].reason, "bulk_delete");
  }
});

test("a moved window is refused with a reason the model can use", async () => {
  const { result, calls, logged } = await gatedInvoke(tap, {
    beforeAction: ({ change }) =>
      change({ ...front, bounds: { ...front.bounds, x: 30, width: 900 } }),
  });
  assert.match(result.detail, /moved or changed size/);
  assert.equal(logged[0].reason, "window_moved");
  assert.equal(calls.length, 0);
});

test("declining the dialog is told to the model as declined", async () => {
  const { result, calls, logged } = await gatedInvoke(tap, { answer: () => false });
  assert.equal(result.outcome, "declined");
  assert.equal(logged[0].outcome, "declined");
  assert.equal(calls.length, 0);
});

for (const [what, interrupt, outcome] of [
  ["Stop", ({ stop }) => stop.abort(), "cancelled"],
  ["a takeover", ({ gate }) => gate.pause(), "paused"],
  ["a newer task", ({ world }) => (world.active = "t2"), "cancelled"],
])
  test(`${what} while the dialog is open or the window returns: zero dispatches`, async () => {
    for (const options of [
      { answer: (h) => (interrupt(h), true) },
      { onRestore: (h) => interrupt(h) },
    ]) {
      const { result, calls, logged } = await gatedInvoke(tap, options);
      assert.deepEqual([result.ok, result.outcome], [false, outcome]);
      assert.equal(calls.length, 0);
      assert.equal(logged.length, 1);
      assert.equal(logged[0].outcome, outcome);
    }
  });

test("typed text is logged as a length", async () => {
  const { logged } = await gatedInvoke({ kind: "type", text: "private words" });
  assert.equal(JSON.stringify(logged).includes("private"), false);
  assert.equal(logged[0].textLength, 13);
});
