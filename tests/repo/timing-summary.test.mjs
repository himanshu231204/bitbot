import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTimingSummary, summarizeTimingLines } from "../../scripts/timing-summary.mjs";

const metaLine = JSON.stringify({
  kind: "meta",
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
  started_at_iso: "2026-12-17T12:00:00.000Z",
});

const ev = (fields) => JSON.stringify({ kind: "event", ...fields });

test("omits incomplete spans and keeps desktop/worker domains isolated", () => {
  const lines = [
    metaLine,
    // Desktop frame capture -> frame sent (3 complete spans: 10, 20, 30 ms; 1 incomplete f-4)
    ev({ domain: "desktop", ts_ms: 1000, stage: "frame_capture", frame_id: "f-1" }),
    ev({ domain: "desktop", ts_ms: 1010, stage: "frame_sent", frame_id: "f-1" }),
    ev({ domain: "desktop", ts_ms: 2000, stage: "frame_capture", frame_id: "f-2" }),
    ev({ domain: "desktop", ts_ms: 2020, stage: "frame_sent", frame_id: "f-2" }),
    ev({ domain: "desktop", ts_ms: 3000, stage: "frame_capture", frame_id: "f-3" }),
    ev({ domain: "desktop", ts_ms: 3030, stage: "frame_sent", frame_id: "f-3" }),
    ev({ domain: "desktop", ts_ms: 4000, stage: "frame_capture", frame_id: "f-4" }),

    // Desktop task spans:
    // t-1 complete request_sent -> proposal_shown (150ms) and speech_end -> proposal_shown (100ms)
    // t-2 interrupted before proposal_shown and before playback_silenced (must NOT count as 0)
    // t-3 has worker speech_end only, desktop proposal_shown only -> must NOT mix domains!
    ev({ domain: "desktop", ts_ms: 100, stage: "request_sent", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 150, stage: "speech_end", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 250, stage: "proposal_shown", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 300, stage: "stop_detected", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 340, stage: "playback_silenced", task_id: "t-1" }),

    ev({ domain: "desktop", ts_ms: 500, stage: "request_sent", task_id: "t-2" }),
    ev({ domain: "desktop", ts_ms: 600, stage: "stop_detected", task_id: "t-2" }),

    ev({ domain: "worker", ts_ms: 50000, stage: "speech_end", task_id: "t-3" }),
    ev({ domain: "desktop", ts_ms: 700, stage: "proposal_shown", task_id: "t-3" }),

    // Worker spans (independent monotonic clock starting at 50000):
    ev({ domain: "worker", ts_ms: 50010, stage: "frame_arrived", frame_id: "f-1" }),
    ev({
      domain: "worker",
      ts_ms: 50025,
      stage: "provider_send",
      frame_id: "f-1",
      media: "frame",
      queue_depth: 1,
      dropped_frames: 0,
      dropped_audio: 0,
    }),
    ev({ domain: "worker", ts_ms: 51010, stage: "frame_arrived", frame_id: "f-2" }),
    ev({
      domain: "worker",
      ts_ms: 51045,
      stage: "provider_send",
      frame_id: "f-2",
      media: "frame",
      queue_depth: 4,
      dropped_frames: 1,
      dropped_audio: 2,
    }),
    // f-3 arrived in worker, never sent
    ev({ domain: "worker", ts_ms: 52010, stage: "frame_arrived", frame_id: "f-3" }),

    // Worker t-1 completes all stages; t-2 lacks first_audio and first_tool_call
    ev({ domain: "worker", ts_ms: 50100, stage: "turn_start", task_id: "t-1" }),
    ev({ domain: "worker", ts_ms: 50140, stage: "speech_end", task_id: "t-1" }),
    ev({ domain: "worker", ts_ms: 50220, stage: "first_response", task_id: "t-1" }),
    ev({ domain: "worker", ts_ms: 50260, stage: "first_audio", task_id: "t-1" }),
    ev({ domain: "worker", ts_ms: 50300, stage: "first_tool_call", task_id: "t-1" }),

    ev({ domain: "worker", ts_ms: 50500, stage: "turn_start", task_id: "t-2" }),
    ev({ domain: "worker", ts_ms: 50650, stage: "first_response", task_id: "t-2" }),

    // Reconnect spans: one completed (80ms), one incomplete at end
    ev({ domain: "worker", ts_ms: 53000, stage: "reconnect_start", task_id: null }),
    ev({ domain: "worker", ts_ms: 53080, stage: "reconnect_done", task_id: null }),
    ev({ domain: "worker", ts_ms: 54000, stage: "reconnect_start", task_id: null }),
  ];

  const summary = summarizeTimingLines(lines);

  assert.equal(summary.meta.network, "wifi");
  assert.equal(summary.meta.provider.session, "gemini_live");

  // Desktop spans
  assert.deepEqual(summary.desktop["frame_capture -> frame_sent"], {
    n: 3,
    p50Ms: 20,
    p95Ms: 30,
  });
  assert.deepEqual(summary.desktop["request_sent -> proposal_shown"], {
    n: 1,
    p50Ms: 150,
    p95Ms: 150,
  });
  assert.deepEqual(summary.desktop["speech_end -> proposal_shown"], {
    n: 1,
    p50Ms: 100,
    p95Ms: 100,
  });
  assert.deepEqual(summary.desktop["stop_detected -> playback_silenced"], {
    n: 1,
    p50Ms: 40,
    p95Ms: 40,
  });

  // Worker spans
  assert.deepEqual(summary.worker["frame_arrived -> provider_send"], {
    n: 2,
    p50Ms: 15,
    p95Ms: 35,
  });
  assert.deepEqual(summary.worker["turn_start -> first_response"], {
    n: 2,
    p50Ms: 120,
    p95Ms: 150,
  });
  assert.deepEqual(summary.worker["turn_start -> first_audio"], {
    n: 1,
    p50Ms: 160,
    p95Ms: 160,
  });
  assert.deepEqual(summary.worker["turn_start -> first_tool_call"], {
    n: 1,
    p50Ms: 200,
    p95Ms: 200,
  });
  assert.deepEqual(summary.worker["speech_end -> first_audio"], {
    n: 1,
    p50Ms: 120,
    p95Ms: 120,
  });
  assert.deepEqual(summary.worker["reconnect_start -> reconnect_done"], {
    n: 1,
    p50Ms: 80,
    p95Ms: 80,
  });
});

test("computes capture vs provider FPS, max queue_depth, and drop counters", () => {
  const lines = [
    metaLine,
    // 4 captures at 0, 1000, 2000, 3000 ms => 1.0 FPS
    ev({ domain: "desktop", ts_ms: 1000, stage: "frame_capture", frame_id: "f-1" }),
    ev({ domain: "desktop", ts_ms: 2000, stage: "frame_capture", frame_id: "f-2" }),
    ev({ domain: "desktop", ts_ms: 3000, stage: "frame_capture", frame_id: "f-3" }),
    ev({ domain: "desktop", ts_ms: 4000, stage: "frame_capture", frame_id: "f-4" }),
    // Desktop audio drop counter rises cumulatively 1 -> 3 (max in desktop = 3)
    ev({
      domain: "desktop",
      ts_ms: 1200,
      stage: "audio_dropped",
      queue_depth: 5,
      dropped_audio: 1,
    }),
    ev({
      domain: "desktop",
      ts_ms: 2200,
      stage: "audio_dropped",
      queue_depth: 8,
      dropped_audio: 3,
    }),
    // Desktop frame drop counter rises cumulatively 1 -> 3 (max in desktop = 3)
    ev({
      domain: "desktop",
      ts_ms: 1500,
      stage: "frame_dropped",
      media: "frame",
      queue_depth: 1,
      dropped_frames: 1,
    }),
    ev({
      domain: "desktop",
      ts_ms: 2500,
      stage: "frame_dropped",
      media: "frame",
      queue_depth: 1,
      dropped_frames: 3,
    }),
    // Provider sends 3 frames over 4000 ms (at 1050, 3050, 5050) => 2 intervals / 4s = 0.5 FPS
    // Also a non-frame provider_send (media: "audio") which must not inflate frame send FPS
    ev({
      domain: "worker",
      ts_ms: 1050,
      stage: "provider_send",
      frame_id: "f-1",
      media: "frame",
      queue_depth: 2,
      dropped_frames: 0,
      dropped_audio: 1,
    }),
    ev({
      domain: "worker",
      ts_ms: 2000,
      stage: "provider_send",
      media: "audio",
      queue_depth: 10,
      dropped_audio: 4,
    }),
    ev({
      domain: "worker",
      ts_ms: 3050,
      stage: "provider_send",
      frame_id: "f-3",
      media: "frame",
      queue_depth: 6,
      dropped_frames: 1,
      dropped_audio: 4,
    }),
    ev({
      domain: "worker",
      ts_ms: 5050,
      stage: "provider_send",
      frame_id: "f-4",
      media: "frame",
      queue_depth: 3,
      dropped_frames: 2,
      dropped_audio: 4,
    }),
  ];

  const summary = summarizeTimingLines(lines);
  assert.equal(summary.cadence.localCaptureFrames, 4);
  assert.equal(summary.cadence.providerSendFrames, 3);
  assert.equal(summary.cadence.localCaptureFps, 1);
  assert.equal(summary.cadence.providerSendFps, 0.5);
  assert.equal(summary.queues.maxQueueDepth, 10);
  assert.equal(summary.queues.droppedAudio, 7); // 3 desktop + 4 worker
  assert.equal(summary.queues.droppedFrames, 5); // 3 desktop + 2 worker
  assert.deepEqual(summary.queues.droppedAudioByDomain, { desktop: 3, worker: 4 });
  assert.deepEqual(summary.queues.droppedFramesByDomain, { desktop: 3, worker: 2 });
});

test("handles 0-frame, 1-frame, blank, and malformed lines without NaN or Infinity", () => {
  const empty = summarizeTimingLines(["", "   ", "{bad json"]);
  assert.equal(empty.meta, null);
  assert.equal(empty.cadence.localCaptureFps, null);
  assert.equal(empty.cadence.providerSendFps, null);
  assert.equal(empty.queues.maxQueueDepth, 0);
  assert.equal(empty.queues.droppedAudio, 0);
  assert.equal(empty.queues.droppedFrames, 0);
  for (const stats of [...Object.values(empty.desktop), ...Object.values(empty.worker)]) {
    assert.deepEqual(stats, { n: 0, p50Ms: null, p95Ms: null });
  }

  const oneFrame = summarizeTimingLines([
    metaLine,
    ev({ domain: "desktop", ts_ms: 1000, stage: "frame_capture", frame_id: "f-1" }),
    ev({ domain: "worker", ts_ms: 5000, stage: "provider_send", frame_id: "f-1", media: "frame" }),
  ]);
  assert.equal(oneFrame.cadence.localCaptureFrames, 1);
  assert.equal(oneFrame.cadence.providerSendFrames, 1);
  assert.equal(oneFrame.cadence.localCaptureFps, null);
  assert.equal(oneFrame.cadence.providerSendFps, null);

  const formatted = formatTimingSummary(oneFrame);
  assert.equal(formatted.includes("NaN"), false);
  assert.equal(formatted.includes("Infinity"), false);
  assert.match(formatted, /local capture FPS: n\/a/);
  assert.match(formatted, /provider send FPS: n\/a/);
});

test("barge-in is reported from its detection and from the user's first sound", () => {
  const { desktop } = summarizeTimingLines([
    metaLine,
    ev({ domain: "desktop", ts_ms: 1000, stage: "speech_start", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 1280, stage: "barge_in", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 1300, stage: "playback_silenced", task_id: "t-1" }),
  ]);
  assert.equal(desktop["barge_in -> playback_silenced"].p50Ms, 20);
  assert.equal(desktop["speech_start -> playback_silenced"].p50Ms, 300);
});

test("the local fast path is reported from speech end, leaving out early dispatches", () => {
  const { desktop } = summarizeTimingLines([
    metaLine,
    ev({ domain: "desktop", ts_ms: 1000, stage: "speech_end", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 1700, stage: "fast_dispatch", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 5000, stage: "fast_dispatch", task_id: "t-2" }),
  ]);
  assert.deepEqual(desktop["speech_end -> fast_dispatch"], { n: 1, p50Ms: 700, p95Ms: 700 });
});

test("a log with several runs never pairs stages across them, and names every route", () => {
  const meta = (session) =>
    JSON.stringify({ kind: "meta", network: "none", provider: { session } });
  const summary = summarizeTimingLines([
    meta("fake"),
    ev({ domain: "desktop", ts_ms: 100, stage: "stop_detected", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 1000, stage: "frame_capture", frame_id: "a" }),
    ev({ domain: "desktop", ts_ms: 2000, stage: "frame_capture", frame_id: "b" }),
    // Restarted app: task IDs and the monotonic clock start again.
    meta("ollama"),
    ev({ domain: "desktop", ts_ms: 9000, stage: "playback_silenced", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 9100, stage: "request_sent", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 9150, stage: "proposal_shown", task_id: "t-1" }),
    ev({ domain: "desktop", ts_ms: 90000, stage: "frame_capture", frame_id: "c" }),
    ev({ domain: "desktop", ts_ms: 91000, stage: "frame_capture", frame_id: "d" }),
  ]);
  assert.equal(summary.desktop["stop_detected -> playback_silenced"].n, 0);
  assert.equal(summary.desktop["request_sent -> proposal_shown"].n, 1);
  assert.equal(summary.cadence.localCaptureFps, 1);
  assert.match(formatTimingSummary(summary), /Provider: mixed \(fake, ollama\)/);
});
