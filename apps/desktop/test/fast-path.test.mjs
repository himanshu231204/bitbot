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

function setup({ task = "t-1" } = {}) {
  const state = { task, mic: true, clock: 1000, speechEnd: null };
  const calls = [];
  const timing = [];
  const fast = new FastPath({
    openApp: (req) =>
      new Promise((resolve, reject) => {
        calls.push({ ...req, resolve, reject });
      }),
    currentTask: () => state.task,
    micLive: () => state.mic,
    speechEndMs: () => state.speechEnd,
    record: (e) => timing.push(e),
    now: () => state.clock,
  });
  const say = (text, { complete = false, ended = false, source = "provider" } = {}) =>
    fast.spoken({ text, complete, ended, source });
  return { fast, state, calls, timing, say };
}
const opened = (name) => ({ ok: true, detail: `opened ${name} and verified it is in front` });

test("a complete command is sent once, under the current task, while the user keeps talking", async () => {
  const { calls, say } = setup();
  say("Brave");
  say("Brave kholo");
  await tick();
  assert.equal(calls.length, 0);
  say("Brave kholo aur YouTube");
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
  say("Brave kholo aur YouTube", { source: "local" });
  await tick();
  assert.match(calls[0].taskId, /^voice-/);
  state.task = "t-1";
  fast.taskChanged("voice", "t-1");
  assert.equal(calls[0].isCurrentTask(), true);
  // The provider now hears the same words, and the local recogniser goes on.
  say("Brave kholo aur YouTube pe");
  say("Brave kholo aur YouTube pe lo-fi", { source: "local", complete: true, ended: true });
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
  // It is told once; asking again after that is a decision, not a repeat.
  await fast.modelOpenApp("Brave", run);
  assert.equal(ran, 1);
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
  say("Brave kholo aur YouTube", { source: "local" });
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
  early.say("Brave kholo aur YouTube");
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
