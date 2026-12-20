import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PointerOverlay } from "../dist/main/overlay/pointer-overlay.js";

const left = {
  id: "left",
  physical: { x: -1920, y: 0, width: 1920, height: 1080 },
  dip: { x: -1280, y: 0, width: 1280, height: 720 },
  scaleFactor: 1.5,
};
const right = {
  id: "right",
  physical: { x: 0, y: 0, width: 1920, height: 1080 },
  dip: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1,
};
const command = (generation = 1, displayId = "left", label = "Save") => ({
  kind: "show",
  commandId: `cmd-${generation}`,
  generation,
  placement: { displayId, tip: { x: 100, y: 100 }, ring: { x: 80, y: 80, width: 40, height: 40 } },
  label,
});
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function harness({ protection = true, deferReady = false, failLoad = false, workAreaHeight } = {}) {
  const unavailable = [];
  const windows = [];
  const ipc = new EventEmitter();
  let sequence = 0;
  let now = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++sequence;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  function createWindow(options) {
    const w = new EventEmitter();
    w.options = options;
    w.calls = [];
    w.visible = false;
    w.opacity = 1;
    w.destroyed = false;
    w.protected = false;
    w.webContents = new EventEmitter();
    w.webContents.mainFrame = {};
    // Windows shrinks a new window to the work area (the display minus the taskbar).
    w.contentBounds = {
      x: options.x,
      y: options.y,
      width: options.width,
      height: Math.min(options.height, workAreaHeight ?? options.height),
    };
    w.setContentBounds = (bounds) => {
      w.calls.push(["setContentBounds", bounds]);
      w.contentBounds = { ...bounds };
    };
    w.getContentBounds = () => ({ ...w.contentBounds });
    w.webContents.getURL = () => w.webContents.mainFrame.url;
    w.webContents.getZoomFactor = () => 1;
    w.webContents.session = {
      setPermissionRequestHandler(fn) {
        w.permissionRequest = fn;
      },
      setPermissionCheckHandler(fn) {
        w.permissionCheck = fn;
      },
    };
    w.webContents.setWindowOpenHandler = (fn) => {
      w.openHandler = fn;
    };
    w.webContents.send = (channel, cmd) => w.calls.push([channel, cmd]);
    w.setContentProtection = (v) => {
      w.calls.push(["protect", v]);
      w.protected = protection && v;
    };
    w.setIgnoreMouseEvents = (v) => w.calls.push(["ignore", v]);
    w.isContentProtected = () => w.protected;
    w.setOpacity = (v) => {
      w.opacity = v;
      w.calls.push(["opacity", v]);
    };
    w.getOpacity = () => w.opacity;
    w.isDestroyed = () => w.destroyed;
    w.isVisible = () => w.visible;
    w.isFocused = () => false;
    w.showInactive = () => {
      w.calls.push(["showInactive"]);
      w.visible = true;
    };
    w.hide = () => {
      w.calls.push(["hide"]);
      w.visible = false;
    };
    w.destroy = () => {
      w.destroyed = true;
      w.visible = false;
      w.emit("closed");
    };
    w.loadFile = (file) => {
      w.webContents.mainFrame.url = pathToFileURL(file).toString();
      w.webContents.emit(
        "did-start-navigation",
        { url: w.webContents.mainFrame.url, isMainFrame: true },
        w.webContents.mainFrame.url,
        false,
        true,
      );
      return failLoad
        ? Promise.reject(Error("load"))
        : deferReady
          ? new Promise((resolve) => {
              w.ready = resolve;
            })
          : Promise.resolve();
    };
    windows.push(w);
    return w;
  }
  const overlay = new PointerOverlay({
    createWindow,
    ipc,
    clock,
    onUnavailable: (id) => unavailable.push(id),
  });
  overlay.rebuild([left, right], 0);
  function ack(w, cmd, frame = w.webContents.mainFrame) {
    ipc.emit(
      "pointer:painted",
      { sender: w.webContents, senderFrame: frame },
      cmd.commandId,
      cmd.generation,
    );
  }
  function expire(ms) {
    now = ms;
    for (const [id, timer] of [...timers])
      if (timer.ms <= ms) {
        timers.delete(id);
        timer.fn();
      }
  }
  return {
    overlay,
    windows,
    ack,
    expire,
    ipc,
    timers,
    unavailable,
    advance(ms) {
      now = ms;
    },
  };
}
const show = (h, cmd = command(), signal = new AbortController().signal) =>
  h.overlay.show(cmd, signal);
const paints = (w) =>
  w.calls.filter(([name, cmd]) => name === "pointer:paint" && cmd.kind === "show");

test("protected_before_show and click_through_non_focusable", async () => {
  const h = harness();
  const cmd = command();
  const result = show(h, cmd);
  await flush();
  const [w, other] = h.windows;
  assert.equal(w.options.show, false);
  assert.equal(w.options.transparent, true);
  assert.equal(w.options.focusable, false);
  assert.equal(w.options.skipTaskbar, true);
  assert.equal(w.options.alwaysOnTop, true);
  assert.equal(w.options.webPreferences.nodeIntegration, false);
  assert.equal(w.options.webPreferences.contextIsolation, true);
  assert.equal(w.options.webPreferences.sandbox, true);
  assert.equal(
    w.options.webPreferences.preload,
    fileURLToPath(new URL("../dist/preload/pointer-overlay.js", import.meta.url)),
  );
  assert.equal(
    w.webContents.mainFrame.url,
    new URL("../dist/overlay/index.html", import.meta.url).href,
  );
  assert.deepEqual(w.calls.slice(0, 2), [
    ["protect", true],
    ["ignore", true],
  ]);
  assert.ok(w.calls.findIndex(([x]) => x === "showInactive") > 1);
  assert.equal(w.visible, true);
  assert.equal(other.visible, false);
  assert.equal(paints(w).length, 1);
  assert.equal(w.permissionCheck(), false);
  assert.equal(w.openHandler().action, "deny");
  h.ack(w, cmd);
  assert.deepEqual(await result, { ok: true });
  h.overlay.dispose();
});
test("no_unprotected_or_unready_show", async () => {
  const denied = harness({ protection: false });
  assert.deepEqual(await show(denied), { ok: false, reason: "unavailable" });
  assert.equal(
    denied.windows.some((w) => w.visible),
    false,
  );
  denied.overlay.dispose();

  const failed = harness({ failLoad: true });
  assert.deepEqual(await show(failed), { ok: false, reason: "unavailable" });
  assert.equal(
    failed.windows.some((w) => w.visible),
    false,
  );
  failed.overlay.dispose();

  const waiting = harness({ deferReady: true });
  const pending = show(waiting);
  await flush();
  assert.equal(
    waiting.windows.some((w) => w.visible),
    false,
  );
  waiting.expire(2000);
  assert.deepEqual(await pending, { ok: false, reason: "timeout" });
  waiting.windows[0].ready();
  await flush();
  assert.equal(waiting.windows[0].visible, false);
  waiting.overlay.dispose();
});
test("wrong_sender_or_old_generation_ack_ignored", async () => {
  const h = harness();
  const cmd = command();
  let done = false;
  const p = show(h, cmd).then((value) => {
    done = true;
    return value;
  });
  await flush();
  const [w, other] = h.windows;
  h.ack(other, cmd);
  h.ack(w, { ...cmd, generation: 0 });
  h.ack(w, { ...cmd, commandId: "wrong" });
  h.ack(w, cmd, {});
  await flush();
  assert.equal(done, false);
  h.ack(w, cmd);
  assert.deepEqual(await p, { ok: true });
  h.overlay.dispose();
});
test("clear_during_ready_wait refuses delayed paint and same-generation replay", async () => {
  const h = harness({ deferReady: true });
  const pending = show(h);
  h.overlay.clear(1);
  assert.deepEqual(await pending, { ok: false, reason: "superseded" });
  h.windows[0].ready();
  await flush();
  assert.equal(paints(h.windows[0]).length, 0);
  assert.equal(h.windows[0].visible, false);
  assert.deepEqual(await show(h), { ok: false, reason: "superseded" });
  h.overlay.dispose();
});
test("paint_timeout_500ms hides the overlay and late ack cannot revive it", async () => {
  const h = harness();
  const pending = show(h);
  await flush();
  h.expire(499);
  assert.equal(h.windows[0].visible, true);
  h.expire(500);
  assert.deepEqual(await pending, { ok: false, reason: "timeout" });
  h.ack(h.windows[0], command());
  assert.equal(h.windows[0].visible, false);
  h.overlay.dispose();
});
test("display_removed_clears and display_metrics_changed_while_command_in_flight", async () => {
  const h = harness();
  const old = show(h);
  await flush();
  h.overlay.rebuild([right], 2);
  assert.deepEqual(await old, { ok: false, reason: "superseded" });
  assert.equal(h.windows[0].destroyed, true);
  assert.equal(h.windows[0].visible, false);
  assert.deepEqual(await show(h, command(3)), { ok: false, reason: "invalid_target" });
  const cmd = command(4, "right");
  const next = show(h, cmd);
  await flush();
  h.ack(h.windows[0], command());
  h.ack(h.windows.at(-1), cmd);
  assert.deepEqual(await next, { ok: true });
  assert.equal(h.windows.filter((w) => w.visible).length, 1);
  h.overlay.dispose();
});
test("newer show and abort cannot leave an old pointer visible", async () => {
  const h = harness();
  const old = show(h);
  await flush();
  const abort = new AbortController();
  const cmd = command(2, "right");
  const next = show(h, cmd, abort.signal);
  assert.deepEqual(await old, { ok: false, reason: "superseded" });
  await flush();
  assert.equal(h.windows[0].visible, false);
  h.ack(h.windows[1], cmd);
  assert.deepEqual(await next, { ok: true });
  abort.abort();
  assert.equal(h.windows[1].visible, false);
  h.overlay.dispose();
});
test("dispose_cleans_listeners and settles pending work", async () => {
  const h = harness();
  const pending = show(h);
  h.overlay.dispose();
  assert.deepEqual(await pending, { ok: false, reason: "superseded" });
  assert.equal(h.ipc.listenerCount("pointer:painted"), 0);
  assert.equal(h.timers.size, 0);
  assert.ok(h.windows.every((w) => w.destroyed));
});
test("invalid placement and renderer failure fail closed", async () => {
  const h = harness();
  const invalid = command();
  invalid.placement.tip.x = Infinity;
  assert.deepEqual(await show(h, invalid), { ok: false, reason: "invalid_target" });
  const p = show(h, command(2));
  await flush();
  h.windows[0].webContents.emit("render-process-gone");
  assert.deepEqual(await p, { ok: false, reason: "unavailable" });
  assert.equal(h.windows[0].visible, false);
  h.overlay.dispose();
});

test("only paint fields cross IPC and queued geometry is immutable", async () => {
  const h = harness({ deferReady: true });
  const cmd = command();
  cmd.placement.tip.extra = "private";
  cmd.placement.ring.extra = "private";
  const pending = show(h, cmd);
  cmd.placement.tip.x = 500;
  cmd.placement.ring.x = 500;
  h.windows[0].ready();
  await flush();
  const sent = paints(h.windows[0])[0][1];
  assert.deepEqual(sent.placement.tip, { x: 100, y: 100 });
  assert.deepEqual(sent.placement.ring, { x: 80, y: 80, width: 40, height: 40 });
  h.ack(h.windows[0], command());
  assert.deepEqual(await pending, { ok: true });
  h.overlay.dispose();
});

test("a previously painted window remains transparent until the current paint ack", async () => {
  const h = harness();
  const first = command();
  const initial = show(h, first);
  await flush();
  assert.equal(h.windows[0].opacity, 0);
  h.ack(h.windows[0], first);
  assert.deepEqual(await initial, { ok: true });
  assert.equal(h.windows[0].opacity, 1);
  h.overlay.clear(1);
  assert.equal(h.windows[0].opacity, 0);
  const second = command(2);
  const next = show(h, second);
  await flush();
  assert.equal(h.windows[0].opacity, 0);
  h.ack(h.windows[0], first);
  assert.equal(h.windows[0].opacity, 0);
  h.ack(h.windows[0], second);
  assert.deepEqual(await next, { ok: true });
  assert.equal(h.windows[0].opacity, 1);
  h.overlay.dispose();
});

test("navigation or local reload invalidates pending paint and cannot reveal an old window", async () => {
  const h = harness();
  const pending = show(h);
  await flush();
  let prevented = false;
  const w = h.windows[0];
  w.webContents.emit(
    "will-navigate",
    {
      preventDefault() {
        prevented = true;
      },
    },
    w.webContents.getURL(),
  );
  assert.equal(prevented, true);
  assert.deepEqual(await pending, { ok: false, reason: "unavailable" });
  h.ack(w, command());
  assert.equal(w.visible, false);
  h.overlay.dispose();
});
test("navigation started outside the initial trusted load invalidates a visible marker", async () => {
  const h = harness();
  const cmd = command();
  const p = show(h, cmd);
  await flush();
  const w = h.windows[0];
  h.ack(w, cmd);
  assert.deepEqual(await p, { ok: true });
  w.webContents.emit(
    "did-start-navigation",
    { url: w.webContents.getURL(), isMainFrame: true },
    w.webContents.getURL(),
    false,
    true,
  );
  assert.equal(w.visible, false);
  h.overlay.dispose();
});
test("native content bounds mismatch fails closed before showing or acknowledging paint", async () => {
  const h = harness({ deferReady: true });
  const pending = show(h);
  h.windows[0].contentBounds.x += 2;
  h.windows[0].ready();
  await flush();
  h.expire(500);
  assert.deepEqual(await pending, { ok: false, reason: "unavailable" });
  assert.equal(h.windows[0].visible, false);
  h.overlay.dispose();

  const second = harness();
  const p = show(second);
  await flush();
  second.windows[0].contentBounds.width -= 2;
  second.ack(second.windows[0], command());
  assert.deepEqual(await p, { ok: false, reason: "unavailable" });
  assert.equal(second.windows[0].visible, false);
  second.overlay.dispose();
});

test("deadline is monotonic even when timeout callback has not yet run", async () => {
  const h = harness({ deferReady: true });
  const p = show(h);
  h.advance(2001);
  h.windows[0].ready();
  await flush();
  h.expire(2001);
  assert.deepEqual(await p, { ok: false, reason: "timeout" });
  assert.equal(paints(h.windows[0]).length, 0);
  h.overlay.dispose();
  const late = harness();
  const p2 = show(late);
  await flush();
  late.advance(501);
  late.ack(late.windows[0], command());
  assert.deepEqual(await p2, { ok: false, reason: "timeout" });
  assert.equal(late.windows[0].visible, false);
  late.overlay.dispose();
});

test("cold_start: the paint deadline starts once the window is ready", async () => {
  const h = harness({ deferReady: true });
  const cmd = command();
  const pending = show(h, cmd);
  h.expire(700);
  await flush();
  h.windows[0].ready();
  await flush();
  assert.equal(paints(h.windows[0]).length, 1);
  h.ack(h.windows[0], cmd);
  assert.deepEqual(await pending, { ok: true });
  h.overlay.dispose();
});
test("mixed_dpi: a 1 DIP native rounding difference is tolerated", async () => {
  const h = harness();
  const cmd = command();
  const pending = show(h, cmd);
  h.windows[0].contentBounds.x -= 1;
  h.windows[0].contentBounds.width += 1;
  await flush();
  h.ack(h.windows[0], cmd);
  assert.deepEqual(await pending, { ok: true });
  h.overlay.dispose();
});
test("failed_entry reports the display so the owner can rebuild", async () => {
  const h = harness();
  const p = show(h);
  await flush();
  h.windows[0].webContents.emit("render-process-gone");
  assert.deepEqual(await p, { ok: false, reason: "unavailable" });
  await flush();
  assert.deepEqual(h.unavailable, ["left"]);
  h.overlay.rebuild([left, right], 5);
  h.overlay.dispose();
  await flush();
  assert.deepEqual(h.unavailable, ["left"]);
});
test("creation failures are not reported, so an owner rebuilding on report cannot loop", async () => {
  const h = harness({ protection: false });
  assert.deepEqual(await show(h), { ok: false, reason: "unavailable" });
  await flush();
  assert.deepEqual(h.unavailable, []);
  h.overlay.dispose();
});
test("work_area_clamp: the window is resized to cover the whole display, taskbar included", async () => {
  const h = harness({ workAreaHeight: 672 });
  const cmd = command();
  const pending = show(h, cmd);
  await flush();
  assert.equal(paints(h.windows[0]).length, 1);
  assert.deepEqual(h.windows[0].getContentBounds(), left.dip);
  h.ack(h.windows[0], cmd);
  assert.deepEqual(await pending, { ok: true });
  h.overlay.dispose();
});

test("speed defaults to balanced and only known speeds pass", async () => {
  const h = harness();
  const [w] = h.windows;
  const first = command(1);
  const p1 = show(h, first);
  await flush();
  assert.equal(paints(w)[0][1].speed, "balanced");
  h.ack(w, first);
  assert.deepEqual(await p1, { ok: true });
  const fast = { ...command(2), speed: "fast" };
  const p2 = show(h, fast);
  await flush();
  assert.equal(paints(w).at(-1)[1].speed, "fast");
  h.ack(w, fast);
  assert.deepEqual(await p2, { ok: true });
  assert.deepEqual(await show(h, { ...command(3), speed: "warp" }), {
    ok: false,
    reason: "invalid_target",
  });
  h.overlay.dispose();
});
test("same_display_after_ack updates in place", async () => {
  const h = harness();
  const [w] = h.windows;
  const first = command(1);
  const p1 = show(h, first);
  await flush();
  h.ack(w, first);
  assert.deepEqual(await p1, { ok: true });
  const mark = w.calls.length;
  const second = command(2);
  const p2 = show(h, second);
  await flush();
  const after = w.calls.slice(mark);
  assert.equal(
    after.some(([name]) => name === "hide"),
    false,
  );
  assert.equal(
    after.some(([name, cmd]) => name === "pointer:paint" && cmd.kind === "clear"),
    false,
  );
  assert.equal(w.opacity, 1);
  assert.equal(w.visible, true);
  assert.equal(paints(w).length, 2);
  h.ack(w, second);
  assert.deepEqual(await p2, { ok: true });
  h.overlay.dispose();
});
test("same_display_before_ack enters fresh", async () => {
  const h = harness();
  const [w] = h.windows;
  const p1 = show(h, command(1));
  await flush();
  const mark = w.calls.length;
  const second = command(2);
  const p2 = show(h, second);
  assert.deepEqual(await p1, { ok: false, reason: "superseded" });
  await flush();
  assert.ok(w.calls.slice(mark).some(([name]) => name === "hide"));
  assert.equal(w.opacity, 0);
  h.ack(w, second);
  assert.deepEqual(await p2, { ok: true });
  h.overlay.dispose();
});
test("other_display or after clear enters fresh", async () => {
  const h = harness();
  const [w, other] = h.windows;
  const first = command(1);
  const p1 = show(h, first);
  await flush();
  h.ack(w, first);
  await p1;
  const right = command(2, "right");
  const p2 = show(h, right);
  await flush();
  assert.equal(w.visible, false);
  assert.equal(other.opacity, 0);
  h.ack(other, right);
  assert.deepEqual(await p2, { ok: true });
  h.overlay.clear(3);
  const again = command(4, "right");
  const p3 = show(h, again);
  await flush();
  assert.equal(other.opacity, 0);
  h.ack(other, again);
  assert.deepEqual(await p3, { ok: true });
  h.overlay.dispose();
});
test("in-place update cancelled before dispatch clears the renderer", async () => {
  const h = harness();
  const [w] = h.windows;
  const first = command(1);
  const p1 = show(h, first);
  await flush();
  h.ack(w, first);
  assert.deepEqual(await p1, { ok: true });
  const mark = w.calls.length;
  const stop = new AbortController();
  const p2 = show(h, command(2), stop.signal);
  stop.abort();
  assert.deepEqual(await p2, { ok: false, reason: "superseded" });
  await flush();
  const after = w.calls.slice(mark);
  assert.equal(
    after.some(([name, cmd]) => name === "pointer:paint" && cmd.kind === "show"),
    false,
  );
  // The renderer still holds the first cursor; it must be told to drop it.
  assert.ok(after.some(([name, cmd]) => name === "pointer:paint" && cmd.kind === "clear"));
  assert.equal(w.visible, false);
  h.overlay.dispose();
});
