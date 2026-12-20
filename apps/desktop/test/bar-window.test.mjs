import assert from "node:assert/strict";
import { test } from "node:test";
import {
  barBounds,
  isBarView,
  toggleBarShortcut,
  registerBarShortcut,
  mayHideBar,
} from "../dist/main/bar-window.js";

test("fixed views fit their display and preserve the user's position", () => {
  const area = { x: -1920, y: 0, width: 1920, height: 1040 };
  const compact = barBounds(area, "compact");
  assert.deepEqual(compact, { x: -1220, y: 16, width: 520, height: 180 });
  assert.deepEqual(barBounds(area, "expanded", { x: -520, y: 900, width: 520, height: 180 }), {
    x: -720,
    y: 400,
    width: 720,
    height: 640,
  });
  assert.deepEqual(barBounds({ x: 10, y: 20, width: 400, height: 120 }, "expanded"), {
    x: 10,
    y: 20,
    width: 400,
    height: 120,
  });
});
test("only fixed view names are accepted", () => {
  for (const value of ["compact", "expanded"]) assert.equal(isBarView(value), true);
  for (const value of ["", null, {}, 0, "maximized"]) assert.equal(isBarView(value), false);
});
function fakeWindow({ destroyed = false, minimized = false, visible = true, focused = true } = {}) {
  const calls = [];
  return {
    calls,
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    isVisible: () => visible,
    isFocused: () => focused,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
    hide: () => calls.push("hide"),
  };
}
test("shortcut hides only a focused visible idle bar", () => {
  for (const [options, canHide, expected] of [
    [{}, true, ["hide"]],
    [{}, false, ["show", "focus"]],
    [{ focused: false }, true, ["show", "focus"]],
    [{ visible: false }, true, ["show", "focus"]],
    [{ minimized: true }, true, ["restore", "show", "focus"]],
    [{ destroyed: true }, true, []],
  ]) {
    const win = fakeWindow(options);
    toggleBarShortcut(win, canHide);
    assert.deepEqual(win.calls, expected);
  }
});
test("pending consent, active session and lingering media prevent hiding", () => {
  const idle = {
    starting: false,
    playbackPending: false,
    bridgeState: "idle",
    mic: "off",
    screen: "off",
  };
  assert.equal(mayHideBar(idle), true);
  // An error tears media down and stays until the next start, so it may hide.
  assert.equal(mayHideBar({ ...idle, bridgeState: "error" }), true);
  for (const patch of [
    { starting: true },
    { playbackPending: true },
    { bridgeState: "working" },
    { bridgeState: "listening" },
    { bridgeState: "starting" },
    { bridgeState: "error", mic: "live" },
    { bridgeState: "error", screen: "active" },
    { bridgeState: "error", playbackPending: true },
    { mic: "live" },
    { mic: "muted" },
    { screen: "active" },
    { screen: "paused" },
  ]) {
    assert.equal(mayHideBar({ ...idle, ...patch }), false);
  }
});
test("registration failure is recoverable and only owned shortcut is released", () => {
  const calls = [];
  const unregister = (key) => calls.push(key);
  for (const register of [
    () => false,
    () => {
      throw new Error("busy");
    },
  ]) {
    assert.equal(
      registerBarShortcut("Control+Shift+Space", register, unregister, () => {}),
      null,
    );
  }
  const dispose = registerBarShortcut(
    "Control+Shift+Space",
    () => true,
    unregister,
    () => {},
  );
  assert.equal(typeof dispose, "function");
  dispose();
  assert.deepEqual(calls, ["Control+Shift+Space"]);
});
