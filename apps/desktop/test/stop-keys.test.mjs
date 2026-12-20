// StopKeys: Stop from any app with a global shortcut or a double Escape (#98).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  DOUBLE_ESCAPE_MS,
  STOP_ACCELERATOR,
  StopKeys,
  windowsEscapeWatch,
} from "../dist/main/actions/stop-keys.js";

function setup(options = {}) {
  const clock = { now: 0 };
  const shortcuts = new Map();
  const unregistered = [];
  let stops = 0;
  let watching = 0;
  let onEscape = null;
  const keys = new StopKeys({
    stop: () => {
      stops += 1;
    },
    register: (key, callback) => {
      if (options.taken) return false;
      shortcuts.set(key, callback);
      return true;
    },
    unregister: (key) => {
      unregistered.push(key);
      shortcuts.delete(key);
    },
    escapeWatch:
      options.noWatch === true
        ? undefined
        : (cb) => {
            watching += 1;
            onEscape = cb;
            return () => {
              watching -= 1;
              onEscape = null;
            };
          },
    now: () => clock.now,
  });
  return {
    keys,
    clock,
    shortcuts,
    unregistered,
    stops: () => stops,
    watching: () => watching,
    press: (at) => {
      if (at !== undefined) clock.now = at;
      onEscape?.();
    },
  };
}

test("the shortcut and the Escape watch exist only while a task runs", () => {
  const s = setup();
  assert.equal(s.shortcuts.size, 0);
  s.keys.setActive(true);
  assert.equal(s.keys.isArmed, true);
  assert.deepEqual([...s.shortcuts.keys()], [STOP_ACCELERATOR]);
  assert.equal(s.watching(), 1);
  // Arming twice does not register twice.
  s.keys.setActive(true);
  assert.equal(s.watching(), 1);
  s.keys.setActive(false);
  assert.equal(s.shortcuts.size, 0);
  assert.deepEqual(s.unregistered, [STOP_ACCELERATOR]);
  assert.equal(s.watching(), 0);
  s.keys.setActive(false);
  assert.deepEqual(s.unregistered, [STOP_ACCELERATOR]);
});

test("the global shortcut stops the task", () => {
  const s = setup();
  s.keys.arm();
  s.shortcuts.get(STOP_ACCELERATOR)();
  assert.equal(s.stops(), 1);
});

test("two Escape presses within a second stop, one press or two slow ones do not", () => {
  const s = setup();
  s.keys.arm();
  s.press(0);
  assert.equal(s.stops(), 0);
  s.press(DOUBLE_ESCAPE_MS + 1);
  assert.equal(s.stops(), 0);
  s.press(DOUBLE_ESCAPE_MS + 500);
  assert.equal(s.stops(), 1);
  // The pair is used up: a third press starts a new pair.
  s.press(DOUBLE_ESCAPE_MS + 600);
  assert.equal(s.stops(), 1);
});

test("a press before disarming does not pair with one after the next arm", () => {
  const s = setup();
  s.keys.arm();
  s.press(0);
  s.keys.disarm();
  s.keys.arm();
  s.press(100);
  assert.equal(s.stops(), 0);
});

test("presses and a late shortcut after disarming are ignored", () => {
  const s = setup();
  s.keys.arm();
  const shortcut = s.shortcuts.get(STOP_ACCELERATOR);
  s.keys.disarm();
  shortcut();
  s.keys.escape();
  s.keys.escape();
  assert.equal(s.stops(), 0);
});

test("a taken shortcut or no Escape watch still leaves the other way to stop", () => {
  const taken = setup({ taken: true });
  taken.keys.arm();
  taken.press(0);
  taken.press(10);
  assert.equal(taken.stops(), 1);
  taken.keys.disarm();
  assert.deepEqual(taken.unregistered, []);

  const noWatch = setup({ noWatch: true });
  noWatch.keys.arm();
  noWatch.shortcuts.get(STOP_ACCELERATOR)();
  assert.equal(noWatch.stops(), 1);
});

/** A fake spawn for the Windows host, recording what it was started with. */
function fakeSpawn() {
  const started = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdinEnded = false;
    child.killed = false;
    child.stdin = {
      end: () => {
        child.stdinEnded = true;
      },
    };
    child.kill = () => {
      child.killed = true;
    };
    started.push({ command, args, options, child });
    return child;
  };
  return { spawn, started };
}

const windowsEnv = { SystemRoot: "C:\\Windows", GEMINI_API_KEY: "secret" };

test("the Windows watch runs the fixed host without secrets and counts only whole esc lines", () => {
  const { spawn, started } = fakeSpawn();
  const watch = windowsEscapeWatch({
    env: windowsEnv,
    spawn,
    script: "C:\\bitbot\\escape-watch.ps1",
  });
  assert.equal(typeof watch, "function");
  let escapes = 0;
  const end = watch(() => {
    escapes += 1;
  });
  const [{ command, args, options, child }] = started;
  assert.match(command, /powershell\.exe$/);
  assert.equal(args.at(-1), "C:\\bitbot\\escape-watch.ps1");
  assert.equal(options.windowsHide, true);
  assert.equal("GEMINI_API_KEY" in options.env, false);
  child.stdout.emit("data", "es");
  assert.equal(escapes, 0);
  child.stdout.emit("data", "c\r\nesc\nsomething else\nesc");
  assert.equal(escapes, 2);
  child.stdout.emit("data", "\n");
  assert.equal(escapes, 3);
  end();
  assert.equal(child.stdinEnded, true);
  assert.equal(child.killed, true);
  // Output after the end is ignored.
  child.stdout.emit("data", "esc\n");
  assert.equal(escapes, 3);
});

test("the Windows watch reports nothing after its host exits, and needs Windows' PowerShell", () => {
  const { spawn, started } = fakeSpawn();
  const logs = [];
  const watch = windowsEscapeWatch({
    env: windowsEnv,
    spawn,
    script: "x.ps1",
    log: (line) => logs.push(line),
  });
  let escapes = 0;
  const end = watch(() => {
    escapes += 1;
  });
  const { child } = started[0];
  child.emit("exit");
  assert.equal(logs.length, 1);
  child.stdout.emit("data", "esc\n");
  assert.equal(escapes, 0);
  end();
  assert.equal(logs.length, 1);
  assert.equal(child.killed, false);
  assert.equal(windowsEscapeWatch({ env: {}, spawn, script: "x.ps1" }), undefined);
});

test("Escape presses are timed by the host, so two slow presses read together do not stop", () => {
  const { spawn, started } = fakeSpawn();
  const watch = windowsEscapeWatch({ env: windowsEnv, spawn, script: "x.ps1" });
  let stops = 0;
  const keys = new StopKeys({
    stop: () => {
      stops += 1;
    },
    register: () => true,
    unregister: () => {},
    escapeWatch: watch,
    // Receipt time never moves: only the host's times can tell the presses apart.
    now: () => 0,
  });
  keys.arm();
  const { child } = started[0];
  child.stdout.emit("data", `esc 5000\nesc ${5000 + DOUBLE_ESCAPE_MS + 200}\n`);
  assert.equal(stops, 0);
  child.stdout.emit("data", `esc ${5000 + DOUBLE_ESCAPE_MS + 700}\n`);
  assert.equal(stops, 1);
  keys.disarm();
});

test("host press times wrap around like the Windows tick count", () => {
  const s = setup();
  s.keys.arm();
  s.keys.escape(1000);
  s.keys.escape(1000 + DOUBLE_ESCAPE_MS + 1);
  assert.equal(s.stops(), 0);
  s.keys.disarm();
  s.keys.arm();
  s.keys.escape(2 ** 32 - 100);
  s.keys.escape(300);
  assert.equal(s.stops(), 1);
});

test("a lost Escape watch does not claim the shortcut works", () => {
  const { spawn, started } = fakeSpawn();
  const logs = [];
  const watch = windowsEscapeWatch({
    env: windowsEnv,
    spawn,
    script: "x.ps1",
    log: (line) => logs.push(line),
  });
  watch(() => {});
  started[0].child.emit("exit");
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /shortcut/i);
});
