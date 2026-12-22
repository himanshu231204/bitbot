// Dry run: every action is shown at most, never dispatched.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ACTION_KINDS, DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { ScreenActions } from "../dist/main/actions/screen-actions.js";
import { ScreenTools } from "../dist/main/actions/screen-tools.js";
import { UiaReader } from "../dist/main/actions/ui-automation.js";
import { Preferences } from "../dist/main/preferences.js";

const SHOWS = ["draw_on_screen", "diagram_proposal", "show_annotation"];
const live = () => new AbortController().signal;

test("in a dry run no kind of action is ever allowed, even with an approval", () => {
  const gate = new DispatchGate({ isActive: () => true, dryRun: () => true });
  const place = { windowId: "1", processId: 2, bounds: { x: 0, y: 0, width: 9, height: 9 } };
  for (const kind of ACTION_KINDS)
    for (const approvedRisk of [undefined, "none", "unknown", "send", "overwrite"]) {
      const request = {
        ...{ kind, taskId: "t", permitted: true, labels: ["Play"], approvedRisk },
        observation: { ageMs: 1, maxAgeMs: 10 },
        window: { expected: place, current: place },
      };
      const { decision, reason } = gate.check(request, live());
      if (SHOWS.includes(kind)) assert.equal(decision, "allow", kind);
      else assert.deepEqual([decision, reason], ["refuse", "dry_run"], kind);
    }
});

function screenActions(dryRun, options = {}) {
  const shown = [];
  const calls = [];
  const button = {
    ...{ runtimeId: "7.1", name: options.name ?? "Play", type: "Button", sensitive: false },
    bounds: { x: 10, y: 10, width: 50, height: 20 },
  };
  const driver = new Proxy(
    {},
    { get: (_t, method) => async () => (calls.push(method), { ok: true, method: "mouse" }) },
  );
  const reviews = [];
  const actions = new ScreenActions({
    gate: new DispatchGate({ isActive: () => true, dryRun: () => dryRun }),
    enabled: () => true,
    canClick: () => true,
    reader: new UiaReader(async () => ({
      ...{ windowId: "22", processId: 7, dpi: 96, controls: [button] },
      bounds: { x: 0, y: 0, width: 800, height: 600 },
    })),
    driver,
    pointer: {
      show: async (target, label) => (
        shown.push([target.element.name, label]),
        { ok: true, detail: "" }
      ),
      clear: () => {},
    },
    review: async (r) => (reviews.push(r), "approved"),
    verifyTimeoutMs: 5,
  });
  const click = async () => {
    const read = await actions.read("t", live());
    const result = await actions.click(
      "t",
      {
        ...{ call_id: "c", based_on_frame_id: null, snapshot_id: read.snapshot_id },
        ...{ target: { ref: "e1" }, expect: { name: "Pause" } },
      },
      live(),
    );
    actions.clearPointer();
    return result;
  };
  return { click, shown, calls, reviews };
}

test("a dry-run click points at the control and never reaches the driver", async () => {
  for (const name of ["Play", "Send"]) {
    const s = screenActions(true, { name });
    const result = await s.click();
    assert.equal(result.ok, false);
    assert.equal(result.reason, "dry_run");
    assert.match(result.detail, /Dry run is on/);
    assert.deepEqual(s.shown, [[name, "Dry run: BitBot would click here"]]);
    assert.deepEqual([s.calls, s.reviews], [[], []]);
  }
  const real = screenActions(false);
  await real.click();
  assert.deepEqual(real.calls, ["click"], "the same click runs with dry run off");
});

test("a dry run opens no app and writes no file", async () => {
  let ran = 0;
  const tools = new ScreenTools({
    canActions: () => true,
    gate: new DispatchGate({ isActive: () => true, dryRun: () => true }),
    launcher: {
      resolve: async () => ({ kind: "one", app: { name: "Notepad", targetPath: "C:\\n.exe" } }),
      launch: async () => (ran++, { launched: true, verified: true }),
    },
    editor: { edit: async () => (ran++, { ok: true, detail: "" }) },
  });
  assert.equal((await tools.openApp("Notepad", () => true, live(), "t")).reason, "dry_run");
  assert.equal((await tools.editFile("a.txt", "x", () => true, live(), "t")).reason, "dry_run");
  assert.equal(ran, 0);
});

test("preferences start safe, survive a restart and ignore a damaged file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-prefs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "preferences.json");
  const first = new Preferences(file);
  assert.deepEqual([first.get("dryRun"), first.get("welcomed")], [true, false]);
  assert.equal(first.set("dryRun", "no"), false);
  assert.equal(first.set("dryRun", false), true);
  assert.equal(new Preferences(file).get("dryRun"), false);
  assert.equal(new Preferences(file).get("welcomed"), false);
  for (const bad of ["{", "null", '{"dryRun":"false"}']) {
    writeFileSync(file, bad);
    assert.equal(new Preferences(file).get("dryRun"), true, bad);
  }
  assert.equal(new Preferences(join(dir, "missing", "p.json")).set("dryRun", false), false);
});
