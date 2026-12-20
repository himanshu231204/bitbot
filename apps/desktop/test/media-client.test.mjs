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
  MAX_QUEUED_AUDIO_BYTES,
} = require(join(app, "dist/main/session/media-client.js"));
const { WorkerBridge } = require(join(app, "dist/main/session/worker-bridge.js"));
const { workerCommand, workerEnv } = require(join(app, "dist/main/session/worker-config.js"));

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
  const seen = { audio: [], lost: 0, logs: [], drops: [] };
  const playable = new Set(options.playable ?? ["t-1"]);
  const c = new MediaClient({
    port,
    token: TOKEN,
    canPlay: (taskId) => playable.has(taskId),
    events: {
      audio: (taskId, pcm) => seen.audio.push([taskId, Buffer.from(pcm)]),
      lost: () => seen.lost++,
      drop: (info) => seen.drops.push(info),
      log: (line) => seen.logs.push(line),
    },
    ...(options.maxQueuedAudioBytes !== undefined
      ? { maxQueuedAudioBytes: options.maxQueuedAudioBytes }
      : {}),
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

test("mic audio drops oldest queued chunks past MAX_QUEUED_AUDIO_BYTES; a big frame does not count", async () => {
  const { port } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  assert.equal(MAX_QUEUED_AUDIO_BYTES, 32 * 1024);
  // A frame far larger than the audio limit is in flight; audio still goes.
  assert.equal(c.sendFrame("f-big", Buffer.concat([JPEG, Buffer.alloc(512 * 1024)])), true);
  // First chunk starts writing immediately; subsequent chunks queue behind it.
  assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
  const fit = Math.floor(MAX_QUEUED_AUDIO_BYTES / (3200 + 5));
  for (let i = 0; i < fit; i++) {
    assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
  }
  assert.equal(c.audioQueueLength, fit);
  assert.equal(c.dropped.micAudio, 0);
  // Pushing past MAX_QUEUED_AUDIO_BYTES shifts the oldest queued chunk.
  assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
  assert.equal(c.audioQueueLength, fit);
  assert.equal(c.dropped.micAudio, 1);
  assert.deepEqual(seen.drops, [
    { kind: "audio", reason: "backpressure", count: 1, queueDepth: fit },
  ]);
  // Once written, the queue drains and new chunks send cleanly.
  await until(() => c.audioQueueLength === 0, 5000, "audio queue drained");
  assert.equal(c.sendAudio(Buffer.alloc(3200)), true);
});

test("audio queue drops oldest queued chunks under backpressure and reports discontinuity", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port, { maxQueuedAudioBytes: 6400 });
  await c.connect();
  const chunk = (tag) => Buffer.alloc(1600, tag); // 1605 bytes per record; 3 fit in 6400 B

  // Chunk 0 writes immediately; chunks 1..5 queue behind the in-flight write.
  assert.equal(c.sendAudio(chunk(0)), true);
  for (let i = 1; i <= 5; i++) {
    assert.equal(c.sendAudio(chunk(i)), true);
  }
  assert.equal(c.audioQueueLength, 3);
  assert.equal(c.dropped.micAudio, 2);
  assert.deepEqual(seen.drops, [
    { kind: "audio", reason: "backpressure", count: 1, queueDepth: 3 },
    { kind: "audio", reason: "backpressure", count: 1, queueDepth: 3 },
  ]);

  await until(() => state.received.length === 5, 5000, "HELLO + 4 surviving audio chunks");
  assert.deepEqual(
    state.received.slice(1).map((r) => r.body[0]),
    [0, 3, 4, 5],
  );
});

test("clearAudioQueue drops unsent queued audio on mute before it reaches the socket", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  const chunk = (tag) => Buffer.alloc(1600, tag);

  assert.equal(c.sendAudio(chunk(1)), true);
  assert.equal(c.sendAudio(chunk(2)), true);
  assert.equal(c.sendAudio(chunk(3)), true);
  assert.equal(c.sendAudio(chunk(4)), true);
  assert.equal(c.audioQueueLength, 3);

  assert.equal(c.clearAudioQueue(), 3);
  assert.equal(c.audioQueueLength, 0);
  assert.equal(c.clearAudioQueue(), 0);
  assert.equal(c.dropped.micAudio, 3);
  assert.deepEqual(seen.drops, [{ kind: "audio", reason: "mute", count: 3, queueDepth: 0 }]);

  await until(() => state.received.length === 2, 5000, "HELLO + in-flight chunk");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(
    state.received.slice(1).map((r) => r.body[0]),
    [1],
  );
});

test("a superseded pending frame is dropped while an earlier frame is in flight", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  assert.equal(c.sendFrame("f-1", JPEG), true);
  assert.equal(c.sendFrame("f-2", JPEG), true);
  assert.equal(c.dropped.frames, 0);
  assert.equal(c.sendFrame("f-3", JPEG), true);
  assert.equal(c.dropped.frames, 1);
  assert.deepEqual(seen.drops, [
    { kind: "frame", reason: "backpressure", count: 1, queueDepth: 1 },
  ]);
  await until(() => state.received.length === 3, 5000, "first and newest frames");
  assert.deepEqual(
    state.received.slice(1).map((r) => decodeTagged(r.body).tag),
    ["f-1", "f-3"],
  );
});

test("pendingFrame keeps only the newest JPEG under slow socket and clearPendingFrame discards it", async () => {
  const { port, state } = await fakeServer();
  const { c, seen } = client(port);
  await c.connect();
  const frameBytes = (marker) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, marker, 0xff, 0xd9]);

  // f-1 is in flight, f-2 enters 1-slot pendingFrame, f-3 replaces f-2.
  assert.equal(c.sendFrame("f-1", frameBytes(1)), true);
  assert.equal(c.sendFrame("f-2", frameBytes(2)), true);
  assert.equal(c.sendFrame("f-3", frameBytes(3)), true);
  assert.equal(c.dropped.frames, 1);
  assert.deepEqual(seen.drops, [
    { kind: "frame", reason: "backpressure", count: 1, queueDepth: 1 },
  ]);
  await until(() => state.received.length === 3, 5000, "f-1 and f-3 received");
  await new Promise((r) => setTimeout(r, 20)); // allow f-3 write callback to clear frameInFlight
  assert.deepEqual(
    state.received.slice(1).map((r) => {
      const decoded = decodeTagged(r.body);
      return [decoded.tag, decoded.payload[5]];
    }),
    [
      ["f-1", 1],
      ["f-3", 3],
    ],
  );

  // Repeat with clearPendingFrame() while in flight: cleared pending frame must not reach server.
  assert.equal(c.sendFrame("f-4", frameBytes(4)), true);
  assert.equal(c.sendFrame("f-5", frameBytes(5)), true);
  assert.equal(c.clearPendingFrame(), true);
  assert.equal(c.clearPendingFrame(), false);
  assert.equal(c.dropped.frames, 2);
  assert.deepEqual(seen.drops[1], { kind: "frame", reason: "pause", count: 1, queueDepth: 0 });
  await until(() => state.received.length === 4, 5000, "only f-4 received");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(
    state.received.slice(1).map((r) => decodeTagged(r.body).tag),
    ["f-1", "f-3", "f-4"],
  );
});

test("close, lose, and oversized audio cap leave queues empty without false mute/pause drops", async () => {
  const { port, state } = await fakeServer();
  const { c: tiny, seen: tinySeen } = client(port, { maxQueuedAudioBytes: 100 });
  await tiny.connect();
  assert.equal(tiny.sendAudio(Buffer.alloc(200)), false);
  assert.equal(tiny.dropped.micAudio, 1);
  assert.deepEqual(tinySeen.drops, [
    { kind: "audio", reason: "backpressure", count: 1, queueDepth: 0 },
  ]);
  // Queue a frame and audio on another client, then close() immediately.
  const { c: closed, seen: closedSeen } = client(port);
  await closed.connect();
  assert.equal(closed.sendAudio(Buffer.alloc(1600)), true);
  assert.equal(closed.sendAudio(Buffer.alloc(1600)), true);
  assert.equal(closed.sendFrame("f-1", JPEG), true);
  assert.equal(closed.sendFrame("f-2", JPEG), true);
  assert.equal(closed.audioQueueLength, 1);
  closed.close();
  assert.equal(closed.audioQueueLength, 0);
  assert.equal(closed.clearAudioQueue(), 0);
  assert.equal(closed.clearPendingFrame(), false);
  assert.deepEqual(closedSeen.drops, []);

  // Same when the worker drops the connection (lose()).
  const { c: broken, seen: brokenSeen } = client(port);
  await broken.connect();
  await until(() => state.connections === 3, 5000, "third socket");
  assert.equal(broken.sendAudio(Buffer.alloc(1600)), true);
  assert.equal(broken.sendAudio(Buffer.alloc(1600)), true);
  assert.equal(broken.sendFrame("f-3", JPEG), true);
  assert.equal(broken.sendFrame("f-4", JPEG), true);
  state.socket.destroy();
  await until(() => brokenSeen.lost === 1, 5000, "lost callback");
  assert.equal(broken.audioQueueLength, 0);
  assert.equal(broken.clearAudioQueue(), 0);
  assert.equal(broken.clearPendingFrame(), false);
  assert.deepEqual(brokenSeen.drops, []);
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
