// Voice control, the fast path, the bridge and the real open_app checks
// together, as main.ts connects them (#96, #97). The worker and the app
// launcher are fakes; the words are synthetic transcripts.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as contracts from "@bitbot/contracts";
import { chunks, silence, voice as speech } from "./helpers/synthetic-audio.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const dist = (file) => require(join(app, "dist/main", file));
const { WorkerBridge } = dist("session/worker-bridge.js");
const { VoiceControl } = dist("voice/voice-control.js");
const { FastPath } = dist("voice/fast-path.js");
const { ScreenTools } = dist("actions/screen-tools.js");
const { DispatchGate } = dist("actions/dispatch-gate.js");
const { StopKeys } = dist("actions/stop-keys.js");
const FAKE = fileURLToPath(new URL("./fixtures/fake-worker.mjs", import.meta.url));

const bridges = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.shutdown().catch(() => {})));
});

async function setup({ consent = true, resolveApp } = {}) {
  const launched = [];
  const results = [];
  const said = [];
  const state = { consent, flushes: 0 };
  const gate = new DispatchGate({
    isActive: (taskId, kind) => bridge.mayAct(taskId, kind) || fast.owns(taskId),
  });
  const tools = new ScreenTools({
    gate,
    canActions: () => state.consent,
    launcher: {
      async resolve(name) {
        await resolveApp?.(name);
        const known = { brave: "Brave", notepad: "Notepad" }[name.toLowerCase()];
        return known
          ? { kind: "one", app: { name: known, targetPath: "x.exe" } }
          : { kind: "none" };
      },
      async launch(target) {
        launched.push(target.name);
        return { launched: true, verified: true };
      },
    },
  });
  const openApp = (r) => tools.openApp(r.app, r.isCurrentTask, r.signal, r.taskId);
  const control = new VoiceControl({
    silence: () => bridge.silenceSpeech(),
    stop: () => bridge.stopTask(),
    spoken: (s) => fast.spoken(s),
  });
  const fast = new FastPath({
    openApp,
    currentTask: () => bridge.activeTask,
    micLive: () => true,
    onBusy: (busy) => keys.setActive(busy || bridge.state === "working"),
  });
  const keys = new StopKeys({
    stop: () => bridge.stopTask(),
    register: (_key, callback) => {
      state.shortcut = callback;
      return true;
    },
    unregister: () => (state.shortcut = null),
  });
  const bridge = new WorkerBridge({
    command: process.execPath,
    args: [FAKE, "script"],
    contracts,
    shutdownTimeoutMs: 500,
    canAcceptVoiceTurn: () => true,
    screenTools: (req) =>
      fast.modelOpenApp(req.payload.app, () => openApp({ ...req, app: req.payload.app })),
    events: {
      heard: (e) => control.heard(e),
      taskChanged: (change, taskId) => {
        control.taskChanged(change);
        fast.taskChanged(change, taskId);
      },
      speech: (e) => said.push(e.text),
      flush: () => {
        state.flushes++;
        control.playbackFlushed();
      },
      log: (line) => {
        if (!line.startsWith("worker: recv ")) return;
        const message = JSON.parse(line.slice(13));
        if (message.type === "tool_result") results.push(message.payload);
      },
    },
  });
  bridges.push(bridge);
  bridge.start();
  const until = async (check) => {
    const end = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await until(() => bridge.state === "listening");
  const send = (...messages) => bridge.sendText(JSON.stringify(messages));
  return { bridge, control, state, launched, results, said, send, until };
}

const heard = (text, final = false, extra = {}) => [
  "transcript",
  { role: "user", text, final, ...extra },
];
const settleTime = () => new Promise((r) => setTimeout(r, 150));

test("Brave opens while the user is still speaking, and the model's proposal does not open it twice", async () => {
  const h = await setup();
  h.send(
    heard("Brave"),
    heard("Brave kholo"),
    heard("Brave kholo aur"),
    heard("Brave kholo aur YouTube pe lo-fi chalao"),
    ["open_app", { call_id: "call-open", app: "Brave" }],
  );
  await h.until(() => h.results.length === 1);
  assert.deepEqual(h.launched, ["Brave"]);
  assert.equal(h.results[0].ok, true);
  assert.match(h.results[0].detail, /do not open it again/);
});

test("without the actions grant the fast path opens nothing, and the model hears the refusal", async () => {
  const h = await setup({ consent: false });
  h.send(heard("open notepad", true), ["open_app", { call_id: "call-open", app: "Notepad" }]);
  await h.until(() => h.results.length === 1);
  assert.deepEqual(h.launched, []);
  assert.equal(h.results[0].ok, false);
  assert.match(h.results[0].detail, /not allowed/);
});

test("an app outside the allowlist, a negated and an unfinished request open nothing", async () => {
  for (const text of ["open regedit", "Brave mat kholo", "open"]) {
    const h = await setup();
    h.send(heard(text, true), ["speech", { text: "marker" }]);
    await h.until(() => h.said.length === 1);
    await settleTime();
    assert.deepEqual(h.launched, [], text);
  }
});

for (const [name, end] of [
  ["Stop", (h) => h.bridge.stopTask()],
  ["a spoken stop word", (h) => h.control.heard({ text: "ruko", final: true, source: "local" })],
  ["a newer request", (h) => h.bridge.sendText("[]")],
  ["the end of the session", (h) => h.bridge.shutdown()],
  ["withdrawn consent", (h) => (h.state.consent = false)],
])
  test(`${name} while the app name is being looked up means nothing is opened`, async () => {
    let looking = false;
    let release;
    const h = await setup({
      resolveApp: () => {
        looking = true;
        return new Promise((resolve) => (release = resolve));
      },
    });
    h.send(heard("open notepad", true));
    await h.until(() => looking);
    end(h);
    release();
    await settleTime();
    assert.deepEqual(h.launched, []);
  });

test("synthetic speech over a reply silences it with no word from the worker", async () => {
  const h = await setup();
  const task = h.send(["speech", { text: "marker" }]);
  await h.until(() => h.said.length === 1);
  h.control.playing(60_000);
  const flushes = h.state.flushes;
  for (const chunk of chunks(Buffer.concat([silence(1000), speech(800, 7000)])))
    h.control.micChunk(chunk);
  assert.equal(h.state.flushes, flushes + 1);
  assert.equal(h.bridge.canPlay(task), false);
  assert.equal(h.bridge.activeTask, task, "the words that follow decide what happens to it");
});

test("the Stop shortcut reaches a launch that no task owns yet", async () => {
  let looking = false;
  let release;
  const h = await setup({
    resolveApp: () => {
      looking = true;
      return new Promise((resolve) => (release = resolve));
    },
  });
  h.control.heard({ text: "open notepad", final: true, source: "local" });
  await h.until(() => looking);
  assert.equal(h.bridge.activeTask, null);
  assert.equal(typeof h.state.shortcut, "function", "the shortcut is armed");
  h.state.shortcut();
  release();
  await settleTime();
  assert.deepEqual(h.launched, []);
  assert.equal(h.state.shortcut, null, "and released again");
});

test("a reply that says an app's name aloud opens nothing", async () => {
  const h = await setup();
  h.control.playing(60_000);
  for (const chunk of chunks(speech(2000, 1000))) h.control.micChunk(chunk);
  h.control.heard({ text: "Open notepad and type your name", final: false, source: "local" });
  h.control.heard({ text: "Open notepad and type your name", final: true, source: "local" });
  await settleTime();
  assert.deepEqual(h.launched, []);
});
