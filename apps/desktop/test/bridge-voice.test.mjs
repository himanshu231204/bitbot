// What local voice control needs from the bridge (#97): silencing a reply
// without losing the task, and handing on only the user's current words.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as contracts from "@bitbot/contracts";

const app = fileURLToPath(new URL("../", import.meta.url));
const { WorkerBridge } = createRequire(import.meta.url)(
  join(app, "dist/main/session/worker-bridge.js"),
);
const FAKE = fileURLToPath(new URL("./fixtures/fake-worker.mjs", import.meta.url));

const bridges = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.shutdown().catch(() => {})));
});

async function started(options = {}) {
  const seen = {
    heard: [],
    changes: [],
    transcripts: [],
    speech: [],
    flushes: 0,
    sent: [],
    timing: [],
  };
  const bridge = new WorkerBridge({
    command: process.execPath,
    args: [FAKE, options.scenario ?? "script"],
    contracts,
    shutdownTimeoutMs: 500,
    canAcceptVoiceTurn: () => options.mic?.() ?? true,
    timing: { enabled: true, record: (e) => seen.timing.push(e) },
    events: {
      heard: (e) => {
        seen.heard.push(e);
        options.heard?.(e, bridge);
      },
      taskChanged: (kind, taskId) => seen.changes.push([kind, taskId]),
      transcript: (e) => seen.transcripts.push(e),
      speech: (e) => seen.speech.push(e.text),
      flush: () => seen.flushes++,
      log: (line) => {
        if (line.startsWith("worker: recv ")) seen.sent.push(JSON.parse(line.slice(13)));
      },
    },
  });
  bridges.push(bridge);
  bridge.start();
  const until = async (check) => {
    const end = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out; seen ${JSON.stringify(seen)}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await until(() => bridge.state === "listening");
  return { bridge, seen, until };
}

const user = (text, extra = {}) => ["transcript", { role: "user", text, final: true, ...extra }];
const DONE = ["speech", { text: "marker" }];

test("a local barge-in silences the reply at once and keeps the task", async () => {
  const { bridge, seen } = await started();
  const task = bridge.sendText("tell me a story");
  const flushes = seen.flushes;
  assert.equal(bridge.canPlay(task), true);
  assert.equal(bridge.silenceSpeech(), task);
  assert.equal(seen.flushes, flushes + 1);
  assert.equal(bridge.canPlay(task), false, "speech still arriving must not start again");
  assert.equal(bridge.activeTask, task);
  assert.ok(!seen.sent.some((m) => m.type === "cancel"));
  bridge.recordPlaybackFlushed();
  assert.ok(seen.timing.some((e) => e.stage === "playback_silenced" && e.taskId === task));
  const next = bridge.sendText("another");
  assert.equal(bridge.canPlay(next), true, "the next reply is heard");
});

test("nothing is silenced when no reply can be playing", async () => {
  const { bridge, seen } = await started();
  const flushes = seen.flushes;
  assert.equal(bridge.silenceSpeech(), null);
  assert.equal(seen.flushes, flushes);
});

test("the provider's own barge-in for a locally silenced reply still starts one voice task", async () => {
  for (const scenario of ["late-barge-in", "completed-barge-in"]) {
    const { bridge, seen, until } = await started({ scenario });
    bridge.sendText("A");
    bridge.silenceSpeech();
    await until(() => seen.speech.includes("voice answer"));
    assert.equal(seen.sent.filter((m) => m.payload.input?.kind === "voice").length, 1, scenario);
  }
});

test("a silenced reply does not make a delayed barge-in cancel a newer request (#148)", async () => {
  const { bridge, seen, until } = await started({ scenario: "late-barge-in" });
  bridge.sendText("A");
  bridge.silenceSpeech();
  bridge.sendText("B");
  await until(() => seen.speech.includes("B"));
  assert.deepEqual(
    seen.sent.filter((m) => m.type === "cancel").map((m) => m.task_id),
    ["t-1"],
  );
});

test("spoken words are handed on; the echo of typed text and the model's words are not", async () => {
  const { bridge, seen, until } = await started();
  const script = JSON.stringify([
    ["transcript", { role: "model", text: "stop", final: true }],
    user("ruko"),
    DONE,
  ]);
  bridge.sendText(script);
  await until(() => seen.speech.length === 1);
  assert.deepEqual(seen.heard, [{ taskId: "t-1", text: "ruko", final: true, source: "provider" }]);
  bridge.sendText(JSON.stringify([]));

  // Typing the word is an ordinary request.
  const typed = await started({ scenario: "flow" });
  typed.bridge.sendText("stop");
  await typed.until(() => typed.seen.speech.length === 1);
  assert.deepEqual(typed.seen.heard, []);
});

test("a stop word stops the task in main before anything else, and late results are dropped", async () => {
  const { bridge, seen, until } = await started({
    heard: (_e, b) => b.stopTask(),
  });
  bridge.sendText(JSON.stringify([user("ruko"), ["speech", { text: "after stop" }]]));
  await until(() => bridge.dropped.stale >= 3);
  assert.equal(bridge.activeTask, null);
  assert.deepEqual(seen.speech, []);
  assert.deepEqual(seen.transcripts, [], "the renderer hears nothing more of a stopped task");
  assert.ok(seen.sent.some((m) => m.type === "cancel" && m.payload.reason === "stop"));
});

test("locally recognised words are handed on but not shown twice in the transcript", async () => {
  const { bridge, seen, until } = await started();
  bridge.sendText(JSON.stringify([user("ruko", { source: "local" }), DONE]));
  await until(() => seen.speech.length === 1);
  assert.deepEqual(seen.heard, [{ taskId: "t-1", text: "ruko", final: true, source: "local" }]);
  assert.deepEqual(seen.transcripts, []);
});

test("local words are accepted between tasks and for the reply that just finished", async () => {
  const { bridge, seen, until } = await started();
  bridge.sendText(
    JSON.stringify([
      ["complete", {}],
      user("open notepad", { source: "local" }),
      [...user("Brave kholo", { source: "local" }), null],
    ]),
  );
  await until(() => seen.heard.length === 2);
  assert.deepEqual(
    seen.heard.map((e) => [e.taskId, e.text]),
    [
      ["t-1", "open notepad"],
      [null, "Brave kholo"],
    ],
  );
});

test("local words from a replaced task, or from no task while one runs, are dropped", async () => {
  const { bridge, seen, until } = await started();
  bridge.sendText("[]");
  bridge.sendText(
    JSON.stringify([
      [...user("stop", { source: "local" }), "t-1"],
      [...user("stop", { source: "local" }), null],
      DONE,
    ]),
  );
  await until(() => seen.speech.length === 1);
  assert.deepEqual(seen.heard, []);
  assert.equal(bridge.activeTask, "t-2");
});

test("local words are dropped while the mic is not live", async () => {
  const { bridge, seen, until } = await started({ mic: () => false });
  bridge.sendText(JSON.stringify([user("stop", { source: "local" }), DONE]));
  await until(() => seen.speech.length === 1);
  assert.deepEqual(seen.heard, []);
});

test("every way a task is replaced or ends is announced", async () => {
  const { bridge, seen, until } = await started({ scenario: "barge-in" });
  bridge.sendText("A");
  await until(() => seen.speech.includes("barge-in answer"));
  bridge.stopTask();
  await bridge.shutdown();
  assert.deepEqual(seen.changes, [
    ["text", "t-1"],
    ["voice", "t-2"],
    ["stop", null],
    ["ended", null],
  ]);

  const lost = await started();
  lost.bridge.mediaLost();
  assert.deepEqual(lost.seen.changes, [["ended", null]]);
});

test("Stop with no task running drops words the worker recognised before it", async () => {
  const { bridge, seen, until } = await started({ scenario: "words-before-stop" });
  bridge.stopTask();
  await until(() => seen.heard.length > 0);
  assert.deepEqual(
    seen.sent.filter((m) => m.type === "cancel"),
    [{ protocol_version: 0, type: "cancel", task_id: null, payload: { reason: "stop" } }],
  );
  assert.deepEqual(
    seen.heard.map((e) => e.text),
    ["open brave"],
  );
  assert.deepEqual(seen.changes, [["stop", null]]);
});

test("Stop before a session has started or after it ended sends nothing", async () => {
  const { bridge, seen } = await started();
  await bridge.shutdown();
  bridge.stopTask();
  assert.ok(!seen.sent.some((m) => m.type === "cancel"));
});
