// The pointer speed the user picks: saved by main, used by the drawn cursor and the real click (#37).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PointerSpeed } from "../dist/main/overlay/pointer-speed.js";
import { CLICK_MOVES, PowerShellActionDriver } from "../dist/main/actions/action-driver.js";

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-speed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "pointer.json");
}

test("the speed is balanced until the user picks one, and the pick is kept", (t) => {
  const file = temp(t);
  const speed = new PointerSpeed(file);
  assert.equal(speed.value, "balanced");
  assert.equal(speed.set("deliberate"), true);
  assert.equal(speed.value, "deliberate");
  assert.equal(new PointerSpeed(file).value, "deliberate");
});

test("only the three speeds are taken, from the bar or from the file", (t) => {
  const file = temp(t);
  const speed = new PointerSpeed(file);
  speed.set("fast");
  for (const bad of ["warp", "", null, 1, ["fast"], { speed: "fast" }, "__proto__", "toString"])
    assert.equal(speed.set(bad), false);
  assert.equal(speed.value, "fast");
  for (const damaged of ["{", "[]", "null", '{"speed":"warp"}', '{"speed":["fast"]}']) {
    writeFileSync(file, damaged);
    assert.equal(new PointerSpeed(file).value, "balanced");
  }
});

test("a speed that cannot be saved is not used either", (t) => {
  const speed = new PointerSpeed(join(temp(t), "missing", "pointer.json"));
  assert.equal(speed.set("fast"), false);
  assert.equal(speed.value, "balanced");
});

test("the real pointer moves at the same pace as the drawn one", () => {
  const overlay = readFileSync(new URL("../overlay/pointer.js", import.meta.url), "utf8");
  for (const [name, { minMs, maxMs, pxPerMs }] of Object.entries(CLICK_MOVES)) {
    const drawn = new RegExp(`${name}: \\[(\\d+), (\\d+), ([\\d.]+)\\]`).exec(overlay);
    assert.deepEqual([minMs, maxMs, pxPerMs], drawn.slice(1).map(Number), name);
  }
  assert.deepEqual(Object.keys(CLICK_MOVES), ["deliberate", "balanced", "fast"]);
});

test("a click and a control change use the speed picked by then", async () => {
  const moves = [];
  let speed = "balanced";
  const host = async (input) => (moves.push(JSON.parse(input).move), null);
  const driver = new PowerShellActionDriver(host, host, () => speed);
  const target = {
    ...{ windowId: "2", processId: 3, runtimeId: "4.5", visibleNames: [] },
    element: {
      ...{ ref: "e1", name: "Go", type: "CheckBox", state: "unchecked" },
      bounds: { x: 0, y: 0, width: 5, height: 5 },
    },
  };
  const signal = new AbortController().signal;
  await driver.click(target, signal);
  speed = "deliberate";
  await driver.click(target, signal);
  speed = "fast";
  await driver.control(target, "checked", signal);
  assert.deepEqual(moves, [CLICK_MOVES.balanced, CLICK_MOVES.deliberate, CLICK_MOVES.fast]);
});
