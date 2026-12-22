// The fast path's dispatch rules (#96): one launch per request, nothing after
// Stop, a newer request or a muted mic, and the model told what already ran.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const { FastPath } = createRequire(import.meta.url)(join(app, "dist/main/voice/fast-path.js"));

const tick = () => new Promise((r) => setImmediate(r));

function setup({ task = "t-1", resolve } = {}) {
  const busy = [];
  const state = { task, mic: true, clock: 1000, speechEnd: null };
  const calls = [];
  const timing = [];
  const fast = new FastPath({
    openApp: (req) =>
      new Promise((resolve, reject) => {
        calls.push({ ...req, resolve, reject });
      }),
    currentTask: () => state.task,
    resolveApp: resolve,
    onBusy: (value) => busy.push(value),
    micLive: () => state.mic,
    speechEndMs: () => state.speechEnd,
    record: (e) => timing.push(e),
    now: () => state.clock,
  });
  const say = (text, { complete = false, ended = false, source = "provider" } = {}) =>
    fast.spoken({ text, complete, ended, source });
  return { fast, state, calls, timing, busy, say };
}
const opened = (name) => ({ ok: true, detail: `opened ${name} and verified it is in front` });

test("a complete command is sent once, under the current task, while the user keeps talking", async () => {
  const { calls, say } = setup();
  say("Brave");
  say("Brave kholo");
  await tick();
  assert.equal(calls.length, 0);
  assert.equal(calls.length, 0);
  say("Brave kholo aur YouTube pe lo-fi chalao");
  say("Brave kholo aur YouTube pe lo-fi chalao", { complete: true, ended: true });
  await tick();
  assert.deepEqual(
    calls.map((c) => [c.taskId, c.app]),
    [["t-1", "brave"]],
  );
  assert.equal(calls[0].isCurrentTask(), true);
  assert.equal(calls[0].signal.aborted, false);
});

test("a recogniser repeating its final text does not open the app again", async () => {
  const { calls, say } = setup();
  say("open notepad", { complete: true, ended: true });
  say("open notepad", { complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 1);
});

test("two commands run one after the other", async () => {
  const { calls, say } = setup();
  say("open notepad and open brave", { complete: true, ended: true });
  await tick();
  assert.deepEqual(
    calls.map((c) => c.app),
    ["notepad"],
  );
  calls[0].resolve(opened("Notepad"));
  await tick();
  assert.deepEqual(
    calls.map((c) => c.app),
    ["notepad", "brave"],
  );
});

for (const change of ["text", "stop", "ended"])
  test(`"${change}" cancels a launch in flight and one still waiting`, async () => {
    const { fast, calls, say } = setup();
    say("open notepad and open brave", { complete: true, ended: true });
    await tick();
    fast.taskChanged(change, null);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[0].isCurrentTask(), false);
    calls[0].resolve({ ok: false, detail: "stopped" });
    await tick();
    assert.equal(calls.length, 1, "the waiting command never starts");
  });

test("Stop between the words and the dispatch leaves nothing to dispatch", async () => {
  const { fast, calls, say } = setup();
  say("open notepad", { complete: true, ended: true });
  fast.taskChanged("stop", null);
  await tick();
  assert.equal(calls.length, 0);
});

test("a muted or closed mic dispatches nothing and invalidates a launch in flight", async () => {
  const muted = setup();
  muted.state.mic = false;
  muted.say("open notepad", { complete: true, ended: true });
  await tick();
  assert.equal(muted.calls.length, 0);

  const later = setup();
  later.say("open notepad", { complete: true, ended: true });
  await tick();
  later.state.mic = false;
  assert.equal(later.calls[0].isCurrentTask(), false);
});

test("muting cancels a launch for good, even if the mic comes back at once", async () => {
  const { fast, calls, say } = setup();
  say("open notepad", { complete: true, ended: true });
  await tick();
  fast.micStopped();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[0].isCurrentTask(), false);
});

test("a voice turn cancels the launch of the task it interrupts", async () => {
  const { fast, state, calls, say } = setup();
  say("open notepad", { complete: true, ended: true });
  await tick();
  state.task = "t-2";
  fast.taskChanged("voice", "t-2");
  assert.equal(calls[0].signal.aborted, true);
});

test("words said before their voice turn opened keep their launch, once", async () => {
  const { fast, state, calls, say } = setup({ task: null });
  say("Brave kholo aur gaana chalao", { source: "local" });
  await tick();
  assert.match(calls[0].taskId, /^voice-/);
  state.task = "t-1";
  fast.taskChanged("voice", "t-1");
  assert.equal(calls[0].isCurrentTask(), true);
  // The provider now hears the same words, and the local recogniser goes on.
  say("Brave kholo aur YouTube pe");
  say("Brave kholo aur YouTube pe lo-fi chalao", { source: "local", complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 1);
  // The next turn is a new request.
  state.task = "t-2";
  fast.taskChanged("voice", "t-2");
  assert.equal(calls[0].signal.aborted, true);
});

test("the model's proposal for the same app waits for the launch and is told not to repeat it", async () => {
  const { fast, calls, say } = setup();
  let ran = 0;
  const run = async () => (ran++, opened("Brave"));
  say("open brave", { complete: true, ended: true });
  await tick();
  const answer = fast.modelOpenApp("Brave", run);
  calls[0].resolve(opened("Brave"));
  const result = await answer;
  assert.equal(result.ok, true);
  assert.match(result.detail, /opened Brave/);
  assert.match(result.detail, /do not open it again/i);
  assert.equal(ran, 0);
});

test("a launch that failed or was cancelled leaves the model's proposal to run", async () => {
  for (const finish of [
    (c) => c.resolve({ ok: false, detail: "not in my allowlist" }),
    (c) => c.reject(new Error("no")),
  ]) {
    const { fast, calls, say } = setup();
    let ran = 0;
    say("open brave", { complete: true, ended: true });
    await tick();
    const answer = fast.modelOpenApp("Brave", async () => (ran++, opened("Brave")));
    finish(calls[0]);
    assert.deepEqual(await answer, opened("Brave"));
    assert.equal(ran, 1);
  }
});

test("the model's proposal for another app waits its turn, then runs", async () => {
  const { fast, calls, say } = setup();
  let ran = 0;
  say("open brave", { complete: true, ended: true });
  await tick();
  const answer = fast.modelOpenApp("Notepad", async () => (ran++, opened("Notepad")));
  await tick();
  assert.equal(ran, 0);
  calls[0].resolve(opened("Brave"));
  assert.deepEqual(await answer, opened("Notepad"));
});

test("what the model already asked to open for this task is not opened again", async () => {
  const { fast, calls, say } = setup();
  await fast.modelOpenApp("Brave", async () => opened("Brave"));
  say("Brave kholo", { complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 0);
  fast.taskChanged("text", "t-2");
  say("Brave kholo", { complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 1);
});

test("a launch made for a superseded turn still counts when the same words reach the next one", async () => {
  const { fast, state, calls, say } = setup();
  say("Brave kholo aur gaana chalao", { source: "local" });
  await tick();
  state.task = "t-2";
  fast.taskChanged("voice", "t-2"); // barge-in opened by the same speech
  calls[0].resolve(opened("Brave")); // it had already launched
  let ran = 0;
  const result = await fast.modelOpenApp("Brave", async () => (ran++, opened("Brave")));
  assert.equal(ran, 0);
  assert.match(result.detail, /do not open it again/i);
});

test("speech end to dispatch is timed, and an early dispatch has no speech end", async () => {
  const early = setup();
  early.say("Brave kholo aur gaana chalao");
  await tick();
  assert.deepEqual(
    early.timing.map((e) => [e.stage, e.taskId]),
    [["fast_dispatch", "t-1"]],
  );
  const late = setup();
  late.state.speechEnd = 900;
  late.say("Brave kholo", { complete: true });
  await tick();
  assert.deepEqual(
    late.timing.map((e) => [e.stage, e.tsMs, e.taskId]),
    [
      ["speech_end", 900, "t-1"],
      ["fast_dispatch", 1000, "t-1"],
    ],
  );
});

test("the same app under another spelling is opened once, whoever asks first", async () => {
  for (const [model, spoken] of [
    ["Brave Browser", "Brave kholo"],
    ["Note Pad", "open notepad"],
    ["notepad", "open note pad"],
  ]) {
    const first = setup();
    await first.fast.modelOpenApp(model, async () => opened(model));
    first.say(spoken, { complete: true, ended: true });
    await tick();
    assert.equal(first.calls.length, 0, `${model}, then "${spoken}"`);

    const second = setup();
    let ran = 0;
    second.say(spoken, { complete: true, ended: true });
    await tick();
    second.calls[0].resolve(opened(model));
    await second.fast.modelOpenApp(model, async () => (ran++, opened(model)));
    assert.equal(ran, 0, `"${spoken}", then ${model}`);
  }
  const twice = setup();
  twice.say("open notepad", { complete: true, ended: true });
  await tick();
  twice.calls[0].resolve(opened("Notepad"));
  twice.say("open note pad", { complete: true, ended: true });
  await tick();
  assert.equal(twice.calls.length, 1, "two spellings of the same words");
});

test("names that only begin alike are compared by the app they resolve to", async () => {
  const installed = { word: "winword.exe", wordpad: "wordpad.exe", "word document": "winword.exe" };
  const { calls, say } = setup({ resolve: async (name) => installed[name] ?? null });
  say("open word", { complete: true, ended: true });
  await tick();
  calls[0].resolve(opened("Word"));
  say("open wordpad", { complete: true, ended: true });
  await tick();
  assert.deepEqual(
    calls.map((c) => c.app),
    ["word", "wordpad"],
  );
  calls[1].resolve(opened("WordPad"));
  say("open word document", { complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 2);
});

test("Stop while two names are being compared opens nothing", async () => {
  const waiting = [];
  const { fast, calls, say } = setup({
    resolve: () => new Promise((resolve) => waiting.push(resolve)),
  });
  await fast.modelOpenApp("Wordpad", async () => opened("WordPad"));
  say("open word", { complete: true, ended: true });
  await tick();
  assert.ok(waiting.length > 0);
  fast.taskChanged("stop", null);
  while (waiting.length) {
    waiting.shift()("different" + waiting.length);
    await tick();
  }
  assert.equal(calls.length, 0);
});

test("the model asking again and again for an app the user's words opened never opens it again", async () => {
  const { fast, state, calls, say } = setup();
  let ran = 0;
  say("open notepad", { complete: true, ended: true });
  await tick();
  calls[0].resolve(opened("Notepad"));
  for (let i = 0; i < 3; i++) {
    state.clock += 20_000; // a slow model is still answering the same request
    const result = await fast.modelOpenApp("Notepad", async () => (ran++, opened("Notepad")));
    assert.match(result.detail, /do not open it again/i);
  }
  assert.equal(ran, 0);
  // Asked for in a later request, it is a new wish.
  fast.taskChanged("text", "t-2");
  state.task = "t-2";
  await fast.modelOpenApp("Notepad", async () => (ran++, opened("Notepad")));
  assert.equal(ran, 1);
});

test("a new voice turn may ask for the same app again after a while", async () => {
  const { fast, state, calls, say } = setup();
  say("open notepad", { complete: true, ended: true });
  await tick();
  calls[0].resolve(opened("Notepad"));
  await tick();
  state.clock += 10_000;
  state.task = "t-2";
  fast.taskChanged("voice", "t-2");
  say("open notepad", { complete: true, ended: true });
  await tick();
  assert.equal(calls.length, 2);
});

test("a launch in progress is announced so that Stop can be offered, and Stop ends it", async () => {
  const { fast, calls, busy, say } = setup({ task: null });
  say("open notepad and open brave", { complete: true, ended: true });
  assert.deepEqual(busy, [true]);
  await tick();
  fast.taskChanged("stop", null);
  assert.deepEqual(busy, [true, false]);
  calls[0].resolve({ ok: false, detail: "stopped" });
  await tick();
  assert.equal(calls.length, 1);

  const done = setup({ task: null });
  done.say("open notepad", { complete: true, ended: true });
  await tick();
  done.calls[0].resolve(opened("Notepad"));
  await tick();
  assert.deepEqual(done.busy, [true, false]);
});

test("a launch is the user's own from the words until it ends, also before any task", async () => {
  const { fast, state, calls, say } = setup({ task: null });
  say("open notepad", { complete: true, ended: true });
  await tick();
  const { taskId } = calls[0];
  assert.equal(fast.owns(taskId), true);
  assert.equal(fast.owns("t-1"), false);
  state.mic = false;
  assert.equal(fast.owns(taskId), false);
  state.mic = true;
  calls[0].resolve(opened("Notepad"));
  await tick();
  assert.equal(fast.owns(taskId), false, "a finished launch permits nothing more");
  state.clock += 60_000;
  say("open brave", { complete: true, ended: true });
  await tick();
  fast.taskChanged("ended", null);
  assert.equal(fast.owns(calls[1].taskId), false, "Stop ends it");
});
