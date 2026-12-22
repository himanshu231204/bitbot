// Opt-in monotonic timing logger: disabled by default, strict privacy allowlist when enabled.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { TimingLog } = require(join(app, "dist/main/timing-log.js"));

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempFile(name = "timing.jsonl") {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-timing-log-"));
  tempDirs.push(dir);
  return join(dir, name);
}

const baseMeta = {
  machine: {
    platform: "win32",
    release: "10.0.26100",
    arch: "x64",
    cpus: 8,
    node: "22.13.0",
    electron: "45.7.0",
  },
  network: "wifi",
  provider: {
    session: "gemini_live",
    model: "gemini-2.5-flash",
  },
};

test("when path is undefined or blank, TimingLog is disabled and writes nothing", () => {
  const unset = new TimingLog(undefined, baseMeta);
  assert.equal(unset.enabled, false);
  unset.record({
    domain: "desktop",
    tsMs: 12.5,
    stage: "frame_capture",
    frameId: "f-1",
  });
  unset.close();

  const blank = new TimingLog("   ", baseMeta);
  assert.equal(blank.enabled, false);
  blank.record({
    domain: "desktop",
    tsMs: 20,
    stage: "request_sent",
    taskId: "t-1",
  });
  blank.close();
});

test("writes sanitized meta and allowlisted event lines without private extras", () => {
  const filePath = makeTempFile("nested/session.jsonl");
  const unsafeMeta = {
    ...baseMeta,
    hostname: "SECRET-LAPTOP",
    username: "alice",
    path: "C:\\Users\\alice\\private",
    apiKey: "test-canary-api-key",
    machine: {
      ...baseMeta.machine,
      hostname: "SECRET-LAPTOP",
      username: "alice",
      homedir: "C:\\Users\\alice",
    },
    provider: {
      ...baseMeta.provider,
      token: "canary-provider-token",
    },
  };

  const log = new TimingLog(filePath, unsafeMeta);
  assert.equal(log.enabled, true);

  log.record({
    domain: "desktop",
    tsMs: 100.123456,
    stage: "frame_capture",
    frameId: "f-1",
    media: "frame",
    queueDepth: 2,
    droppedAudio: 0,
    droppedFrames: 1,
    text: "CANARY_TRANSCRIPT_SHOULD_NOT_LEAK",
    pcm: "CANARY_PCM_BYTES",
    jpeg: "CANARY_JPEG_BYTES",
    token: "CANARY_TOKEN_VALUE",
    path: "C:\\Users\\alice\\screenshot.jpg",
  });

  log.record({
    domain: "worker",
    tsMs: 5000.5,
    stage: "turn_start",
    taskId: "t-1",
    frameId: null,
    media: "text",
    queueDepth: 1,
    droppedAudio: 3,
    droppedFrames: 2,
    transcript: "private user utterance",
  });

  log.record({
    domain: "desktop",
    tsMs: 250,
    stage: "audio_dropped",
    media: "audio",
    queueDepth: 4,
    droppedAudio: 2,
  });

  log.record({
    domain: "desktop",
    tsMs: 300,
    stage: "frame_dropped",
    media: "frame",
    queueDepth: 1,
    droppedFrames: 3,
  });

  // Invalid events must be dropped silently.
  log.record({ domain: "desktop", tsMs: -5, stage: "frame_capture", frameId: "bad-neg" });
  log.record({ domain: "desktop", tsMs: Number.NaN, stage: "frame_capture", frameId: "bad-nan" });
  log.record({ domain: "desktop", tsMs: Number.POSITIVE_INFINITY, stage: "frame_capture" });
  log.record({ domain: "desktop", tsMs: 150, stage: "not_a_real_stage" });
  log.record({ domain: "renderer", tsMs: 150, stage: "frame_capture" });

  log.close();
  // Recording after close is a no-op; closing twice is safe.
  log.record({ domain: "desktop", tsMs: 200, stage: "request_sent", taskId: "t-after-close" });
  log.close();

  const raw = readFileSync(filePath, "utf8");
  for (const forbidden of [
    "SECRET-LAPTOP",
    "alice",
    "test-canary-api-key",
    "canary-provider-token",
    "CANARY_TRANSCRIPT_SHOULD_NOT_LEAK",
    "CANARY_PCM_BYTES",
    "CANARY_JPEG_BYTES",
    "CANARY_TOKEN_VALUE",
    "screenshot.jpg",
    "private user utterance",
    "bad-neg",
    "bad-nan",
    "not_a_real_stage",
    "t-after-close",
  ]) {
    assert.equal(
      raw.includes(forbidden),
      false,
      `unexpected private/invalid content: ${forbidden}`,
    );
  }

  const lines = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 5);

  const [metaLine, ev1, ev2, ev3, ev4] = lines;
  assert.equal(metaLine.kind, "meta");
  assert.deepEqual(Object.keys(metaLine).sort(), [
    "kind",
    "machine",
    "network",
    "provider",
    "started_at_iso",
  ]);
  assert.deepEqual(metaLine.machine, baseMeta.machine);
  assert.equal(metaLine.network, "wifi");
  assert.deepEqual(metaLine.provider, baseMeta.provider);
  assert.ok(!Number.isNaN(Date.parse(metaLine.started_at_iso)));

  assert.deepEqual(ev1, {
    kind: "event",
    domain: "desktop",
    ts_ms: 100.123,
    stage: "frame_capture",
    frame_id: "f-1",
    media: "frame",
    queue_depth: 2,
    dropped_audio: 0,
    dropped_frames: 1,
  });

  assert.deepEqual(ev2, {
    kind: "event",
    domain: "worker",
    ts_ms: 5000.5,
    stage: "turn_start",
    task_id: "t-1",
    frame_id: null,
    media: "text",
    queue_depth: 1,
    dropped_audio: 3,
    dropped_frames: 2,
  });

  assert.deepEqual(ev3, {
    kind: "event",
    domain: "desktop",
    ts_ms: 250,
    stage: "audio_dropped",
    media: "audio",
    queue_depth: 4,
    dropped_audio: 2,
  });

  assert.deepEqual(ev4, {
    kind: "event",
    domain: "desktop",
    ts_ms: 300,
    stage: "frame_dropped",
    media: "frame",
    queue_depth: 1,
    dropped_frames: 3,
  });
});

test("the click path's stages are recorded", () => {
  const filePath = makeTempFile();
  const log = new TimingLog(filePath, baseMeta);
  const stages = ["screen_observed", "action_proposed", "input_dispatched", "verified_action"];
  stages.forEach((stage, i) => log.record({ domain: "desktop", tsMs: i, stage, taskId: "t-1" }));
  log.close?.();
  const recorded = readFileSync(filePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((r) => r.stage)
    .map((r) => r.stage);
  assert.deepEqual(recorded, stages);
});

test("the voice stages are recorded without any words", () => {
  const filePath = makeTempFile();
  const log = new TimingLog(filePath, baseMeta);
  for (const stage of ["speech_start", "barge_in", "fast_dispatch"])
    log.record({ domain: "desktop", tsMs: 5, stage, taskId: "t-1", media: "audio", text: "ruko" });
  log.close();
  const raw = readFileSync(filePath, "utf8");
  assert.doesNotMatch(raw, /ruko/);
  assert.deepEqual(
    raw
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).stage)
      .filter(Boolean),
    ["speech_start", "barge_in", "fast_dispatch"],
  );
});

test("a change of session writes a new meta line, and ollama is not recorded as fake", () => {
  const filePath = makeTempFile();
  const log = new TimingLog(filePath, baseMeta);
  log.setProvider({ session: "ollama", model: "gemma3:4b" });
  log.setProvider({ session: "ollama", model: "gemma3:4b" });
  log.close();
  const metas = readFileSync(filePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    metas.map((m) => m.provider),
    [baseMeta.provider, { session: "ollama", model: "gemma3:4b" }],
  );
});

test("an id that could carry text is left out of the log", () => {
  const filePath = makeTempFile();
  const log = new TimingLog(filePath, baseMeta);
  log.record({
    domain: "worker",
    tsMs: 1,
    stage: "first_audio",
    taskId: "open the file secret plan",
    frameId: "C:\\Users\\alice",
  });
  log.record({
    domain: "desktop",
    tsMs: 2,
    stage: "frame_capture",
    frameId: "0a1b2c3d-0000-4000-8000-000000000000",
  });
  log.close();
  const raw = readFileSync(filePath, "utf8");
  assert.doesNotMatch(raw, /secret plan|alice/);
  assert.match(raw, /0a1b2c3d-0000-4000-8000-000000000000/);
});
