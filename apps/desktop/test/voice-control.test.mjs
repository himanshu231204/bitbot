// Barge-in and spoken Stop as main applies them (#97), on synthetic audio and
// a hand-driven clock. Nothing here has a worker or a network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chunks, silence, voice } from "./helpers/synthetic-audio.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const { VoiceControl } = createRequire(import.meta.url)(
  join(app, "dist/main/voice/voice-control.js"),
);

function setup(options = {}) {
  let clock = 1000;
  let timers = [];
  const log = [];
  const timing = [];
  const spoken = [];
  const control = new VoiceControl({
    silence: () => {
      log.push("silence");
      return options.task === undefined ? "t-1" : options.task;
    },
    stop: () => {
      log.push("stop");
      control.taskChanged("stop");
    },
    spoken: (s) => spoken.push([s.text, s.complete, s.ended]),
    record: (e) => timing.push(e),
    now: () => clock,
    setTimer: (fn, ms) => {
      const timer = { fn, at: clock + ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (t) => (timers = timers.filter((x) => x !== t)),
  });
  const advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      clock = Math.max(clock, due.at);
      due.fn();
    }
    clock = end;
  };
  const hear = (audio) => {
    for (const chunk of chunks(audio)) {
      advance(100);
      control.micChunk(chunk);
    }
  };
  const say = (text, final = false, source = "provider") => control.heard({ text, final, source });
  return { control, log, timing, spoken, advance, hear, say, now: () => clock };
}

test("speech over a playing reply silences it once, and both moments are timed", () => {
  const { control, log, timing, hear } = setup();
  control.playing(5000);
  hear(silence(1000));
  hear(voice(800, 7000));
  assert.deepEqual(log, ["silence"]);
  const [start, barge] = timing;
  assert.equal(start.stage, "speech_start");
  assert.equal(barge.stage, "barge_in");
  assert.equal(start.taskId, "t-1");
  assert.equal(barge.taskId, "t-1");
  assert.ok(barge.tsMs > start.tsMs && barge.tsMs - start.tsMs <= 400);
});

test("speech with nothing playing, or after the reply was flushed or finished, silences nothing", () => {
  const idle = setup();
  idle.hear(silence(500));
  idle.hear(voice(1000, 7000));
  assert.deepEqual(idle.log, []);

  const flushed = setup();
  flushed.control.playing(5000);
  flushed.control.playbackFlushed();
  flushed.hear(voice(1000, 7000));
  assert.deepEqual(flushed.log, []);

  const finished = setup();
  finished.control.playing(300);
  finished.advance(1000);
  finished.hear(voice(1000, 7000));
  assert.deepEqual(finished.log, []);
});

test("a barge-in with no reply to silence is not timed", () => {
  const { control, timing, hear } = setup({ task: null });
  control.playing(5000);
  hear(silence(1000));
  hear(voice(800, 7000));
  assert.deepEqual(timing, []);
});

test("a final stop word stops at once, from the provider or this machine", () => {
  for (const source of ["provider", "local"]) {
    const { log, say } = setup();
    say("ruko", true, source);
    assert.deepEqual(log, ["stop"], source);
  }
});

test("a partial stop word waits until the user has finished", () => {
  const quiet = setup();
  quiet.say("stop");
  assert.deepEqual(quiet.log, []);
  quiet.advance(1000);
  assert.deepEqual(quiet.log, ["stop"]);

  const more = setup();
  more.say("stop");
  more.advance(300);
  more.say("stop the music");
  more.advance(5000);
  assert.deepEqual(more.log, []);
});

test("a partial stop word does not fire while the user is still talking", () => {
  const { log, say, hear, advance } = setup();
  hear(silence(300));
  hear(voice(400, 7000));
  say("cancel");
  hear(voice(1500, 7000));
  assert.deepEqual(log, []);
  hear(silence(700));
  advance(100);
  assert.deepEqual(log, ["stop"]);
});

test("a pending stop word dies with the request it was said to", () => {
  for (const change of ["text", "stop", "ended"]) {
    const { control, log, say, advance } = setup();
    say("stop", false, "local");
    control.taskChanged(change);
    advance(5000);
    assert.deepEqual(log, [], change);
  }
});

test("a locally heard stop word survives the voice turn that same speech opens", () => {
  const { control, log, say, advance } = setup();
  say("ruko", false, "local");
  control.taskChanged("voice");
  advance(1000);
  assert.deepEqual(log, ["stop"]);
});

test("other speech is passed on, complete once the user pauses, and never as a stop", () => {
  const { spoken, say, advance, log } = setup();
  say("");
  say("open notepad");
  advance(1000);
  say("open notepad and write");
  say("open notepad and write hi", true);
  advance(5000);
  assert.deepEqual(spoken, [
    ["open notepad", false, false],
    ["open notepad", true, false],
    ["open notepad and write", false, false],
    ["open notepad and write hi", true, true],
  ]);
  assert.deepEqual(log, []);
});

test("the end of speech is known only once the user has stopped talking", () => {
  const { control, hear } = setup();
  assert.equal(control.speechEndMs, null);
  hear(silence(300));
  hear(voice(500, 7000));
  assert.equal(control.speechEndMs, null);
  hear(silence(700));
  assert.ok(control.speechEndMs > 1700 && control.speechEndMs < 1900, `${control.speechEndMs}`);
});

test("turning the mic off forgets speech in progress", () => {
  const { control, hear, say, advance, spoken, log } = setup();
  hear(silence(300));
  hear(voice(500, 7000));
  say("open notepad");
  control.micStopped();
  advance(5000);
  assert.equal(spoken.length, 1, "no pause completes it");
  say("stop"); // the last words may still arrive; Stop is always safe
  advance(1000);
  assert.deepEqual(log, ["stop"]);
});

test("words BitBot itself says through the speaker are not taken as the user's", () => {
  const { control, spoken, say, hear, advance } = setup();
  control.playing(3000);
  hear(voice(1000, 1000));
  say("Open Notepad", false, "local");
  say("Open Notepad. Then type your name.", false, "local");
  hear(voice(2000, 1000));
  assert.deepEqual(spoken, []);
  // The recogniser finishes after the reply has.
  hear(silence(1000));
  say("Open Notepad. Then type your name.", true, "local");
  advance(5000);
  assert.deepEqual(spoken, []);
});

test("words that first arrive just after a reply are its own until the user is heard", () => {
  const { control, spoken, say, hear } = setup();
  control.playing(1000);
  hear(voice(1000, 1000));
  hear(silence(1500));
  say("open notepad", true, "local");
  assert.deepEqual(spoken, []);
  hear(voice(600, 6000));
  hear(silence(700));
  say("open brave", true, "local");
  assert.deepEqual(spoken, [["open brave", true, true]]);
});

test("after a barge-in the user's words are passed on, but not a sentence BitBot began", () => {
  const { control, log, spoken, say, hear } = setup();
  control.playing(8000);
  hear(voice(1500, 1000));
  say("Open Notepad and", false, "local");
  hear(voice(600, 14000, { pitch: 190 }));
  assert.deepEqual(log, ["silence"]);
  control.playbackFlushed();
  say("Open Notepad and open brave", false, "local");
  say("Open Notepad and open brave", true, "local");
  assert.deepEqual(spoken, []);
  say("open brave", true, "local");
  assert.deepEqual(spoken, [["open brave", true, true]]);
});

test("words from before a reply began still count once the user pauses", () => {
  const { control, spoken, say, hear } = setup();
  hear(voice(600, 6000));
  say("open notepad");
  control.playing(2000);
  hear(silence(1500));
  assert.deepEqual(spoken, [
    ["open notepad", false, false],
    ["open notepad", true, false],
  ]);
});

test("a spoken stop word works during a reply, with or without a barge-in", () => {
  const { control, log, say } = setup();
  control.playing(5000);
  say("ruko", true, "local");
  assert.deepEqual(log, ["stop"]);
});

test("an utterance the recogniser gave up on is forgotten", () => {
  const { spoken, say, advance } = setup();
  say("open notepad", false, "local");
  say("", true, "local");
  advance(5000);
  assert.deepEqual(spoken, [
    ["open notepad", false, false],
    ["", false, true],
  ]);
});
