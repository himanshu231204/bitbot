// MediaClient against a small local TCP server that checks records byte for
// byte, and once against the Python worker's fake session.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as contracts from "@bitbot/contracts";

const app = fileURLToPath(new URL("../", import.meta.url));
const repo = join(app, "..", "..");
const require = createRequire(import.meta.url);
const {
  MediaClient,
  RECORD,
  RecordReader,
  encodeRecord,
  encodeTagged,
  decodeTagged,
  MAX_BODY,
} = require(join(app, "dist/main/media-client.js"));
const { WorkerBridge } = require(join(app, "dist/main/worker-bridge.js"));
const { workerCommand, workerEnv } = require(join(app, "dist/main/worker-config.js"));

// The fake token gitleaks allows (.gitleaks.toml); never a real one.
const TOKEN = "0123456789abcdef0123456789abcdef";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

const cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** Resolve when check() is true, polling briefly. */
async function until(check, ms = 5000, what = "condition") {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A stand-in for the worker's media server: records what it receives and lets the test write. */
async function fakeServer() {
  const server = createServer();
  const state = { received: [], raw: [], socket: null, connections: 0 };
  server.on("connection", (socket) => {
    state.connections++;
    state.socket = socket;
    const reader = new RecordReader();
    socket.on("data", (chunk) => {
      state.raw.push(Buffer.from(chunk));
      state.received.push(...reader.push(chunk));
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        state.socket?.destroy();
        server.close(() => resolve());
      }),
  );
  return { port: server.address().port, state };
}

/** A client that records everything it emits. */
function client(port, options = {}) {
  const seen = { audio: [], lost: 0, logs: [] };
  const playable = new Set(options.playable ?? ["t-1"]);
  const c = new MediaClient({
    port,
    token: TOKEN,
    canPlay: (taskId) => playable.has(taskId),
    events: {
      audio: (taskId, pcm) => seen.audio.push([taskId, Buffer.from(pcm)]),
      lost: () => seen.lost++,
      log: (line) => seen.logs.push(line),
    },
    ...options.extra,
  });
  cleanups.push(() => c.close());
  return { c, seen, playable };
}

const speech = (taskId, pcm) => encodeRecord(RECORD.AUDIO_OUT, encodeTagged(taskId, pcm));

test("record helpers match the worker's format", () => {
  const rec = encodeRecord(RECORD.FRAME, encodeTagged("f-1", JPEG));
  assert.deepEqual(
    rec,
    Buffer.concat([
      Buffer.from([2, 0, 0, 0, 2 + 3 + JPEG.length]),
      Buffer.from([0, 3]),
      Buffer.from("f-1"),
      JPEG,
    ]),
  );
  assert.deepEqual(decodeTagged(encodeTagged("t-9", Buffer.from([1, 2]))), {
    tag: "t-9",
    payload: Buffer.from([1, 2]),
  });
  assert.equal(decodeTagged(Buffer.from([0])), null, "too short");
  assert.equal(decodeTagged(Buffer.from([0, 0, 1])), null, "empty tag");
  assert.equal(decodeTagged(Buffer.from([0, 5, 1])), null, "tag longer than the body");
  assert.equal(decodeTagged(Buffer.from([0, 1, 0xff])), null, "tag is not UTF-8");
  assert.throws(() => encodeTagged("", Buffer.alloc(0)), RangeError);
  assert.throws(
    () => new RecordReader().push(Buffer.from([3, 0xff, 0xff, 0xff, 0xff])),
    RangeError,
  );
});

test("the reader reassembles records split and joined anywhere", () => {
  const stream = Buffer.concat([
    speech("t-1", Buffer.from([1, 0, 2, 0])),
    speech("t-2", Buffer.from([3, 0])),
    encodeRecord(RECORD.AUDIO_OUT, Buffer.alloc(0)),
  ]);
  for (const size of [1, 2, 3, 7, stream.length]) {
    const reader = new RecordReader();
    const records = [];
    for (let i = 0; i < stream.length; i += size)
      records.push(...reader.push(stream.subarray(i, i + size)));
    assert.deepEqual(
      records.map((r) => [r.kind, r.body.length]),
      [
        [3, 2 + 3 + 4],
        [3, 2 + 3 + 2],
        [3, 0],
      ],
      `chunks of ${size}`,
    );
  }
});

test("HELLO with the token goes first, then mic audio and frames byte for byte", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  assert.equal(c.connected, true);
  const pcm = Buffer.alloc(3200, 1);
  assert.equal(c.sendAudio(pcm), true);
  assert.equal(c.sendFrame("f-1", JPEG), true);
  await until(() => state.received.length === 3, 5000, "three records");
  assert.deepEqual(
    Buffer.concat(state.raw),
    Buffer.concat([
      encodeRecord(RECORD.HELLO, Buffer.from(TOKEN, "utf8")),
      encodeRecord(RECORD.AUDIO_IN, pcm),
      encodeRecord(RECORD.FRAME, encodeTagged("f-1", JPEG)),
    ]),
  );
  assert.ok(!seen.logs.join("\n").includes(TOKEN), "token in a log line");
});

test("bad mic audio and bad frames are refused before anything is sent", async () => {
  const { port, state } = await fakeServer();
  const { c } = client(port);
  assert.equal(c.sendAudio(Buffer.alloc(640)), false, "not connected yet");
  assert.equal(c.sendFrame("f-0", JPEG), false, "not connected yet");
  await c.connect();
  assert.equal(c.sendAudio(Buffer.alloc(0)), false, "empty");
  assert.equal(c.sendAudio(Buffer.alloc(641)), false, "odd byte count is not 16-bit PCM");
  assert.equal(c.sendAudio("not a buffer"), false);
  assert.equal(c.sendFrame("", JPEG), false, "empty frame ID");
  assert.equal(c.sendFrame("f-1", Buffer.from("not a jpeg")), false);
  assert.equal(c.sendFrame("x".repeat(0x10000), JPEG), false, "frame ID too long");
  assert.equal(c.sendFrame("f-2", Buffer.concat([JPEG, Buffer.alloc(MAX_BODY)])), false, "too big");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(
    state.received.map((r) => r.kind),
    [RECORD.HELLO],
  );
});

test("mic audio is dropped, not queued, past 64 KiB waiting; a big frame does not count", async () => {
  const { port } = await fakeServer();
  const { c } = client(port);
  await c.connect();
  // A frame far larger than the audio limit is in flight; audio still goes.
  assert.equal(c.sendFrame("f-big", Buffer.concat([JPEG, Buffer.alloc(512 * 1024)])), true);
  assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
  // Fill the audio allowance in one call stack, before any write completes.
  let sent = 1;
  while (c.sendAudio(Buffer.alloc(3200))) sent++;
  assert.equal(sent, Math.floor((64 * 1024) / (3200 + 5)));
  assert.equal(c.dropped.micAudio, 1);
  // Once written, the allowance is free again.
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
});

test("a frame is dropped, not queued, while the previous one is still being written", async () => {
  const { port, state } = await fakeServer();
  const { c } = client(port);
  await c.connect();
  assert.equal(c.sendFrame("f-1", JPEG), true);
  assert.equal(c.sendFrame("f-2", JPEG), false);
  assert.equal(c.dropped.frames, 1);
  await until(() => state.received.length === 2, 5000, "first frame");
  await new Promise((r) => setTimeout(r, 20)); // the write callback runs
  assert.equal(c.sendFrame("f-3", JPEG), true);
  await until(() => state.received.length === 3, 5000, "third frame");
  assert.deepEqual(
    state.received.slice(1).map((r) => decodeTagged(r.body).tag),
    ["f-1", "f-3"],
  );
});

test("speech plays only for a playable task; a stopped task's audio is dropped", async () => {
  const { port, state } = await fakeServer();
  const { c, seen, playable } = client(port, { playable: ["t-2"] });
  await c.connect();
  await until(() => state.socket, 5000, "server socket");
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);
  // t-1 was stopped; t-2 is active. Split the stream oddly to cross record edges.
  const stream = Buffer.concat([speech("t-1", pcm), speech("t-2", pcm), speech("t-1", pcm)]);
  state.socket.write(stream.subarray(0, 4));
  state.socket.write(stream.subarray(4, 17));
  state.socket.write(stream.subarray(17));
  await until(() => c.dropped.staleAudio === 2, 5000, "stale audio dropped");
  assert.deepEqual(seen.audio, [["t-2", pcm]]);

  // Stop: the task is unplayable from the next chunk on.
  playable.delete("t-2");
  state.socket.write(speech("t-2", pcm));
  await until(() => c.dropped.staleAudio === 3, 5000, "audio after Stop dropped");
  assert.equal(seen.audio.length, 1);

  // A speech chunk that is not whole 16-bit samples is dropped, not played.
  playable.add("t-3");
  state.socket.write(speech("t-3", Buffer.from([1, 2, 3])));
  await until(() => c.dropped.badAudio === 1, 5000, "odd PCM dropped");
  assert.equal(seen.audio.length, 1);
  assert.equal(seen.lost, 0);
});

test("the worker closing the channel is reported once; our own close is not", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  await until(() => state.socket, 5000, "server socket");
  state.socket.destroy();
  await until(() => seen.lost === 1, 5000, "lost");
  assert.equal(c.connected, false);
  assert.equal(c.sendAudio(Buffer.alloc(640)), false);

  const second = client(port);
  await second.c.connect();
  second.c.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(second.seen.lost, 0);
  assert.equal(seen.lost, 1);
});

for (const [name, bytes] of [
  ["a record kind only the desktop sends", encodeRecord(RECORD.FRAME, encodeTagged("f", JPEG))],
  ["a record over the size limit", Buffer.from([3, 0x01, 0x00, 0x00, 0x01])],
  ["speech with a broken task tag", encodeRecord(RECORD.AUDIO_OUT, Buffer.from([0, 9, 1]))],
]) {
  test(`${name} from the worker closes the channel and reports it`, async () => {
    const { port, state } = await fakeServer();
    const { c, seen } = client(port);
    await c.connect();
    await until(() => state.socket, 5000, "server socket");
    state.socket.write(bytes);
    await until(() => seen.lost === 1, 5000, "lost");
    assert.equal(c.connected, false);
    assert.equal(seen.audio.length, 0);
    assert.ok(!seen.logs.join("\n").includes(TOKEN));
  });
}

test("connect rejects when nothing listens, and the error names no token", async () => {
  const { port } = await fakeServer();
  const { c: closed } = client(port);
  closed.close();
  await assert.rejects(closed.connect(), /already used/);

  // A port that was free a moment ago: nothing listens there now.
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const freePort = probe.address().port;
  await new Promise((r) => probe.close(r));
  const { c, seen } = client(freePort);
  const err = await c.connect().catch((e) => e);
  assert.match(err.message, /could not connect/);
  assert.ok(!err.message.includes(TOKEN));
  assert.equal(seen.lost, 0);
  assert.ok(!seen.logs.join("\n").includes(TOKEN));

  await assert.rejects(client(0).c.connect(), /port/);
  const noToken = new MediaClient({ port, token: "", canPlay: () => true, events: {} });
  await assert.rejects(noToken.connect(), /token/);
});

// The acceptance test for #10: the real worker on its fake session, with
// WorkerBridge and MediaClient wired as main wires them.
const real = workerCommand(repo, {
  ...process.env,
  BITBOT_SESSION: "fake",
  BITBOT_FAKE_SCRIPT: join(repo, "tests/fixtures/live/diagram-flow.json"),
});
const pythonOk =
  spawnSync(real.command, ["-c", "import bitbot_worker, jsonschema"], { cwd: real.cwd }).status ===
  0;

test(
  "the Python worker gets a frame and sends tagged speech; nothing reaches the renderer with the token",
  { skip: !pythonOk && "Python worker not importable" },
  async () => {
    const renderer = []; // everything main would send to the renderer
    const logs = [];
    const audio = [];
    let mediaInfo = null;
    let media = null;
    let lost = 0;
    const bridge = new WorkerBridge({
      ...real,
      env: workerEnv(),
      contracts,
      shutdownTimeoutMs: 3000,
      events: {
        state: (s) => renderer.push(["state", s]),
        transcript: (e) => renderer.push(["transcript", e]),
        speech: (e) => renderer.push(["speech", e]),
        diagram: (e) => renderer.push(["diagram", e]),
        error: (e) => renderer.push(["error", e]),
        media: (info) => {
          mediaInfo = info;
          media = new MediaClient({
            ...info,
            canPlay: (taskId) => bridge.canPlay(taskId),
            events: {
              audio: (taskId, pcm) => audio.push([taskId, pcm.length]),
              // As main does: the worker closes the channel when it exits.
              lost: () => {
                lost++;
                bridge.mediaLost();
              },
              log: (line) => logs.push(line),
            },
          });
        },
        log: (line) => logs.push(line),
      },
    });
    cleanups.push(() => bridge.shutdown().catch(() => {}));
    cleanups.push(() => media?.close());
    bridge.start();
    await until(() => bridge.state === "listening", 15000, "ready");
    assert.ok(media, "ready carried the media channel");
    await media.connect();

    const frame = {
      frame_id: "f-desktop-1",
      captured_at_ms: 1250,
      displays: [
        { display_id: "main", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scale_factor: 1 },
        {
          display_id: "left",
          bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
          scale_factor: 1.5,
        },
      ],
    };
    assert.equal(
      bridge.sendFrame(frame, () => media.sendFrame(frame.frame_id, JPEG)),
      true,
    );
    await new Promise((r) => setTimeout(r, 500)); // the frame and the request travel on different pipes
    bridge.sendText("Mic se model tak ka flow draw karo");
    await until(
      () => renderer.some(([k]) => k === "diagram") && bridge.state === "listening",
      15000,
      "diagram",
    );
    const diagram = renderer.find(([k]) => k === "diagram")[1];
    assert.equal(diagram.basedOnFrameId, "f-desktop-1");

    const taskId = bridge.sendText("say hello");
    await until(() => audio.length === 2, 15000, "two speech chunks");
    assert.deepEqual(audio, [
      [taskId, 4800],
      [taskId, 4800],
    ]);

    // Stop the next reply before its speech arrives: none of it may play.
    const late = bridge.sendText("late audio");
    bridge.stopTask();
    assert.equal(bridge.canPlay(late), false);
    assert.equal(bridge.canPlay(taskId), false, "Stop also silences the finished task");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(audio.length, 2);

    assert.equal(lost, 0);
    await bridge.shutdown();
    media.close();
    assert.equal(bridge.state, "idle");
    assert.ok(!renderer.some(([k]) => k === "error"), "the exit at shutdown is not an error");
    const everything = JSON.stringify(renderer) + logs.join("\n");
    assert.ok(!everything.includes(mediaInfo.token), "the media token leaked");
  },
);
