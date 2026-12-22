/**
 * Opt-in NDJSON timing logger (#22, #80).
 *
 * Activated only when constructed with a non-empty file path (e.g. from
 * BITBOT_TIMING_LOG). Enforces a strict field allowlist so raw audio, JPEG
 * bytes, transcripts, hostnames, usernames, paths, and API keys are never
 * written. Does not import Electron so node:test can load it directly.
 */

import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type TimingStage =
  | "frame_capture"
  | "frame_sent"
  | "audio_dropped"
  | "frame_dropped"
  | "request_sent"
  | "speech_end"
  | "proposal_shown"
  | "stop_detected"
  | "playback_silenced"
  | "speech_start"
  | "barge_in"
  | "fast_dispatch"
  | "overlay_display"
  | "verified_action"
  | "screen_observed"
  | "action_proposed"
  | "input_dispatched"
  | "frame_arrived"
  | "turn_start"
  | "provider_send"
  | "first_response"
  | "first_audio"
  | "first_tool_call"
  | "reconnect_start"
  | "reconnect_done";

export interface TimingMeta {
  machine: {
    platform: string;
    release: string;
    arch: string;
    cpus: number;
    node: string;
    electron?: string;
  };
  network: string;
  provider: {
    session: "fake" | "gemini_live" | "ollama";
    model?: string;
  };
}

export interface TimingRecordInput {
  domain: "desktop" | "worker";
  tsMs: number;
  stage: TimingStage;
  taskId?: string | null;
  frameId?: string | null;
  media?: "audio" | "frame" | "text";
  queueDepth?: number;
  droppedAudio?: number;
  droppedFrames?: number;
}

const VALID_DOMAINS: ReadonlySet<string> = new Set(["desktop", "worker"]);
const VALID_MEDIA: ReadonlySet<string> = new Set(["audio", "frame", "text"]);
const VALID_SESSIONS: ReadonlySet<string> = new Set(["fake", "gemini_live", "ollama"]);
/** Task and frame IDs are short tokens (t-1, a UUID). Anything else could be text. */
const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const VALID_STAGES: ReadonlySet<string> = new Set<TimingStage>([
  "frame_capture",
  "frame_sent",
  "audio_dropped",
  "frame_dropped",
  "request_sent",
  "speech_end",
  "proposal_shown",
  "stop_detected",
  "playback_silenced",
  "speech_start",
  "barge_in",
  "fast_dispatch",
  "overlay_display",
  "verified_action",
  "screen_observed",
  "action_proposed",
  "input_dispatched",
  "frame_arrived",
  "turn_start",
  "provider_send",
  "first_response",
  "first_audio",
  "first_tool_call",
  "reconnect_start",
  "reconnect_done",
]);

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function sanitizeMeta(meta: TimingMeta): TimingMeta & { started_at_iso: string } {
  const rawMachine = meta?.machine;
  const machine: TimingMeta["machine"] = {
    platform: typeof rawMachine?.platform === "string" ? rawMachine.platform : "unknown",
    release: typeof rawMachine?.release === "string" ? rawMachine.release : "unknown",
    arch: typeof rawMachine?.arch === "string" ? rawMachine.arch : "unknown",
    cpus: nonNegativeInt(rawMachine?.cpus) ?? 0,
    node: typeof rawMachine?.node === "string" ? rawMachine.node : "unknown",
  };
  if (typeof rawMachine?.electron === "string" && rawMachine.electron.length > 0) {
    machine.electron = rawMachine.electron;
  }

  const network =
    typeof meta?.network === "string" && meta.network.length > 0 ? meta.network : "unknown";

  const rawProvider = meta?.provider;
  const session =
    typeof rawProvider?.session === "string" && VALID_SESSIONS.has(rawProvider.session)
      ? rawProvider.session
      : "fake";
  const provider = { session } as TimingMeta["provider"];
  if (typeof rawProvider?.model === "string" && rawProvider.model.length > 0) {
    provider.model = rawProvider.model;
  }

  return {
    machine,
    network,
    provider,
    started_at_iso: new Date().toISOString(),
  };
}

function sanitizeEvent(event: TimingRecordInput): Record<string, unknown> | null {
  if (!event || typeof event !== "object") return null;
  if (!VALID_DOMAINS.has(event.domain)) return null;
  if (!VALID_STAGES.has(event.stage)) return null;
  if (typeof event.tsMs !== "number" || !Number.isFinite(event.tsMs) || event.tsMs < 0) {
    return null;
  }

  const entry: Record<string, unknown> = {
    kind: "event",
    domain: event.domain,
    ts_ms: roundMs(event.tsMs),
    stage: event.stage,
  };

  if (event.taskId === null || (typeof event.taskId === "string" && ID.test(event.taskId))) {
    entry.task_id = event.taskId;
  }
  if (event.frameId === null || (typeof event.frameId === "string" && ID.test(event.frameId))) {
    entry.frame_id = event.frameId;
  }
  if (typeof event.media === "string" && VALID_MEDIA.has(event.media)) {
    entry.media = event.media;
  }

  const queueDepth = nonNegativeInt(event.queueDepth);
  if (queueDepth !== undefined) entry.queue_depth = queueDepth;

  const droppedAudio = nonNegativeInt(event.droppedAudio);
  if (droppedAudio !== undefined) entry.dropped_audio = droppedAudio;

  const droppedFrames = nonNegativeInt(event.droppedFrames);
  if (droppedFrames !== undefined) entry.dropped_frames = droppedFrames;

  return entry;
}

export class TimingLog {
  private fd: number | null = null;
  private readonly isEnabled: boolean;
  private closed = false;
  private provider = "";

  constructor(
    path: string | undefined,
    private readonly meta: TimingMeta,
  ) {
    const trimmed = typeof path === "string" ? path.trim() : "";
    if (!trimmed) {
      this.isEnabled = false;
      return;
    }

    const resolved = resolve(trimmed);
    mkdirSync(dirname(resolved), { recursive: true });
    this.fd = openSync(resolved, "a");
    this.isEnabled = true;
    this.writeMeta(meta);
  }

  /** The session being run changed: later events belong to a new meta line. */
  setProvider(provider: TimingMeta["provider"]): void {
    if (!this.isEnabled || this.closed) return;
    this.writeMeta({ ...this.meta, provider });
  }

  private writeMeta(meta: TimingMeta): void {
    const clean = sanitizeMeta(meta);
    const provider = JSON.stringify(clean.provider);
    if (provider === this.provider) return;
    this.provider = provider;
    this.writeLine({ kind: "meta", ...clean });
  }

  get enabled(): boolean {
    return this.isEnabled;
  }

  record(event: TimingRecordInput): void {
    if (!this.isEnabled || this.closed || this.fd === null) return;
    const sanitized = sanitizeEvent(event);
    if (!sanitized) return;
    this.writeLine(sanitized);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.fd !== null) {
      const fd = this.fd;
      this.fd = null;
      closeSync(fd);
    }
  }

  private writeLine(record: Record<string, unknown>): void {
    if (this.fd === null) return;
    writeSync(this.fd, `${JSON.stringify(record)}\n`, null, "utf8");
  }
}
