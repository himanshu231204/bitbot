#!/usr/bin/env node
// Summarize an opt-in BitBot NDJSON timing log (#22, #80).
//
//   node scripts/timing-summary.mjs path/to/timing.jsonl
//
// Computes per-stage n, p50, and p95 strictly within each monotonic clock
// domain (desktop vs worker) and within one meta line's run (a restart reuses
// task IDs and resets the clocks), omits incomplete spans rather than counting
// them as 0, and reports local capture FPS vs provider send FPS plus queue drops.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_SPANS = [
  {
    name: "frame_capture -> frame_sent",
    domain: "desktop",
    startStage: "frame_capture",
    endStage: "frame_sent",
    keyField: "frame_id",
  },
  {
    name: "request_sent -> proposal_shown",
    domain: "desktop",
    startStage: "request_sent",
    endStage: "proposal_shown",
    keyField: "task_id",
  },
  {
    name: "speech_end -> proposal_shown",
    domain: "desktop",
    startStage: "speech_end",
    endStage: "proposal_shown",
    keyField: "task_id",
  },
  {
    name: "stop_detected -> playback_silenced",
    domain: "desktop",
    startStage: "stop_detected",
    endStage: "playback_silenced",
    keyField: "task_id",
  },
  {
    // Commands dispatched while the user was still talking have no speech_end.
    name: "speech_end -> fast_dispatch",
    domain: "desktop",
    startStage: "speech_end",
    endStage: "fast_dispatch",
    keyField: "task_id",
  },
  {
    name: "barge_in -> playback_silenced",
    domain: "desktop",
    startStage: "barge_in",
    endStage: "playback_silenced",
    keyField: "task_id",
  },
  {
    // From the first sound of the user's voice, so it includes the detection time.
    name: "speech_start -> playback_silenced",
    domain: "desktop",
    startStage: "speech_start",
    endStage: "playback_silenced",
    keyField: "task_id",
  },
];

const WORKER_SPANS = [
  {
    name: "frame_arrived -> provider_send",
    domain: "worker",
    startStage: "frame_arrived",
    endStage: "provider_send",
    keyField: "frame_id",
  },
  {
    name: "turn_start -> first_response",
    domain: "worker",
    startStage: "turn_start",
    endStage: "first_response",
    keyField: "task_id",
  },
  {
    name: "turn_start -> first_audio",
    domain: "worker",
    startStage: "turn_start",
    endStage: "first_audio",
    keyField: "task_id",
  },
  {
    name: "turn_start -> first_tool_call",
    domain: "worker",
    startStage: "turn_start",
    endStage: "first_tool_call",
    keyField: "task_id",
  },
  {
    name: "speech_end -> first_audio",
    domain: "worker",
    startStage: "speech_end",
    endStage: "first_audio",
    keyField: "task_id",
  },
  {
    name: "reconnect_start -> reconnect_done",
    domain: "worker",
    startStage: "reconnect_start",
    endStage: "reconnect_done",
    keyField: null,
  },
];

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round3(sorted[idx]);
}

function summarizeDeltas(deltas) {
  if (deltas.length === 0) return { n: 0, p50Ms: null, p95Ms: null };
  const sorted = [...deltas].sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
  };
}

function computeSpanStats(events, span) {
  const domainEvents = events.filter((e) => e.domain === span.domain);
  const deltas = [];

  if (span.keyField === null) {
    let pendingStart = null;
    let run = null;
    for (const e of domainEvents) {
      if (e.run !== run) pendingStart = null;
      run = e.run;
      if (e.stage === span.startStage) {
        pendingStart = e.ts_ms;
      } else if (e.stage === span.endStage && pendingStart !== null) {
        const delta = e.ts_ms - pendingStart;
        if (delta >= 0) deltas.push(delta);
        pendingStart = null;
      }
    }
    return summarizeDeltas(deltas);
  }

  const starts = new Map();
  const completed = new Set();
  for (const e of domainEvents) {
    const id = e[span.keyField];
    if (typeof id !== "string" || id.length === 0) continue;
    const key = `${e.run} ${id}`;
    if (e.stage === span.startStage) {
      if (!starts.has(key)) starts.set(key, e.ts_ms);
    } else if (e.stage === span.endStage) {
      if (starts.has(key) && !completed.has(key)) {
        const delta = e.ts_ms - starts.get(key);
        if (delta >= 0) {
          deltas.push(delta);
          completed.add(key);
        }
      }
    }
  }
  return summarizeDeltas(deltas);
}

/** Frames per second over each run's own span; clocks are not comparable across runs. */
function computeFps(frames) {
  const runs = new Map();
  for (const { run, ts_ms: ts } of frames) {
    const seen = runs.get(run) ?? { min: ts, max: ts, n: 0 };
    runs.set(run, { min: Math.min(seen.min, ts), max: Math.max(seen.max, ts), n: seen.n + 1 });
  }
  let intervals = 0;
  let durationMs = 0;
  for (const { min, max, n } of runs.values()) {
    if (max <= min) continue;
    intervals += n - 1;
    durationMs += max - min;
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
  return round3(intervals / (durationMs / 1000));
}

function nonNegFinite(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function summarizeTimingLines(lines) {
  const input = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  let meta = null;
  let run = 0;
  const sessions = new Set();
  const events = [];

  for (const rawLine of input) {
    const line = typeof rawLine === "string" ? rawLine.trim() : "";
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    if (parsed.kind === "meta") {
      run += 1;
      if (typeof parsed.provider?.session === "string") sessions.add(parsed.provider.session);
      meta = {
        machine: parsed.machine ?? null,
        network: parsed.network ?? null,
        provider: parsed.provider ?? null,
        started_at_iso: parsed.started_at_iso ?? null,
      };
      continue;
    }
    if (
      parsed.kind === "event" &&
      (parsed.domain === "desktop" || parsed.domain === "worker") &&
      typeof parsed.stage === "string" &&
      nonNegFinite(parsed.ts_ms) !== null
    ) {
      events.push({ ...parsed, run });
    }
  }

  const desktop = {};
  for (const span of DESKTOP_SPANS) {
    desktop[span.name] = computeSpanStats(events, span);
  }

  const worker = {};
  for (const span of WORKER_SPANS) {
    worker[span.name] = computeSpanStats(events, span);
  }

  const localCaptureTs = [];
  const providerSendTs = [];
  const maxQueueDepthByDomain = { desktop: 0, worker: 0 };
  const droppedAudioByDomain = { desktop: 0, worker: 0 };
  const droppedFramesByDomain = { desktop: 0, worker: 0 };

  for (const e of events) {
    if (e.domain === "desktop" && e.stage === "frame_capture") {
      localCaptureTs.push(e);
    }
    if (
      e.domain === "worker" &&
      e.stage === "provider_send" &&
      (e.media === "frame" || e.media === undefined)
    ) {
      providerSendTs.push(e);
    }

    const qd = nonNegFinite(e.queue_depth);
    if (qd !== null && qd > maxQueueDepthByDomain[e.domain]) {
      maxQueueDepthByDomain[e.domain] = qd;
    }
    const da = nonNegFinite(e.dropped_audio);
    if (da !== null && da > droppedAudioByDomain[e.domain]) {
      droppedAudioByDomain[e.domain] = da;
    }
    const df = nonNegFinite(e.dropped_frames);
    if (df !== null && df > droppedFramesByDomain[e.domain]) {
      droppedFramesByDomain[e.domain] = df;
    }
  }

  return {
    meta,
    sessions: [...sessions],
    desktop,
    worker,
    cadence: {
      localCaptureFrames: localCaptureTs.length,
      providerSendFrames: providerSendTs.length,
      localCaptureFps: computeFps(localCaptureTs),
      providerSendFps: computeFps(providerSendTs),
    },
    queues: {
      maxQueueDepth: Math.max(maxQueueDepthByDomain.desktop, maxQueueDepthByDomain.worker),
      maxQueueDepthByDomain,
      droppedAudio: droppedAudioByDomain.desktop + droppedAudioByDomain.worker,
      droppedFrames: droppedFramesByDomain.desktop + droppedFramesByDomain.worker,
      droppedAudioByDomain,
      droppedFramesByDomain,
    },
  };
}

function fmtMs(value) {
  return value === null ? "n/a" : `${value} ms`;
}

function fmtFps(value) {
  return value === null ? "n/a" : `${value}`;
}

function formatSpanLines(sectionTitle, spans) {
  const lines = [sectionTitle];
  for (const [name, stats] of Object.entries(spans)) {
    lines.push(
      `  ${name}: n=${stats.n} p50=${fmtMs(stats.p50Ms)} p95=${fmtMs(stats.p95Ms)}`,
    );
  }
  return lines;
}

export function formatTimingSummary(summary) {
  const m = summary.meta?.machine;
  const p = summary.meta?.provider;
  const electronSuffix = m?.electron ? `, electron ${m.electron}` : "";
  const machineLabel = m
    ? `${m.platform ?? "?"} ${m.release ?? "?"} ` +
      `(${m.arch ?? "?"}, ${m.cpus ?? "?"} cpus, node ${m.node ?? "?"}${electronSuffix})`
    : "unknown";
  const networkLabel = summary.meta?.network ?? "unknown";
  const providerLabel =
    summary.sessions.length > 1
      ? `mixed (${summary.sessions.join(", ")}); use one log per route to compare them`
      : p
        ? `${p.session ?? "?"}${p.model ? ` (${p.model})` : ""}`
        : "unknown";

  const { localCaptureFps, localCaptureFrames, providerSendFps, providerSendFrames } =
    summary.cadence;
  const {
    maxQueueDepth,
    droppedAudio,
    droppedFrames,
    droppedAudioByDomain,
    droppedFramesByDomain,
  } = summary.queues;

  return [
    `Machine: ${machineLabel}`,
    `Network: ${networkLabel}`,
    `Provider: ${providerLabel}`,
    ...formatSpanLines("Desktop spans (monotonic desktop clock):", summary.desktop),
    ...formatSpanLines("Worker spans (monotonic worker clock):", summary.worker),
    "Cadence & queues:",
    `  local capture FPS: ${fmtFps(localCaptureFps)} (${localCaptureFrames} frames)`,
    `  provider send FPS: ${fmtFps(providerSendFps)} (${providerSendFrames} frames)`,
    `  max queue_depth: ${maxQueueDepth}`,
    `  total dropped_audio: ${droppedAudio} ` +
      `(desktop=${droppedAudioByDomain.desktop}, worker=${droppedAudioByDomain.worker})`,
    `  total dropped_frames: ${droppedFrames} ` +
      `(desktop=${droppedFramesByDomain.desktop}, worker=${droppedFramesByDomain.worker})`,
  ].join("\n");
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
}

if (isMainModule()) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: node scripts/timing-summary.mjs <timing-log.jsonl>");
    process.exit(2);
  }
  const raw = readFileSync(filePath, "utf8");
  const summary = summarizeTimingLines(raw.split(/\r?\n/));
  console.log(formatTimingSummary(summary));
}
