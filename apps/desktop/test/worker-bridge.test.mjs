// WorkerBridge against a scripted fake worker, and once against the real
// Python worker's fake session.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as contracts from "@bitbot/contracts";

const app = fileURLToPath(new URL("../", import.meta.url));
const repo = join(app, "..", "..");
const require = createRequire(import.meta.url);
const { TimingLog } = require(join(app, "dist/main/timing-log.js"));
const { WorkerBridge } = require(join(app, "dist/main/session/worker-bridge.js"));
const { workerCommand, workerEnv } = require(join(app, "dist/main/session/worker-config.js"));
const { UiaReader } = require(join(app, "dist/main/actions/ui-automation.js"));
const { ScreenActions } = require(join(app, "dist/main/actions/screen-actions.js"));
const { DispatchGate } = require(join(app, "dist/main/actions/dispatch-gate.js"));
const { MemoryService } = require(join(app, "dist/main/memory/memory-service.js"));
import { syntheticEmbedder } from "./helpers/synthetic-embedder.mjs";
const FAKE = fileURLToPath(new URL("./fixtures/fake-worker.mjs", import.meta.url));

// Shut every worker down after each test, even one that failed part way.
const bridges = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.shutdown().catch(() => {})));
});

/** A bridge on the fake worker that records everything it emits. */
function harness(scenario, { events: extraEvents = {}, ...options } = {}) {
  const seen = {
    states: [],
    transcripts: [],
    speech: [],
    diagrams: [],
    errors: [],
    media: [],
    mediaStatuses: [],
    usage: [],
    flushes: [],
    logs: [],
    sent: [],
  };
  const waiters = [];
  const record = (kind) => (value) => {
    seen[kind].push(value);
    if (kind === "logs" && value.startsWith("worker: recv "))
      seen.sent.push(JSON.parse(value.slice(13)));
    for (const w of [...waiters])
      if (w.check()) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve();
      }
  };
  const bridge = new WorkerBridge({
    command: process.execPath,
    args: [FAKE, scenario],
    contracts,
    shutdownTimeoutMs: 500,
    events: {
      state: record("states"),
      transcript: record("transcripts"),
      speech: record("speech"),
      diagram: record("diagrams"),
      error: record("errors"),
      media: record("media"),
      mediaStatus: record("mediaStatuses"),
      usage: record("usage"),
      flush: () => record("flushes")(true),
      log: record("logs"),
      ...extraEvents,
    },
    ...options,
  });
  bridges.push(bridge);
  const until = (check, ms = 5000) =>
    check()
      ? Promise.resolve()
      : new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`timed out; seen ${JSON.stringify(seen)}`)),
            ms,
          );
          waiters.push({
            check,
            resolve: () => {
              clearTimeout(timer);
              resolve();
            },
          });
        });
  return { bridge, seen, until };
}

async function started(scenario, options = {}) {
  const h = harness(scenario, options);
  h.bridge.start();
  await h.until(() => h.bridge.state === "listening");
  return h;
}

test("a screen-sharing session cannot start without the worker media channel", async () => {
  const { bridge, seen, until } = harness("no-media", { requireMedia: true });
  bridge.start();
  await until(() => seen.errors.length === 1);
  assert.deepEqual(seen.states, ["starting", "error"]);
  assert.equal(seen.errors[0].code, "session_failed");
  assert.equal(seen.errors[0].recoverable, true);
});

test("valid flow: transcripts, a checked diagram and speech reach the renderer, then the task completes", async () => {
  const { bridge, seen, until } = await started("flow");
  assert.deepEqual(seen.media, [{ port: 40000, token: "0123456789abcdef0123456789abcdef" }]);
  const taskId = bridge.sendText("  Mic se model tak  ");
  assert.equal(taskId, "t-1");
  await until(() => seen.states.at(-1) === "listening" && seen.speech.length === 1);
  assert.deepEqual(seen.states, ["starting", "listening", "working", "listening"]);
  assert.deepEqual(
    seen.transcripts.map((t) => [t.taskId, t.role, t.text]),
    [
      ["t-1", "user", "Mic se model tak"],
      ["t-1", "model", "Drawing it."],
    ],
  );
  assert.equal(seen.diagrams.length, 1);
  assert.equal(seen.diagrams[0].taskId, "t-1");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.deepEqual(result, {
    protocol_version: 0,
    type: "tool_result",
    task_id: "t-1",
    payload: { call_id: "call-1", ok: true },
  });
  assert.equal(bridge.activeTask, null);
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");
  assert.ok(seen.sent.some((m) => m.type === "shutdown"));
});

test("every message the bridge sends passes the contract", async () => {
  const { bridge, seen, until } = await started("flow");
  bridge.sendText("first");
  bridge.sendText("second");
  bridge.stopTask();
  await bridge.shutdown();
  await until(() => seen.sent.some((m) => m.type === "shutdown"));
  for (const m of seen.sent) assert.deepEqual(contracts.validateMessage(m), [], JSON.stringify(m));
  assert.deepEqual(
    seen.sent
      .map((m) => [m.type, m.task_id])
      .filter(([type]) => type !== "memory_context")
      .slice(0, 4),
    [
      ["request", "t-1"],
      ["cancel", "t-1"],
      ["request", "t-2"],
      ["cancel", "t-2"],
    ],
  );
});

test("frame metadata is sent only for an accepted media record in a running session", async () => {
  const { bridge, seen, until } = await started("flow");
  const frame = {
    frame_id: "f-one",
    captured_at_ms: 1000,
    displays: [
      {
        display_id: "10",
        bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
        scale_factor: 1.5,
      },
    ],
  };
  assert.equal(
    bridge.sendFrame(frame, () => false),
    false,
  );
  assert.equal(
    bridge.sendFrame({ ...frame, displays: [] }, () => assert.fail("invalid metadata")),
    false,
  );
  assert.equal(
    bridge.sendFrame(frame, () => true),
    true,
  );
  await until(() => seen.sent.some((m) => m.type === "frame"));
  await bridge.shutdown();
  assert.deepEqual(
    seen.sent.filter((m) => m.type === "frame"),
    [
      {
        protocol_version: 0,
        type: "frame",
        task_id: null,
        payload: frame,
      },
    ],
  );
  assert.equal(
    bridge.sendFrame(frame, () => assert.fail("session ended")),
    false,
  );
});

test("a line that is not JSON, a message that fails the schema and a desktop-only type are dropped", async () => {
  const { bridge, seen, until } = await started("malformed");
  bridge.sendText("go");
  await until(() => bridge.activeTask === null);
  assert.deepEqual(
    seen.speech.map((s) => s.text),
    ["still here"],
  );
  assert.equal(bridge.dropped.malformed, 1);
  assert.equal(bridge.dropped.invalid, 2);
  assert.ok(
    !seen.logs.some((l) => l.includes("this is not json")),
    "dropped text must not reach the log",
  );
  await bridge.shutdown();
  // A new session starts its counts from zero.
  bridge.start();
  await until(() => bridge.state === "listening");
  assert.deepEqual(bridge.dropped, { malformed: 0, invalid: 0, stale: 0 });
});

test("messages for a task that is not active are dropped, and Stop invalidates the task at once", async () => {
  const { bridge, seen, until } = await started("stale");
  bridge.sendText("go");
  await until(() => seen.speech.length === 1);
  assert.deepEqual(
    seen.speech.map((s) => s.text),
    ["current"],
  );
  assert.equal(seen.errors.length, 0, "an error for an old task is dropped");
  bridge.stopTask();
  assert.equal(bridge.activeTask, null);
  assert.equal(bridge.state, "listening");
  // The fake worker answers cancel with a late speech line and a late diagram.
  await until(() => bridge.dropped.stale >= 4);
  assert.deepEqual(
    seen.speech.map((s) => s.text),
    ["current"],
  );
  assert.equal(seen.diagrams.length, 0);
  assert.ok(
    !seen.sent.some((m) => m.type === "tool_result"),
    "no tool_result for a stale proposal",
  );
  await bridge.shutdown();
});

test("speech may play for the active task and the task that just completed, until Stop or a newer request", async () => {
  const { bridge, seen, until } = await started("flow");
  assert.equal(bridge.canPlay("t-1"), false, "no task yet");
  const first = bridge.sendText("one");
  assert.equal(bridge.canPlay(first), true, "active");
  await until(() => seen.states.at(-1) === "listening" && seen.speech.length === 1);
  assert.equal(bridge.activeTask, null);
  assert.equal(bridge.canPlay(first), true, "its last speech can still be arriving after complete");
  assert.equal(seen.diagrams[0].basedOnFrameId, null);

  const second = bridge.sendText("two");
  assert.equal(bridge.canPlay(first), false, "replaced by a newer request");
  assert.equal(bridge.canPlay(second), true);
  bridge.stopTask();
  assert.equal(bridge.canPlay(second), false, "stopped");

  const third = bridge.sendText("three");
  await until(() => seen.speech.length === 2 && bridge.activeTask === null);
  assert.equal(bridge.canPlay(third), true);
  bridge.stopTask();
  assert.equal(bridge.canPlay(third), false, "Stop after complete silences it too");

  const fourth = bridge.sendText("four");
  await until(() => seen.speech.length === 3 && bridge.activeTask === null);
  await until(() => seen.sent.some((m) => m.type === "request" && m.task_id === fourth));
  const cancelIndex = seen.sent.findIndex((m) => m.type === "cancel" && m.task_id === third);
  const requestIndex = seen.sent.findIndex((m) => m.type === "request" && m.task_id === fourth);
  assert.ok(
    cancelIndex >= 0 && cancelIndex < requestIndex,
    "Stop reaches the worker before the next request",
  );
  const done = bridge.shutdown();
  assert.equal(bridge.canPlay(fourth), false, "nothing plays once shutdown starts");
  await done;
});

test("completion lets the last speech finish, while Stop and a new request flush playback", async () => {
  const { bridge, seen, until } = await started("flow");
  assert.equal(seen.flushes.length, 0);
  const first = bridge.sendText("one");
  assert.equal(seen.flushes.length, 1, "a new request flushes earlier speech");
  await until(() => seen.speech.length === 1 && bridge.activeTask === null);
  assert.equal(seen.flushes.length, 1, "complete does not cut off the last speech");

  const second = bridge.sendText("two");
  assert.equal(seen.flushes.length, 2, "a newer request flushes the completed task");
  assert.equal(bridge.canPlay(first), false);
  assert.equal(bridge.canPlay(second), true);
  bridge.stopTask();
  assert.equal(seen.flushes.length, 3, "Stop flushes");
  await bridge.shutdown();
  assert.equal(seen.flushes.length, 4, "shutdown flushes too");
});

test("a worker interrupted message flushes speech and later audio for the active task can still play", async () => {
  const { bridge, seen, until } = await started("interrupted");
  bridge.sendText("hello");
  assert.equal(seen.flushes.length, 1);
  await until(() => seen.flushes.length === 2);
  await until(() => bridge.activeTask === null);
  assert.deepEqual(
    seen.speech.map((s) => s.text),
    ["hello", "after barge in"],
  );
  assert.equal(seen.flushes.length, 2, "complete after interrupted does not flush again");
  await bridge.shutdown();
});

test("a worker failure and shutdown flush speech", async () => {
  const { bridge, seen, until } = await started("crash");
  bridge.sendText("go");
  await until(() => bridge.state === "error");
  assert.ok(seen.flushes.length >= 2, "the failed session flushes its speech");
});

test("a lost media channel ends a running session with a recoverable error, but not during shutdown", async () => {
  const { bridge, seen, until } = await started("flow");
  const taskId = bridge.sendText("go");
  bridge.mediaLost();
  assert.equal(bridge.state, "error");
  assert.equal(bridge.canPlay(taskId), false);
  assert.deepEqual(
    seen.errors.map((e) => [e.code, e.recoverable]),
    [["session_failed", true]],
  );
  bridge.mediaLost();
  assert.equal(seen.errors.length, 1, "reported once");
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");

  bridge.start();
  await until(() => bridge.state === "listening");
  const done = bridge.shutdown();
  bridge.mediaLost(); // the worker closing the channel as it exits
  await done;
  assert.equal(seen.errors.length, 1);
  assert.equal(bridge.state, "idle");
});

test("a diagram with a dangling edge is refused: tool_result ok false, a recoverable error, nothing drawn", async () => {
  const { bridge, seen, until } = await started("bad-diagram");
  bridge.sendText("draw a broken one");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.equal(result.payload.ok, false);
  assert.match(result.payload.detail, /speaker/);
  assert.equal(seen.diagrams.length, 0);
  assert.deepEqual(
    seen.errors.map((e) => [e.code, e.recoverable]),
    [["invalid_diagram", true]],
  );
  await bridge.shutdown();
});

test("screen requests are answered by main: refused until the UI Automation reader exists, and bad arguments show a fixed line", async () => {
  const { bridge, seen, until } = await started("screen");
  bridge.sendText("where is the file menu");
  await until(() => seen.sent.filter((m) => m.type === "tool_result").length === 3);
  const results = seen.sent.filter((m) => m.type === "tool_result");
  assert.deepEqual(
    results.map((m) => [m.task_id, m.payload.call_id, m.payload.ok]),
    [
      ["t-1", "call-read", false],
      ["t-1", "call-point", false],
      ["t-1", "call-clear", false],
    ],
  );
  for (const m of results) assert.match(m.payload.detail, /not available yet/);
  await until(() => seen.errors.length === 1);
  assert.deepEqual(seen.errors, [
    {
      code: "invalid_arguments",
      message: "BitBot tried to point at something it had not read from the screen.",
      recoverable: true,
    },
  ]);
  await bridge.shutdown();
});

test("draw_on_screen is answered by main with what the desktop did, and clear_annotations clears it", async () => {
  const draws = [];
  let cleared = 0;
  const { bridge, seen, until } = await started("draw", {
    events: {
      draw: (request) => {
        draws.push(request);
        return { ok: true, detail: "drew 1 shapes" };
      },
      clearDrawing: () => cleared++,
    },
  });
  bridge.sendText("circle the button");
  await until(() => seen.sent.filter((m) => m.type === "tool_result").length === 2);
  assert.deepEqual(draws, [
    {
      taskId: "t-1",
      callId: "call-draw",
      basedOnFrameId: "f-1",
      mode: "replace",
      shapes: [{ kind: "ellipse", at: [100, 100], size: [50, 50], label: "Here" }],
    },
  ]);
  const results = seen.sent.filter((m) => m.type === "tool_result");
  assert.deepEqual(
    results.map((m) => [m.payload.call_id, m.payload.ok]),
    [
      ["call-draw", true],
      ["call-clear", true],
    ],
  );
  assert.equal(cleared, 1);
  await bridge.shutdown();
});

test("without a desktop drawing handler the model is told drawing is unavailable", async () => {
  const { bridge, seen, until } = await started("draw");
  bridge.sendText("circle the button");
  await until(() => seen.sent.filter((m) => m.type === "tool_result").length === 2);
  const [draw] = seen.sent.filter((m) => m.type === "tool_result");
  assert.equal(draw.payload.ok, false);
  assert.match(draw.payload.detail, /not available/);
  await bridge.shutdown();
});

test("Stop clears whatever is drawn on the desktop", async () => {
  let cleared = 0;
  const { bridge } = await started("hang", {
    events: { clearDrawing: () => cleared++ },
  });
  bridge.stopTask();
  assert.equal(cleared, 1);
  await bridge.shutdown();
});

test("an injected screenTools handler answers open_app: ok and detail ride tool_result", async () => {
  const requests = [];
  const handler = async (req) => {
    requests.push(req);
    return { ok: true, detail: "opened Notepad" };
  };
  const { bridge, seen, until } = await started("open-app", { screenTools: handler });
  bridge.sendText("open notepad");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.deepEqual(result, {
    protocol_version: 0,
    type: "tool_result",
    task_id: "t-1",
    payload: {
      call_id: "call-open",
      ok: true,
      detail: "opened Notepad",
    },
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].taskId, "t-1");
  assert.equal(requests[0].type, "open_app");
  assert.deepEqual(requests[0].payload, { call_id: "call-open", app: "Notepad" });
  assert.ok(requests[0].signal instanceof AbortSignal);
  assert.equal(requests[0].signal.aborted, false);
  await bridge.shutdown();
});

test("the screenTools handler receives an isCurrentTask closure tracking the active task", async () => {
  const requests = [];
  const handler = async (req) => {
    requests.push(req);
    return { ok: true, detail: "opened Notepad" };
  };
  const { bridge, until } = await started("open-app", { screenTools: handler });
  bridge.sendText("open notepad");
  await until(() => requests.length === 1);
  assert.equal(typeof requests[0].isCurrentTask, "function");
  assert.equal(requests[0].isCurrentTask(), true, "isCurrentTask is true while the task is active");
  bridge.stopTask();
  assert.equal(requests[0].isCurrentTask(), false, "isCurrentTask is false after Stop");
  await bridge.shutdown();
});

test("Stop aborts the in-flight screenTools signal and no late result is written", async () => {
  let seenSignal = null;
  let aborted = false;
  const handler = (req) =>
    new Promise((resolve) => {
      seenSignal = req.signal;
      req.signal.addEventListener(
        "abort",
        () => {
          aborted = true;
          resolve({ ok: false, detail: "aborted" });
        },
        { once: true },
      );
    });
  const { bridge, seen } = await started("open-app", { screenTools: handler });
  bridge.sendText("open notepad");
  // The handler records no bridge event, so poll instead of using until().
  for (let i = 0; i < 500 && seenSignal === null; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(seenSignal !== null, "handler was invoked");
  bridge.stopTask();
  for (let i = 0; i < 500 && !aborted; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(aborted, "handler signal aborted on Stop");
  assert.equal(seenSignal.aborted, true);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(
    !seen.sent.some((m) => m.type === "tool_result"),
    "no tool_result for the stopped task",
  );
  await bridge.shutdown();
});

test("a screenTools handler that throws fails closed with the refusal", async () => {
  const handler = async () => {
    throw new Error("boom");
  };
  const { bridge, seen, until } = await started("open-app", { screenTools: handler });
  bridge.sendText("open notepad");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.equal(result.payload.ok, false);
  assert.match(result.payload.detail, /not available yet/);
  await bridge.shutdown();
});

test("a worker crash ends the session with a recoverable error and no restart loop", async () => {
  const { bridge, seen, until } = await started("crash");
  bridge.sendText("go");
  await until(() => bridge.state === "error");
  assert.equal(bridge.activeTask, null);
  assert.deepEqual(
    seen.errors.map((e) => [e.code, e.recoverable]),
    [["session_failed", true]],
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(
    seen.states.filter((s) => s === "starting").length,
    1,
    "the bridge does not restart by itself",
  );
  assert.equal(bridge.sendText("again"), null, "no task without a session");
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");
  bridge.start();
  await until(() => seen.states.filter((s) => s === "starting").length === 2);
  await bridge.shutdown().catch(() => {});
});

test("session_failed from the worker shows a recoverable error", async () => {
  const { bridge, seen, until } = harness("session-failed");
  bridge.start();
  await until(() => bridge.state === "error");
  assert.deepEqual(
    seen.errors.map((e) => e.code),
    ["session_failed"],
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(seen.errors.length, 1, "the exit that follows does not report twice");
  assert.equal(bridge.state, "error");
});

test("a worker that cannot be started reports session_failed", async () => {
  const { bridge, seen, until } = harness("flow", { command: join(app, "no-such-python") });
  bridge.start();
  await until(() => bridge.state === "error");
  assert.equal(seen.errors[0].code, "session_failed");
});

test("shutdown kills a worker that ignores it", async () => {
  const { bridge } = await started("hang");
  const t0 = Date.now();
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");
  assert.ok(Date.now() - t0 >= 400, "waited for the timeout before killing");
});

test("shutdown does not hang on a worker that survives the kill", async () => {
  const { bridge, seen } = await started("stubborn");
  const t0 = Date.now();
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");
  assert.ok(Date.now() - t0 < 3000, "shutdown finished");
  if (process.platform !== "win32")
    assert.ok(seen.logs.includes("worker survived the kill; force-killing it"));
});

test("a worker that shutdown gave up on cannot touch the next session", async () => {
  const children = [];
  const spawnFirstUnkillable = (command, args, options) => {
    const child = spawn(command, args, options);
    children.push(child);
    if (children.length === 1) {
      child.realKill = child.kill.bind(child);
      child.kill = () => true; // Neither kill takes effect.
    }
    return child;
  };
  const { bridge, seen, until } = harness("hang", { spawn: spawnFirstUnkillable });
  bridge.start();
  await until(() => bridge.state === "listening");
  await bridge.shutdown();
  assert.equal(bridge.state, "idle");

  bridge.start();
  await until(() => bridge.state === "listening");
  assert.equal(children.length, 2);
  // The old worker finally exits; its close must not end the new session.
  const oldClosed = new Promise((r) => children[0].once("close", r));
  children[0].realKill();
  await Promise.race([
    oldClosed,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("the old worker did not exit")), 5000).unref(),
    ),
  ]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(bridge.state, "listening");
  assert.deepEqual(seen.errors, []);
});

test("a message the bridge builds wrong is logged and not sent, and nothing throws", async () => {
  const rejectRequests = {
    ...contracts,
    validateMessage: (m) =>
      m?.type === "request" ? ["/type rejected for this test"] : contracts.validateMessage(m),
  };
  const { bridge, seen, until } = harness("flow", { contracts: rejectRequests });
  bridge.start();
  await until(() => bridge.state === "listening");
  assert.doesNotThrow(() => bridge.sendText("Mic se model tak ka flow draw karo"));
  assert.ok(seen.logs.some((l) => l.startsWith("not sent: bridge built an invalid request")));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(seen.sent.filter((m) => m.type === "request").length, 0);
});

test("once shutdown starts, sendText refuses requests and a second shutdown shares the first", async () => {
  const { bridge } = await started("hang");
  const first = bridge.shutdown();
  assert.equal(bridge.sendText("too late"), null);
  assert.equal(bridge.shutdown(), first);
  await first;
  assert.equal(bridge.state, "idle");
});

test("sendText refuses empty, too long and non-string input", async () => {
  const { bridge } = await started("flow");
  assert.equal(bridge.sendText("   "), null);
  assert.equal(bridge.sendText("x".repeat(2001)), null);
  assert.equal(bridge.sendText(42), null);
  await bridge.shutdown();
});

test("installed Windows sessions use only the bundled worker and fake script", () => {
  const resources = join("Program Files", "BitBot", "resources");
  const cwd = join(resources, "bitbot-worker");
  const command = join(cwd, "bitbot-worker.exe");
  const env = {
    BITBOT_PYTHON: "missing",
    BITBOT_WORKER_DIR: "missing",
    BITBOT_FAKE_SCRIPT: "missing",
  };
  assert.deepEqual(workerCommand("/repo", env, "win32", resources), {
    command,
    cwd,
    args: ["--session", "fake", "--script", join(cwd, "diagram-flow.json")],
  });
  assert.deepEqual(
    workerCommand("/repo", { ...env, BITBOT_SESSION: "gemini_live" }, "win32", resources),
    {
      command,
      cwd,
      args: ["--session", "gemini_live"],
    },
  );
});

test("worker command: fake by default with the M1 script, gemini_live on request", () => {
  const fake = workerCommand("/repo", {}, "linux");
  assert.equal(fake.command, "python3");
  assert.deepEqual(fake.args, [
    "-m",
    "bitbot_worker",
    "--session",
    "fake",
    "--script",
    join("/repo", "tests/fixtures/live/diagram-flow.json"),
  ]);
  assert.equal(fake.cwd, join("/repo", "workers/agent"));
  const live = workerCommand(
    "/repo",
    { BITBOT_SESSION: "gemini_live", BITBOT_PYTHON: "py" },
    "win32",
  );
  assert.deepEqual(
    [live.command, live.args],
    ["py", ["-m", "bitbot_worker", "--session", "gemini_live"]],
  );
  assert.equal(workerCommand("/repo", {}, "win32").command, "python");
});

// The real worker, fake session with the M1 script, whatever BITBOT_SESSION or
// BITBOT_FAKE_SCRIPT say. Skipped when Python cannot run bitbot_worker.
const real = workerCommand(repo, {
  ...process.env,
  BITBOT_SESSION: "fake",
  BITBOT_FAKE_SCRIPT: join(repo, "tests/fixtures/live/diagram-flow.json"),
});
const pythonOk =
  spawnSync(real.command, ["-c", "import bitbot_worker, jsonschema"], { cwd: real.cwd }).status ===
  0;

test(
  "runs the Python worker's fake session with the M1 diagram flow",
  { skip: !pythonOk && "Python worker not importable" },
  async () => {
    const { bridge, seen, until } = harness("unused", {
      ...real,
      env: workerEnv(),
      shutdownTimeoutMs: 3000,
    });
    bridge.start();
    await until(() => bridge.state === "listening", 15000);
    assert.equal(seen.media.length, 1);
    bridge.sendText("Mic se model tak ka flow draw karo");
    await until(() => bridge.state === "listening" && seen.diagrams.length === 1, 15000);
    assert.deepEqual(
      seen.diagrams[0].diagram.nodes.map((n) => n.id),
      ["mic", "live", "model"],
    );
    assert.ok(seen.transcripts.some((t) => t.role === "model"));
    assert.ok(seen.speech.length >= 1);
    assert.equal(seen.errors.length, 0);
    await bridge.shutdown();
    assert.equal(bridge.state, "idle");
  },
);

test(
  'the Python fake session\'s "broken diagram" is refused: a recoverable error, nothing drawn, and the worker goes on',
  { skip: !pythonOk && "Python worker not importable" },
  async () => {
    const { bridge, seen, until } = harness("unused", {
      ...real,
      env: workerEnv(),
      shutdownTimeoutMs: 3000,
    });
    bridge.start();
    await until(() => bridge.state === "listening", 15000);
    bridge.sendText("Draw a broken diagram");
    // The worker checks the diagram itself, tells the model (tool_result ok
    // false, see workers/agent/tests/test_worker.py) and reports it; the task
    // still completes with the model's spoken answer.
    await until(() => bridge.state === "listening" && seen.errors.length === 1, 15000);
    assert.deepEqual(
      seen.errors.map((e) => [e.code, e.recoverable]),
      [["invalid_diagram", true]],
    );
    assert.equal(seen.diagrams.length, 0);
    assert.ok(seen.speech.some((s) => /broken arrow/.test(s.text)));
    // The session is still usable: the next request draws the M1 diagram.
    bridge.sendText("Mic se model tak ka flow draw karo");
    await until(() => bridge.state === "listening" && seen.diagrams.length === 1, 15000);
    await bridge.shutdown();
  },
);

test("voice_turn is authorized when listening and canAcceptVoiceTurn returns true", async () => {
  const { bridge, seen, until } = await started("voice-turn", {
    canAcceptVoiceTurn: () => true,
  });
  await until(() => seen.speech.length === 1 && bridge.activeTask === null);
  assert.equal(seen.diagrams.length, 1);
  assert.equal(seen.diagrams[0].taskId, "t-1");
  assert.deepEqual(seen.speech[0], { taskId: "t-1", text: "Voice answer." });
  // The worker's echo travels on stderr, so it can arrive after its stdout.
  await until(() => seen.sent.some((m) => m.type === "request"));
  const req = seen.sent.find((m) => m.type === "request");
  assert.deepEqual(req, {
    protocol_version: 0,
    type: "request",
    task_id: "t-1",
    payload: { input: { kind: "voice", turn_seq: 1 } },
  });
  await bridge.shutdown();
});

test("voice_turn is rejected when canAcceptVoiceTurn is false, omitted, or stopping", async () => {
  for (const options of [{ canAcceptVoiceTurn: () => false }, {}]) {
    const { bridge, seen, until } = await started("voice-turn", options);
    await until(() => bridge.dropped.stale >= 1);
    assert.equal(seen.sent.filter((m) => m.type === "request").length, 0);
    assert.equal(seen.speech.length, 0);
    assert.equal(bridge.activeTask, null);
    await bridge.shutdown();
  }

  const { bridge, seen } = await started("voice-turn-stopping", {
    canAcceptVoiceTurn: () => true,
  });
  await bridge.shutdown();
  assert.equal(seen.sent.filter((m) => m.type === "request").length, 0);
  assert.equal(seen.speech.length, 0);
  assert.ok(bridge.dropped.stale >= 1, "voice_turn received during shutdown was dropped");
});

test("a delayed interruption of A cannot cancel typed replacement B", async () => {
  const { bridge, seen, until } = await started("late-barge-in", {
    canAcceptVoiceTurn: () => true,
  });
  bridge.sendText("A");
  bridge.sendText("B");
  // The fake worker echoes requests on stderr independently of speech on stdout.
  await until(
    () =>
      seen.sent.some((m) => m.type === "request" && m.task_id === "t-2") &&
      seen.speech.length > 0 &&
      bridge.activeTask === null,
  );
  assert.deepEqual(
    seen.speech.map((s) => s.text),
    ["B"],
  );
  assert.equal(seen.flushes.length, 2);
  assert.deepEqual(
    seen.sent.filter((m) => m.type === "cancel").map((m) => m.task_id),
    ["t-1"],
  );
  assert.equal(seen.sent.filter((m) => m.type === "request").length, 2);
});

test("Stop invalidates a queued barge-in", async () => {
  const { bridge, seen, until } = await started("late-barge-in", {
    canAcceptVoiceTurn: () => true,
  });
  bridge.sendText("A");
  bridge.stopTask();
  await until(
    () =>
      seen.sent.some((m) => m.type === "cancel") &&
      (bridge.dropped.stale > 0 || seen.speech.length > 0),
  );
  assert.equal(bridge.activeTask, null);
  assert.equal(seen.flushes.length, 2);
  assert.equal(seen.sent.filter((m) => m.type === "request").length, 1);
});

test("barge-in may interrupt playback of the latest completed task", async () => {
  const { bridge, seen, until } = await started("completed-barge-in", {
    canAcceptVoiceTurn: () => true,
  });
  bridge.sendText("A");
  await until(() => seen.speech.length > 0 && bridge.activeTask === null);
  assert.equal(seen.speech[0].text, "voice answer");
  assert.equal(bridge.canPlay("t-1"), false);
});

test("voice_turn with barge_in while working flushes playback, supersedes active task and starts voice task", async () => {
  const { bridge, seen, until } = await started("barge-in", {
    canAcceptVoiceTurn: () => true,
  });
  const first = bridge.sendText("first typed");
  assert.equal(first, "t-1");
  await until(() => seen.speech.length === 2 && bridge.activeTask === null);
  // What the bridge sent is echoed on stderr, which can arrive after the speech on stdout.
  await until(() => seen.sent.some((m) => m.type === "request" && m.task_id === "t-2"));
  assert.equal(seen.flushes.length, 2, "replayed barge-in cannot flush the new voice task");
  assert.deepEqual(
    seen.speech.map((s) => [s.taskId, s.text]),
    [
      ["t-1", "first answer"],
      ["t-2", "barge-in answer"],
    ],
  );
  const cancel = seen.sent.find((m) => m.type === "cancel");
  assert.deepEqual(cancel, {
    protocol_version: 0,
    type: "cancel",
    task_id: "t-1",
    payload: { reason: "barge_in" },
  });
  const voiceReq = seen.sent.find((m) => m.type === "request" && m.task_id === "t-2");
  assert.deepEqual(voiceReq, {
    protocol_version: 0,
    type: "request",
    task_id: "t-2",
    payload: { input: { kind: "voice", turn_seq: 2 } },
  });
  await bridge.shutdown();
});

test("voice_turn with reason speech while working is dropped", async () => {
  const { bridge, seen, until } = await started("voice-turn-speech", {
    canAcceptVoiceTurn: () => true,
  });
  bridge.sendText("typed first");
  await until(() => seen.speech.length === 1 && bridge.dropped.stale >= 1);
  assert.equal(bridge.activeTask, "t-1");
  assert.equal(seen.sent.filter((m) => m.type === "cancel").length, 0);
  await bridge.shutdown();
});

test("sendMediaState validates against contracts; media_status, timing and recordPlaybackFlushed work without private data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-bridge-timing-"));
  const logPath = join(dir, "timing.ndjson");
  let clock = 10;
  const timingLog = new TimingLog(logPath, {
    machine: { platform: "win32", release: "10.0.22631", arch: "x64", cpus: 8, node: "22.0.0" },
    network: "test",
    provider: { session: "fake" },
  });
  try {
    const { bridge, seen, until } = await started("telemetry", {
      timing: timingLog,
      now: () => (clock += 5),
    });
    assert.equal(bridge.sendMediaState({ mic: "live", screen: "active", timing: true }), true);
    assert.equal(bridge.sendMediaState({ mic: "invalid", screen: "active" }), false);
    await until(() => seen.mediaStatuses.length === 2);
    assert.deepEqual(seen.mediaStatuses, [
      { event: "audio_dropped", count: 2, reason: "backpressure" },
      { event: "reconnecting", count: 0, reason: "go_away" },
    ]);
    for (const m of seen.sent) {
      assert.deepEqual(contracts.validateMessage(m), [], JSON.stringify(m));
    }

    bridge.sendFrame(
      {
        frame_id: "f-sent",
        captured_at_ms: 1,
        displays: [
          {
            display_id: "1",
            bounds: { x: 0, y: 0, width: 1280, height: 720 },
            scale_factor: 1,
          },
        ],
      },
      () => true,
    );
    bridge.sendText("CANARY_SECRET_USER_TEXT");
    await until(() => seen.speech.length === 1 && bridge.activeTask === null);
    bridge.stopTask();
    bridge.recordPlaybackFlushed();
    await bridge.shutdown();
    assert.equal(bridge.sendMediaState({ mic: "muted", screen: "paused" }), false);
    timingLog.close();

    const raw = readFileSync(logPath, "utf8");
    assert.doesNotMatch(raw, /CANARY_SECRET_TRANSCRIPT/);
    assert.doesNotMatch(raw, /CANARY_SECRET_USER_TEXT/);
    const lines = raw
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const events = lines.filter((l) => l.kind === "event");
    const hasStage = (domain, stage, taskId) =>
      events.some(
        (e) =>
          e.domain === domain &&
          e.stage === stage &&
          (taskId === undefined || e.task_id === taskId),
      );
    assert.ok(hasStage("worker", "frame_arrived"), "worker frame_arrived");
    assert.ok(hasStage("worker", "reconnect_done"), "worker reconnect_done");
    assert.ok(hasStage("worker", "turn_start", "t-1"), "worker turn_start");
    assert.ok(hasStage("worker", "first_audio", "t-1"), "worker first_audio");
    assert.ok(hasStage("desktop", "frame_sent"), "desktop frame_sent");
    assert.ok(hasStage("desktop", "request_sent", "t-1"), "desktop request_sent");
    assert.ok(hasStage("desktop", "speech_end", "t-1"), "desktop speech_end");
    assert.ok(hasStage("desktop", "stop_detected", "t-1"), "desktop stop_detected");
    assert.ok(hasStage("desktop", "playback_silenced", "t-1"), "desktop playback_silenced");
  } finally {
    timingLog.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proposal_shown is recorded in TimingLog when a valid diagram arrives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-bridge-diagram-timing-"));
  const logPath = join(dir, "timing.ndjson");
  const timingLog = new TimingLog(logPath, {
    machine: { platform: "win32", release: "10.0.22631", arch: "x64", cpus: 8, node: "22.0.0" },
    network: "test",
    provider: { session: "fake" },
  });
  try {
    const { bridge, seen, until } = await started("flow", { timing: timingLog });
    bridge.sendText("draw diagram");
    await until(() => seen.diagrams.length === 1 && bridge.activeTask === null);
    await bridge.shutdown();
    timingLog.close();
    const events = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((l) => l.kind === "event");
    assert.ok(
      events.some(
        (e) => e.domain === "desktop" && e.stage === "proposal_shown" && e.task_id === "t-1",
      ),
    );
  } finally {
    timingLog.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recordPlaybackFlushed does not misattribute a later flush to a previously stopped task", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-bridge-stale-flush-"));
  const textLogPath = join(dir, "text.ndjson");
  const voiceLogPath = join(dir, "voice.ndjson");
  const meta = {
    machine: { platform: "win32", release: "10.0.22631", arch: "x64", cpus: 8, node: "22.0.0" },
    network: "test",
    provider: { session: "fake" },
  };
  const textTiming = new TimingLog(textLogPath, meta);
  const voiceTiming = new TimingLog(voiceLogPath, meta);
  try {
    // Supersede stopped t-1 with typed sendText (t-2).
    const h1 = await started("flow", { timing: textTiming });
    assert.equal(h1.bridge.sendText("first"), "t-1");
    h1.bridge.stopTask();
    assert.equal(h1.bridge.sendText("second"), "t-2");
    h1.bridge.recordPlaybackFlushed();
    await h1.bridge.shutdown();
    textTiming.close();

    const textSilenced = readFileSync(textLogPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((l) => l.kind === "event" && l.stage === "playback_silenced");
    assert.ok(
      !textSilenced.some((e) => e.task_id === "t-1"),
      `t-1 must not receive playback_silenced after sendText t-2: ${JSON.stringify(textSilenced)}`,
    );

    // Supersede stopped t-1 with voice_turn (t-2).
    const h2 = await started("voice-turn-on-cancel", {
      canAcceptVoiceTurn: () => true,
      timing: voiceTiming,
    });
    assert.equal(h2.bridge.sendText("first"), "t-1");
    h2.bridge.stopTask();
    await h2.until(() => h2.bridge.activeTask === "t-2");
    h2.bridge.recordPlaybackFlushed();
    await h2.bridge.shutdown();
    voiceTiming.close();

    const voiceSilenced = readFileSync(voiceLogPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((l) => l.kind === "event" && l.stage === "playback_silenced");
    assert.ok(
      !voiceSilenced.some((e) => e.task_id === "t-1"),
      `t-1 must not receive playback_silenced after voice_turn t-2: ${JSON.stringify(voiceSilenced)}`,
    );
  } finally {
    textTiming.close();
    voiceTiming.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Poll for something no bridge event announces, such as a hook being called. */
async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Memory hooks that record what main asked of them. */
function memoryHooks({ enabled = true, items = [], recall } = {}) {
  const calls = { recall: [], saved: [] };
  return {
    calls,
    hooks: {
      context: () => ({ enabled, items }),
      recall: async (query) => {
        calls.recall.push(query);
        return recall
          ? recall(query)
          : { ok: true, detail: "- [preference, 2026-12-18] Uses Brave" };
      },
      saveRecap: async (proposal) => {
        calls.saved.push(proposal);
        return 1;
      },
    },
  };
}

test("main tells the worker whether memory is on, with the saved items, once the session is ready", async () => {
  const items = [{ kind: "preference", text: "Uses Brave" }];
  const { hooks } = memoryHooks({ items });
  const { bridge, seen, until } = await started("flow", { memory: hooks });
  await until(() => seen.sent.some((m) => m.type === "memory_context"));
  const sent = seen.sent.find((m) => m.type === "memory_context");
  assert.deepEqual(sent, {
    protocol_version: 0,
    type: "memory_context",
    task_id: null,
    payload: { enabled: true, items },
  });
  assert.deepEqual(contracts.validateMessage(sent), []);
  await bridge.shutdown();
});

test("a bridge without memory tells the worker that memory is off", async () => {
  const { bridge, seen, until } = await started("flow");
  await until(() => seen.sent.some((m) => m.type === "memory_context"));
  assert.deepEqual(seen.sent.find((m) => m.type === "memory_context").payload, {
    enabled: false,
    items: [],
  });
  await bridge.shutdown();
});

test("recall_memory is answered by main and the recap proposals reach the hooks", async () => {
  const { hooks, calls } = memoryHooks();
  const { bridge, seen, until } = await started("memory", { memory: hooks });
  bridge.sendText("which browser do I use");
  await waitFor(() => calls.saved.length === 2);
  assert.deepEqual(calls.recall, ["which browser do I use"]);
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.deepEqual(result.payload, {
    call_id: "call-recall",
    ok: true,
    detail: "- [preference, 2026-12-18] Uses Brave",
  });
  assert.deepEqual(calls.saved, [
    { preferences: ["Uses Brave"] },
    { summary: "Asked which browser; answered from memory." },
  ]);
  for (const m of seen.sent) assert.deepEqual(contracts.validateMessage(m), [], JSON.stringify(m));
  await bridge.shutdown();
});

test("without memory hooks recall says memory is off and recaps are ignored", async () => {
  const { bridge, seen, until } = await started("memory");
  bridge.sendText("which browser do I use");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result").payload;
  assert.equal(result.ok, false);
  assert.match(result.detail, /off/i);
  await bridge.shutdown();
});

test("a recap or recall from a task that is not current is dropped", async () => {
  const { hooks, calls } = memoryHooks();
  const { bridge, seen, until } = await started("memory-stale", { memory: hooks });
  bridge.sendText("go");
  await waitFor(() => calls.saved.length === 1);
  assert.deepEqual(calls.saved, [{ summary: "current" }]);
  assert.deepEqual(calls.recall, []);
  assert.equal(
    seen.sent.some((m) => m.type === "tool_result"),
    false,
  );
  bridge.stopTask();
  await bridge.shutdown();
});

test("a recall answer that arrives after Stop is not sent to the worker", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { hooks, calls } = memoryHooks({
    recall: async () => {
      await gate;
      return { ok: true, detail: "late" };
    },
  });
  const { bridge, seen, until } = await started("memory", { memory: hooks });
  bridge.sendText("which browser");
  await waitFor(() => calls.recall.length === 1);
  bridge.stopTask();
  release();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(
    seen.sent.some((m) => m.type === "tool_result"),
    false,
  );
  await bridge.shutdown();
});

test("a failing memory hook answers the model with a failure and does not crash", async () => {
  const { hooks } = memoryHooks({
    recall: async () => {
      throw new Error("disk full");
    },
  });
  const { bridge, seen, until } = await started("memory", { memory: hooks });
  bridge.sendText("which browser");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result").payload;
  assert.equal(result.ok, false);
  assert.equal(result.detail.includes("disk full"), false);
  await bridge.shutdown();
});

test("memory_forget goes to a running worker and nowhere else", async () => {
  const { bridge, seen, until } = harness("flow", { memory: memoryHooks().hooks });
  assert.equal(bridge.sendMemoryForget(), false);
  bridge.start();
  await until(() => bridge.state === "listening");
  assert.equal(bridge.sendMemoryForget(), true);
  await until(() => seen.sent.some((m) => m.type === "memory_forget"));
  assert.deepEqual(
    contracts.validateMessage(seen.sent.find((m) => m.type === "memory_forget")),
    [],
  );
  await bridge.shutdown();
});

test("main can re-send the memory context when the user changes the setting mid-session", async () => {
  let enabled = false;
  const { bridge, seen, until } = await started("flow", {
    memory: {
      context: () => ({ enabled, items: [] }),
      recall: async () => ({ ok: false, detail: "" }),
      saveRecap: async () => 0,
    },
  });
  await until(() => seen.sent.filter((m) => m.type === "memory_context").length === 1);
  enabled = true;
  assert.equal(bridge.sendMemoryContext(), true);
  await until(() => seen.sent.filter((m) => m.type === "memory_context").length === 2);
  assert.equal(seen.sent.filter((m) => m.type === "memory_context")[1].payload.enabled, true);
  await bridge.shutdown();
});

/** The real Python worker's fake session, with main's real memory service on a temp folder. */
function memorySession(enabled) {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-e2e-memory-"));
  const service = new MemoryService({ dir, embedder: syntheticEmbedder() });
  if (enabled) service.setEnabled(true);
  const h = harness("unused", {
    ...real,
    env: workerEnv(),
    shutdownTimeoutMs: 3000,
    memory: {
      context: () => service.context(),
      recall: (q) => service.recall(q),
      saveRecap: (p) => service.saveRecap(p),
    },
  });
  const cleanup = () => {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { ...h, service, dir, cleanup };
}

test(
  "end to end: a finished task is saved as a recap and found again, then Forget empties it",
  { skip: !pythonOk && "Python worker not importable" },
  async () => {
    const { bridge, seen, until, service, cleanup } = memorySession(true);
    try {
      bridge.start();
      await until(() => bridge.state === "listening", 15000);
      bridge.sendText("Mic se model tak ka flow draw karo");
      await until(() => bridge.state === "listening" && seen.diagrams.length === 1, 15000);
      await waitFor(() => service.status().count === 1);
      const found = await service.recall("mic model flow");
      assert.equal(found.ok, true);
      assert.match(found.detail, /Mic se model tak ka flow draw karo/);
      assert.match(found.detail, /Drew a diagram/);

      // The next session sees it in the context main sends the worker.
      assert.equal(service.context().items.length, 1);

      // Forget: Stop, delete, tell the worker. The session keeps working.
      bridge.stopTask();
      service.forgetAll();
      assert.equal(bridge.sendMemoryForget(), true);
      assert.equal(service.status().count, 0);
      bridge.sendText("Mic se model tak ka flow draw karo");
      await until(() => bridge.state === "listening" && seen.diagrams.length === 2, 15000);
      await waitFor(() => service.status().count === 1);
      assert.equal(seen.errors.length, 0);
      await bridge.shutdown();
    } finally {
      cleanup();
    }
  },
);

test(
  "end to end: with memory off nothing is saved and no memory file is created",
  { skip: !pythonOk && "Python worker not importable" },
  async () => {
    const { bridge, seen, until, service, dir, cleanup } = memorySession(false);
    try {
      bridge.start();
      await until(() => bridge.state === "listening", 15000);
      bridge.sendText("Mic se model tak ka flow draw karo");
      await until(() => bridge.state === "listening" && seen.diagrams.length === 1, 15000);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(service.status().count, 0);
      assert.equal(existsSync(join(dir, "memory.sqlite")), false);
      await bridge.shutdown();
    } finally {
      cleanup();
    }
  },
);
test("usage messages reach the cost meter; a bad one is dropped", async () => {
  const { bridge, seen, until } = await started("usage");
  bridge.sendMediaState({ mic: "live", screen: "active" });
  await until(() => seen.usage.length === 2);
  assert.deepEqual(seen.usage, [
    { inputTokens: 120, outputTokens: 40 },
    { inputTokens: 0, outputTokens: 5 },
  ]);
  assert.ok(seen.logs.some((l) => l.includes("dropped an invalid message")));
});

test("a rejected key shows the fix: the failure hint is added to session_failed", async () => {
  const { bridge, seen, until } = harness("session-failed", {
    failureHint: "Replace your Gemini API key, then start again.",
  });
  bridge.start();
  await until(() => bridge.state === "error");
  assert.match(seen.errors[0].message, /Replace your Gemini API key/);
});

test("the worker environment is read when a worker starts", async () => {
  let calls = 0;
  const { bridge, until } = harness("flow", {
    env: () => {
      calls++;
      return { ...process.env, GEMINI_API_KEY: "fake-key-for-test" };
    },
  });
  bridge.start();
  await until(() => bridge.state === "listening");
  assert.equal(calls, 1);
});

test("diagnostics redact the worker's original keys even after the next key is selected", async () => {
  let selected = "synthetic-old-key";
  const { bridge, seen, until } = await started("secret-diagnostic", {
    env: () => ({
      ...process.env,
      GEMINI_API_KEY: selected,
      GOOGLE_API_KEY: "synthetic-google-key",
    }),
  });
  selected = "synthetic-new-key";
  bridge.sendText("diagnostic request");
  await until(() => seen.logs.some((line) => line.startsWith("worker: credentials: ")));
  assert.equal(
    seen.logs.find((line) => line.startsWith("worker: credentials: ")),
    "worker: credentials: [redacted] [redacted]",
  );
});

/** Screen hooks that record what main asked of them; click waits for release() if held. */
function screenHooks({ hold = false, outcome = "verified" } = {}) {
  const calls = { read: [], click: [], point: [], cancel: 0, cancelArgs: [], signals: [] };
  let release;
  const held = hold ? new Promise((r) => (release = r)) : Promise.resolve();
  return {
    calls,
    release: () => release?.(),
    hooks: {
      read: async (taskId, signal) => {
        calls.read.push(taskId);
        calls.signals.push(signal);
        return { ok: true, snapshot_id: "s-1", detail: 'e1 Button "Turn on"' };
      },
      click: async (taskId, payload, signal) => {
        calls.click.push({ taskId, payload });
        calls.signals.push(signal);
        await held;
        return signal.aborted
          ? { ok: false, outcome: "cancelled", detail: "Stopped." }
          : { ok: outcome === "verified", outcome, detail: "Clicked." };
      },
      async point(taskId, payload, signal) {
        assert.equal(typeof this.read, "function");
        calls.point.push({ taskId, payload });
        calls.signals.push(signal);
        return { ok: true, detail: 'Pointing at "File menu".' };
      },
      cancel: (options) => {
        calls.cancel++;
        calls.cancelArgs.push(options);
      },
    },
  };
}

test("read_screen and click_element are answered by main's screen hooks", async () => {
  const { hooks, calls } = screenHooks();
  const { bridge, seen, until } = await started("click", { screen: hooks });
  const taskId = bridge.sendText("turn it on");
  await until(() => seen.states.at(-1) === "listening" && calls.click.length === 1);
  assert.deepEqual(calls.read, [taskId]);
  assert.equal(calls.click[0].taskId, taskId);
  assert.equal(calls.click[0].payload.snapshot_id, "s-1");
  assert.deepEqual(calls.click[0].payload.expect, { name: "Turn off" });
  const results = seen.sent.filter((m) => m.type === "tool_result").map((m) => m.payload);
  assert.deepEqual(results, [
    { call_id: "call-read", ok: true, detail: 'e1 Button "Turn on"', snapshot_id: "s-1" },
    { call_id: "call-click", ok: true, outcome: "verified", detail: "Clicked." },
  ]);
  for (const m of seen.sent) assert.deepEqual(contracts.validateMessage(m), [], JSON.stringify(m));
  await bridge.shutdown();
});

const review = (callId) => ({
  callId,
  kind: "click_element",
  summary: 'Click "Send" in Mail',
  countdownMs: 5000,
});

test("takeover, resume and review_required go to the worker only for the running task", async () => {
  const screen = {
    read: async () => ({ ok: true, detail: "", snapshot_id: "s-1" }),
    click: () => new Promise(() => {}),
    cancel: () => {},
  };
  const { bridge, seen, until } = await started("click", { screen });
  assert.equal(bridge.sendTakeover("mouse"), false, "nothing is running yet");
  const taskId = bridge.sendText("click it");
  assert.equal(bridge.sendReviewRequired(taskId, review("call-click")), true);
  assert.equal(bridge.sendReviewRequired("t-99", review("call-click")), false);
  assert.equal(bridge.sendTakeover("keyboard"), true);
  assert.equal(bridge.sendResume(), true);
  bridge.stopTask();
  assert.equal(bridge.sendTakeover("mouse"), false);
  assert.equal(bridge.sendResume(), false);
  assert.equal(bridge.sendReviewRequired(taskId, review("call-click")), false);
  await until(() => seen.sent.some((m) => m.type === "cancel"));
  const control = seen.sent.filter((m) =>
    ["takeover", "resume", "review_required"].includes(m.type),
  );
  assert.deepEqual(
    control.map((m) => [m.type, m.task_id, m.payload]),
    [
      [
        "review_required",
        taskId,
        {
          call_id: "call-click",
          kind: "click_element",
          summary: 'Click "Send" in Mail',
          countdown_ms: 5000,
        },
      ],
      ["takeover", taskId, { source: "keyboard" }],
      ["resume", taskId, {}],
    ],
  );
  for (const message of control) assert.deepEqual(contracts.validateMessage(message), []);
});

for (const [what, end] of [
  ["Stop", (bridge) => bridge.stopTask()],
  ["a newer request", (bridge) => bridge.sendText("something else")],
])
  test(`${what} while a click checks its target: the real gate dispatches nothing`, async () => {
    let clicks = 0;
    let reads = 0;
    const logged = [];
    const gate = new DispatchGate({
      isActive: (taskId, kind) => bridge.mayAct(taskId, kind),
      log: { record: (entry) => logged.push(entry) },
    });
    const control = { x: 10, y: 10, width: 50, height: 20 };
    const reader = new UiaReader(async () => {
      if (++reads === 2) end(bridge); // the last read before the dispatch
      if (reads > 2) return null; // so the newer request's own click cannot run
      return {
        windowId: "22",
        processId: 7,
        dpi: 96,
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        controls: [
          { runtimeId: "7.1", name: "Turn on", type: "Button", sensitive: false, bounds: control },
        ],
      };
    });
    const actions = new ScreenActions({
      reader,
      gate,
      driver: { click: async () => (clicks++, { ok: true, method: "invoke" }) },
      enabled: () => true,
      canClick: () => true,
    });
    const { bridge, seen, until } = await started("click", { screen: actions });
    const taskId = bridge.sendText("click it");
    await until(() => seen.sent.some((m) => m.type === "cancel"));
    await new Promise((resolve) => setTimeout(resolve, 50)); // the late click after Stop
    assert.equal(clicks, 0);
    assert.equal(logged[0].taskId, taskId);
    assert.equal(logged[0].outcome, "cancelled");
    const results = seen.sent.filter((m) => m.type === "tool_result" && m.task_id === taskId);
    assert.deepEqual(
      results.map((m) => m.payload.call_id).filter((id) => id === "call-click"),
      [],
    );
  });

test("a write still waiting after its turn may be reviewed, but only that task", async () => {
  const { bridge, until } = await started("edit-file-complete", {
    screenTools: () => new Promise(() => {}),
  });
  const taskId = bridge.sendText("edit it");
  await until(() => bridge.state === "listening");
  assert.equal(bridge.mayAct(taskId, "edit_file"), true);
  assert.equal(bridge.mayAct(taskId, "click_element"), false);
  assert.equal(
    bridge.sendReviewRequired(taskId, { ...review("call-edit"), kind: "edit_file" }),
    true,
  );
  bridge.stopTask();
  assert.equal(bridge.mayAct(taskId, "edit_file"), false);
});

test("a worker that sends takeover, resume or review_required is not believed", async () => {
  const { bridge, seen, until } = await started("wrong-direction");
  bridge.sendText("pretend");
  await until(() => bridge.dropped.invalid === 3);
  assert.equal(seen.logs.filter((l) => l.includes("which only the desktop sends")).length, 3);
});

test("a refusal's outcome from a screen tool rides tool_result", async () => {
  const { bridge, seen, until } = await started("open-app", {
    screenTools: async () => ({ ok: false, detail: "You have control.", outcome: "paused" }),
  });
  bridge.sendText("open notepad");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  assert.equal(seen.sent.find((m) => m.type === "tool_result").payload.outcome, "paused");
});

test("Stop aborts a click in flight, drops its answer and a late click from that task", async () => {
  const { hooks, calls, release } = screenHooks({ hold: true });
  const { bridge, seen, until } = await started("click", { screen: hooks });
  bridge.sendText("turn it on");
  await waitFor(() => calls.click.length === 1);
  const cancelsBefore = calls.cancel;
  bridge.stopTask();
  assert.equal(calls.signals.at(-1).aborted, true);
  assert.ok(calls.cancel > cancelsBefore);
  release();
  await until(() =>
    seen.logs.some((l) => /click_element/.test(l) && /not the active task/.test(l)),
  );
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.click.length, 1);
  assert.equal(
    seen.sent.some((m) => m.type === "tool_result" && m.payload.call_id === "call-click"),
    false,
  );
  await bridge.shutdown();
});

test("a new request aborts the previous task's click", async () => {
  const { hooks, calls, release } = screenHooks({ hold: true });
  const { bridge } = await started("click", { screen: hooks });
  bridge.sendText("turn it on");
  await waitFor(() => calls.click.length === 1);
  bridge.sendText("never mind");
  assert.equal(calls.signals.find((_, i) => i === 1).aborted, true);
  release();
  await bridge.shutdown();
});

test("without screen hooks, reading and clicking are refused as not available", async () => {
  const { bridge, seen, until } = await started("click");
  bridge.sendText("turn it on");
  await until(() => seen.sent.filter((m) => m.type === "tool_result").length === 2);
  const results = seen.sent.filter((m) => m.type === "tool_result").map((m) => m.payload);
  assert.equal(results[0].call_id, "call-read");
  assert.equal(results[0].ok, false);
  assert.deepEqual(
    { call_id: results[1].call_id, ok: results[1].ok, outcome: results[1].outcome },
    { call_id: "call-click", ok: false, outcome: "blocked" },
  );
  assert.match(results[1].detail, /not available/);
  await bridge.shutdown();
});

test("a task that completes stops its click in flight", async () => {
  const { hooks, calls, release } = screenHooks({ hold: true });
  const { bridge, seen, until } = await started("click-complete", { screen: hooks });
  bridge.sendText("turn it on");
  await waitFor(() => calls.click.length === 1);
  await until(() => seen.states.at(-1) === "listening");
  assert.equal(calls.signals.at(-1).aborted, true);
  release();
  await bridge.shutdown();
});

test("show_annotation calls the screen hook with its receiver and keeps the pointer at completion", async () => {
  const { hooks, calls } = screenHooks();
  const { bridge, seen, until } = await started("point", { screen: hooks });
  const taskId = bridge.sendText("where is the file menu");
  // Wait for the turn's end: the point answered and the screen cancelled at completion.
  // seen.sent comes from the worker's log, which can arrive after the turn ends.
  const pointAnswered = () =>
    seen.sent.some((m) => m.type === "tool_result" && m.payload.call_id === "call-point");
  await until(() => calls.cancelArgs.at(-1)?.keepPointer === true && pointAnswered());
  assert.equal(calls.point.length, 1);
  assert.equal(calls.point[0].taskId, taskId);
  assert.equal(calls.point[0].payload.snapshot_id, "s-1");
  assert.equal(calls.point[0].payload.label, "File menu");
  const pointResult = seen.sent.find(
    (m) => m.type === "tool_result" && m.payload.call_id === "call-point",
  );
  assert.deepEqual(pointResult.payload, {
    call_id: "call-point",
    ok: true,
    detail: 'Pointing at "File menu".',
  });
  // Completion forgets the read but keeps the pointer up.
  assert.deepEqual(calls.cancelArgs.at(-1), { keepPointer: true });
  await bridge.shutdown();
  assert.equal(calls.cancelArgs.at(-1), undefined);
});

test("edit_file from the worker reaches the screenTools handler and its answer rides tool_result", async () => {
  const requests = [];
  const handler = async (req) => {
    requests.push(req);
    return { ok: true, detail: "edited notes.txt" };
  };
  const { bridge, seen, until } = await started("edit-file", { screenTools: handler });
  bridge.sendText("add hello to notes.txt");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  assert.equal(bridge.dropped.invalid, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, "edit_file");
  assert.deepEqual(requests[0].payload, {
    call_id: "call-edit",
    path: "notes.txt",
    content: "hello\n",
  });
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.deepEqual(result.payload, { call_id: "call-edit", ok: true, detail: "edited notes.txt" });
  await bridge.shutdown();
});

test("a turn that completes keeps a pending edit alive and still returns its answer", async () => {
  let req;
  let answer;
  const handler = (r) => {
    req = r;
    return new Promise((resolve) => (answer = resolve));
  };
  const { bridge, seen, until } = await started("edit-file-complete", { screenTools: handler });
  bridge.sendText("add hello to notes.txt");
  await until(() => req !== undefined && seen.states.at(-1) === "listening");
  assert.equal(req.signal.aborted, false, "completion must not close the confirmation");
  assert.equal(req.isCurrentTask(), true, "the edit stays authorised after the turn ends");
  answer({ ok: true, detail: "edited notes.txt" });
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  const result = seen.sent.find((m) => m.type === "tool_result");
  assert.deepEqual(result.payload, { call_id: "call-edit", ok: true, detail: "edited notes.txt" });
  await bridge.shutdown();
});

test("Stop after the turn completes still cancels a pending edit and writes nothing", async () => {
  let req;
  let answer;
  const handler = (r) => {
    req = r;
    return new Promise((resolve) => (answer = resolve));
  };
  const { bridge, seen, until } = await started("edit-file-complete", { screenTools: handler });
  bridge.sendText("add hello to notes.txt");
  await until(() => req !== undefined && seen.states.at(-1) === "listening");
  bridge.stopTask();
  assert.equal(req.signal.aborted, true);
  assert.equal(req.isCurrentTask(), false);
  answer({ ok: true, detail: "edited notes.txt" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.sent.filter((m) => m.type === "tool_result").length, 0);
  await bridge.shutdown();
});

test("a new request after the turn completes cancels a pending edit", async () => {
  let req;
  const handler = (r) => {
    req = r;
    return new Promise(() => {});
  };
  const { bridge, until } = await started("edit-file-complete", { screenTools: handler });
  bridge.sendText("add hello to notes.txt");
  await until(() => req !== undefined && bridge.state === "listening");
  bridge.sendText("never mind");
  assert.equal(req.signal.aborted, true);
  await bridge.shutdown();
});

const GIT_TOOL = { name: "git__status", description: "x", input_schema: { type: "object" } };
const toolLists = (seen) =>
  seen.sent.filter((m) => m.type === "connector_tools").map((m) => m.payload.tools.length);

test("connector tools are sent when a session is ready and again when they change", async () => {
  let tools = [GIT_TOOL];
  const { bridge, seen, until } = await started("flow", {
    connectors: { tools: () => tools, call: async () => ({ ok: true, detail: "" }) },
  });
  await until(() => toolLists(seen).length === 1);
  assert.equal(seen.sent.find((m) => m.type === "connector_tools").task_id, null);
  tools = [];
  assert.equal(bridge.sendConnectorTools(), true);
  await until(() => toolLists(seen).length === 2);
  assert.deepEqual(toolLists(seen), [1, 0]);
  await bridge.shutdown();
  assert.equal(bridge.sendConnectorTools(), false);
});

test("with nothing connected the worker hears nothing about connectors", async () => {
  for (const connectors of [undefined, { tools: () => [], call: async () => assert.fail() }]) {
    const { bridge, seen, until } = await started("connector-call", { connectors });
    bridge.sendConnectorTools();
    bridge.sendText("what changed");
    await until(() => seen.sent.some((m) => m.type === "tool_result"));
    assert.deepEqual(toolLists(seen), []);
    assert.equal(seen.sent.find((m) => m.type === "tool_result").payload.ok, false);
    await bridge.shutdown();
  }
});

test("a connector call is answered after the turn completes, but not after Stop or a new request", async () => {
  for (const [interrupt, answers] of [
    [() => {}, 1],
    [(bridge) => bridge.stopTask(), 0],
    [(bridge) => bridge.sendText("never mind"), 0],
    [(bridge) => void bridge.shutdown(), 0],
  ]) {
    let answer;
    const calls = [];
    const { bridge, seen, until } = await started("connector-call-complete", {
      connectors: {
        tools: () => [GIT_TOOL],
        call: (proposal, signal) => {
          calls.push({ proposal, signal });
          return new Promise((r) => (answer ??= r));
        },
      },
    });
    bridge.sendText("what changed");
    await until(() => calls.length === 1 && seen.states.at(-1) === "listening");
    const { taskId, callId, ...proposal } = calls[0].proposal;
    assert.deepEqual(proposal, { tool: "git__status", arguments: { path: "a" } });
    assert.equal(calls[0].signal.aborted, false);
    // The turn is over, but the user may still be reading the review of this call.
    assert.equal(bridge.mayAct(taskId, "connector_tool"), true);
    assert.equal(bridge.mayAct(taskId, "click_element"), false);
    const notice = { callId, kind: "connector_tool", summary: "Send", countdownMs: 5000 };
    assert.equal(bridge.sendReviewRequired(taskId, notice), true);
    interrupt(bridge);
    assert.equal(bridge.mayAct(taskId, "connector_tool"), answers === 1);
    assert.equal(calls[0].signal.aborted, answers === 0);
    answer({ ok: true, detail: "clean" });
    await new Promise((r) => setTimeout(r, 60));
    const results = seen.sent.filter((m) => m.type === "tool_result" && m.payload.ok);
    assert.equal(results.length, answers);
    await bridge.shutdown();
  }
});

test("native input bridge correlates the original proposal and refuses late input after Stop", async () => {
  const { hooks } = screenHooks();
  const inputs = [];
  let release;
  hooks.input = async (taskId, proposal, signal) => {
    inputs.push({ taskId, proposal, signal });
    await new Promise((r) => {
      release = r;
    });
    return { ok: false, outcome: "not_verified", detail: "Dispatched, not verified." };
  };
  const { bridge, seen, until } = await started("native-input", { screen: hooks });
  try {
    const taskId = bridge.sendText("type hello");
    await waitFor(() => inputs.length === 1);
    assert.equal(inputs[0].taskId, taskId);
    assert.equal(inputs[0].proposal.snapshot_id, "s-1");
    assert.deepEqual(inputs[0].proposal.input, { kind: "type_text", text: "hello" });
    release();
    await until(() =>
      seen.sent.some((m) => m.type === "tool_result" && m.payload.call_id === "call-input"),
    );
    assert.equal(
      seen.sent.find((m) => m.payload.call_id === "call-input").payload.outcome,
      "not_verified",
    );
    await until(() => bridge.state === "listening" || seen.states.at(-1) === "listening");
    bridge.sendText("type again");
    await waitFor(() => inputs.length === 2);
    bridge.stopTask();
    assert.equal(inputs[1].signal.aborted, true);
    release();
    await until(() =>
      seen.logs.some((l) => /desktop_input/.test(l) && /not the active task/.test(l)),
    );
    assert.equal(inputs.length, 2);
    assert.equal(
      seen.sent.filter((m) => m.type === "tool_result" && m.payload.call_id === "call-input")
        .length,
      1,
    );
  } finally {
    release?.();
    await bridge.shutdown();
  }
});

test("browser SDK proposal is correlated and stopped with its active task", async () => {
  const requests = [];
  const { bridge, seen, until } = await started("browser-tool", {
    screenTools: async (req) => {
      requests.push(req);
      return { ok: true, detail: "page loaded" };
    },
  });
  bridge.sendText("open example");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  assert.equal(requests[0].type, "browser_navigate");
  assert.equal(requests[0].payload.url, "https://example.com/");
  assert.equal(seen.sent.find((m) => m.type === "tool_result").payload.call_id, "call-browser");
  bridge.stopTask();
  assert.equal(requests[0].signal.aborted, true);
  await bridge.shutdown();
});

test("visual desktop tool is active-task bound and returns observation snapshot", async () => {
  const requests = [];
  const { bridge, seen, until } = await started("desktop-tool", {
    screenTools: async (req) => {
      requests.push(req);
      return { ok: true, detail: "foreground", snapshot_id: "s-1" };
    },
  });
  bridge.sendText("observe desktop");
  await until(() => seen.sent.some((m) => m.type === "tool_result"));
  assert.equal(requests[0].type, "desktop_action");
  assert.equal(requests[0].payload.based_on_frame_id, "f-1");
  assert.equal(seen.sent.find((m) => m.type === "tool_result").payload.snapshot_id, "s-1");
  bridge.stopTask();
  assert.equal(requests[0].signal.aborted, true);
  await bridge.shutdown();
});

test("a drawing shown on the desktop counts as a proposal shown", async () => {
  const stages = [];
  const { bridge, seen, until } = await started("draw", {
    timing: { enabled: true, record: (e) => stages.push(e.stage) },
    events: { draw: () => ({ ok: true, detail: "drew 1 shapes" }) },
  });
  bridge.sendText("circle the button");
  await until(() => seen.sent.filter((m) => m.type === "tool_result").length === 2);
  assert.equal(stages.filter((s) => s === "proposal_shown").length, 1);
  await bridge.shutdown();
});

test("an installed app can word the failed start for itself", async () => {
  const errors = [];
  const bridge = new WorkerBridge({
    command: join(tmpdir(), "bitbot-no-such-worker"),
    args: [],
    contracts,
    startFailureMessage: "Reinstall BitBot.",
    events: { error: (e) => errors.push(e) },
  });
  bridges.push(bridge);
  bridge.start();
  for (let i = 0; i < 100 && errors.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(errors[0].message, "Reinstall BitBot.");
});
