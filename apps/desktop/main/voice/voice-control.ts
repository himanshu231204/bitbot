/**
 * What main does with the user's voice on its own, without waiting for the
 * model or the network (#97): silence a reply the user talks over, and treat a
 * spoken stop word as Stop. Everything else the user says is passed on as it is
 * recognised and steers the conversation through the provider as before.
 *
 * No Electron here; main.ts connects it to the mic, playback and the bridge.
 */

import { SPEECH_TAIL_MS } from "../actions/stop-keys";
import type { HeardSpeech, TaskChange } from "../session/worker-bridge";
import type { TimingRecordInput } from "../timing-log";
import { isStopPhrase } from "./stop-words";
import { VoiceActivity } from "./vad";

/**
 * A partial transcript counts as the whole utterance once the user is quiet and
 * the text has not changed for this long. Recognisers run behind the audio, so
 * "stop" may still become "stop the music".
 */
export const SETTLE_MS = 600;

export type Heard = Pick<HeardSpeech, "text" | "final" | "source">;

export interface Spoken {
  text: string;
  source: HeardSpeech["source"];
  /** Nothing follows for now: the recogniser said so, or the user paused. */
  complete: boolean;
  /** The recogniser closed this utterance; the next text is a new one. */
  ended: boolean;
}

export interface VoiceControlOptions {
  /** Silence the current reply; returns its task, or null if none was playing. */
  silence: () => string | null;
  /** The same Stop as the bar's button. */
  stop: () => void;
  /** Words that are not Stop. */
  spoken?: (speech: Spoken) => void;
  record?: (event: TimingRecordInput) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export class VoiceControl {
  private readonly vad = new VoiceActivity();
  private playbackEndsAt: number | null = null;
  private lastSpeechEnd: number | null = null;
  /** Words heard but not yet known to be the whole utterance, per recogniser. */
  private readonly pending = new Map<HeardSpeech["source"], { text: string; atMs: number }>();
  private timer: unknown = null;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly options: VoiceControlOptions) {
    this.now = options.now ?? (() => performance.now());
    this.setTimer =
      options.setTimer ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      });
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** When the user last stopped talking, or null while they talk or before they did. */
  get speechEndMs(): number | null {
    return this.vad.speaking ? null : this.lastSpeechEnd;
  }

  /** A mic chunk main accepted, whether or not the worker could take it. */
  micChunk(pcm: Buffer): void {
    for (const event of this.vad.feed(pcm, this.now(), this.isPlaying())) {
      if (event.kind === "barge_in") this.bargeIn(event.sinceMs);
      else if (event.kind === "speech_end") {
        this.lastSpeechEnd = event.atMs;
        this.schedule();
      } else this.cancelTimer();
    }
  }

  /** Main forwarded this much speech for playback; it queues behind earlier speech. */
  playing(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const now = this.now();
    this.playbackEndsAt = Math.max(now, this.playbackEndsAt ?? now) + durationMs;
  }

  playbackFlushed(): void {
    this.playbackEndsAt = null;
  }

  /** The mic was muted, failed or closed. */
  micStopped(): void {
    this.vad.reset();
    this.lastSpeechEnd = null;
    this.forget();
  }

  /** Words of the current task. A stop word stops it before this returns. */
  heard({ text, final, source }: Heard): void {
    if (text.trim() === "") {
      if (final) this.pending.delete(source);
      return;
    }
    const stop = isStopPhrase(text);
    if (final) this.pending.delete(source);
    else this.pending.set(source, { text, atMs: this.now() });
    if (stop && final) return this.stop();
    if (!stop) this.options.spoken?.({ text, source, complete: final, ended: final });
    this.schedule();
  }

  /**
   * Words said to an earlier request must not act on a newer one. The turn that
   * speech itself opens is the exception: words recognised here still belong to it.
   */
  taskChanged(change: TaskChange): void {
    if (change === "voice") this.pending.delete("provider");
    else this.pending.clear();
    if (this.pending.size === 0) this.cancelTimer();
    if (change === "ended") {
      this.vad.reset();
      this.lastSpeechEnd = null;
      this.playbackEndsAt = null;
    }
  }

  private isPlaying(): boolean {
    return this.playbackEndsAt !== null && this.now() < this.playbackEndsAt + SPEECH_TAIL_MS;
  }

  private bargeIn(sinceMs: number): void {
    const at = this.now();
    const taskId = this.options.silence();
    if (taskId === null) return;
    const event = { domain: "desktop", taskId, media: "audio" } as const;
    this.options.record?.({ ...event, tsMs: sinceMs, stage: "speech_start" });
    this.options.record?.({ ...event, tsMs: at, stage: "barge_in" });
  }

  private stop(): void {
    this.forget();
    this.options.stop();
  }

  private forget(): void {
    this.pending.clear();
    this.cancelTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.cancelTimer();
    if (this.pending.size === 0 || this.vad.speaking) return;
    const latest = Math.max(...[...this.pending.values()].map((words) => words.atMs));
    this.timer = this.setTimer(
      () => {
        this.timer = null;
        this.settle();
      },
      Math.max(0, latest + SETTLE_MS - this.now()),
    );
  }

  /** The user paused: what was heard so far stands. */
  private settle(): void {
    const heard = [...this.pending];
    this.pending.clear();
    if (heard.some(([, words]) => isStopPhrase(words.text))) return this.stop();
    for (const [source, { text }] of heard)
      this.options.spoken?.({ text, source, complete: true, ended: false });
  }
}
