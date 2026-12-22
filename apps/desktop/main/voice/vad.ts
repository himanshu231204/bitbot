/**
 * Local voice activity detection on the mic's 16 kHz PCM (#97).
 *
 * Energy above an adaptive noise floor plus a zero-crossing check that rejects
 * hum and hiss, with a hangover so pauses between words do not end the speech.
 * It runs in main on every accepted mic chunk and needs no network or model.
 *
 * While BitBot is speaking, its own voice can leak back into the microphone.
 * The browser's echo cancellation removes most of it; here the bar is raised as
 * well: speech must be louder, well above the leak heard in this reply, and
 * sustained. A leak starts soon after playback does, so the first sound in the
 * mic within LEAK_WINDOW_MS is taken as the leak and its level is learnt; if
 * the mic stays quiet that long, later sound is the user.
 *
 * The limits of this: the user cannot interrupt here while a leak is being
 * learnt, nor with speech that begins in the first second of a reply with no
 * leak; quiet speech over a loud speaker may not interrupt; and a leak that
 * first appears later than that, or another loud voice or music in the room,
 * can. It tells sound from silence, not the user from other people.
 */

import { MIC_SAMPLE_RATE } from "../../shared/pcm";

export type VadEvent =
  | { kind: "speech_start"; atMs: number }
  /** atMs is when the last voiced sound ended, not when the hangover ran out. */
  | { kind: "speech_end"; atMs: number }
  /** Sustained speech during playback; sinceMs is when it began. */
  | { kind: "barge_in"; atMs: number; sinceMs: number };

const FRAME_MS = 20;
const FRAME_SAMPLES = (MIC_SAMPLE_RATE * FRAME_MS) / 1000;
const FRAME_BYTES = FRAME_SAMPLES * 2;

// Levels are RMS of 16-bit samples.
const MIN_LEVEL = 250;
const MIN_LEVEL_PLAYING = 700;
const OVER_FLOOR = 3;
const OVER_ECHO = 2;
/** Once speech has begun, this share of the starting level keeps it going. */
const KEEP = 0.5;

/** Voiced speech crosses zero rarely; mains hum hardly ever, hiss about half the time. */
const MIN_CROSSINGS = 0.01;
const MAX_CROSSINGS = 0.35;

/** Loud frames needed within a window of the latest frames. */
const START = { need: 4, of: 5 };
const BARGE_IN = { need: 12, of: 15 };
const HANGOVER_MS = 500;
/** Sound that first appears within this long of the start of playback is its leak. */
const LEAK_WINDOW_MS = 1000;
/** The leak's level is its loudest frame in this many from its first. */
const ECHO_LEARN_FRAMES = 15;
/** It is followed upwards quickly for this long, since a reply can start softly. */
const ECHO_SETTLE_FRAMES = 100;
const ECHO_RISE_SETTLING = 0.05;
const ECHO_RISE = 0.005;
const ECHO_FALL = 0.002;
/** A sudden jump beyond this is someone else, not the same leak growing. */
const ECHO_JUMP = 4;

export class VoiceActivity {
  private floor = MIN_LEVEL / OVER_FLOOR;
  private echo = 0;
  private playingFrames = 0;
  /** Frames since the leak was first heard in this reply; 0 while there is none. */
  private echoFrames = 0;
  private interrupted = false;
  private isSpeaking = false;
  private lastVoicedMs = 0;
  /** Whether each of the latest frames was loud enough to start speech. */
  private recent: boolean[] = [];

  get speaking(): boolean {
    return this.isSpeaking;
  }

  /** A new session, or the mic went off: forget speech in progress and learnt levels. */
  reset(): void {
    this.floor = MIN_LEVEL / OVER_FLOOR;
    this.echo = 0;
    this.playingFrames = 0;
    this.echoFrames = 0;
    this.interrupted = false;
    this.isSpeaking = false;
    this.recent = [];
  }

  /**
   * One chunk of 16-bit mono PCM that ended at nowMs. `playing` says whether
   * BitBot's speech is coming out of the speaker.
   */
  feed(pcm: Buffer, nowMs: number, playing: boolean): VadEvent[] {
    const events: VadEvent[] = [];
    const frames = Math.floor(pcm.length / FRAME_BYTES);
    if (playing !== this.playingFrames > 0) {
      // Frames from before playback started or stopped do not count towards the other bar.
      this.recent = [];
      this.playingFrames = 0;
      this.echoFrames = 0;
      this.echo = 0;
      this.interrupted = false;
    }
    for (let i = 0; i < frames; i++) {
      const endMs = nowMs - (frames - 1 - i) * FRAME_MS;
      this.frame(pcm, i * FRAME_BYTES, endMs, playing, events);
    }
    return events;
  }

  private frame(
    pcm: Buffer,
    offset: number,
    endMs: number,
    playing: boolean,
    events: VadEvent[],
  ): void {
    const { level, crossings } = measure(pcm, offset);
    const start = playing
      ? Math.max(MIN_LEVEL_PLAYING, this.floor * OVER_FLOOR, this.echo * OVER_ECHO)
      : Math.max(MIN_LEVEL, this.floor * OVER_FLOOR);
    const learning = playing && this.hearsLeak(level) && this.echoFrames <= ECHO_LEARN_FRAMES;
    const loud =
      !learning && level >= start && crossings >= MIN_CROSSINGS && crossings <= MAX_CROSSINGS;
    this.recent.push(loud);
    if (this.recent.length > BARGE_IN.of) this.recent.shift();
    const window = playing ? BARGE_IN : START;
    const latest = this.recent.slice(-window.of);
    const started = latest.filter(Boolean).length >= window.need;
    const sinceMs = endMs - (latest.length - latest.indexOf(true)) * FRAME_MS;

    if (this.isSpeaking ? level >= start * KEEP && !learning : started) this.lastVoicedMs = endMs;
    if (!this.isSpeaking && started) {
      this.isSpeaking = true;
      events.push({ kind: "speech_start", atMs: sinceMs });
    } else if (this.isSpeaking && endMs - this.lastVoicedMs >= HANGOVER_MS) {
      this.isSpeaking = false;
      events.push({ kind: "speech_end", atMs: this.lastVoicedMs });
    }
    if (playing && started && !this.interrupted) {
      this.interrupted = true;
      events.push({ kind: "barge_in", atMs: endMs, sinceMs });
    }
    this.adapt(level, playing);
  }

  /** Counts this frame towards the leak, if there is one. */
  private hearsLeak(level: number): boolean {
    if (this.echoFrames > 0) this.echoFrames++;
    else if (
      this.playingFrames * FRAME_MS < LEAK_WINDOW_MS &&
      level >= Math.max(MIN_LEVEL, this.floor * OVER_FLOOR)
    )
      this.echoFrames = 1;
    return this.echoFrames > 0;
  }

  private followEcho(level: number): void {
    if (this.echoFrames === 0) return;
    if (this.echoFrames <= ECHO_LEARN_FRAMES) this.echo = Math.max(this.echo, level);
    else if (level <= this.echo) this.echo += (level - this.echo) * ECHO_FALL;
    else {
      const settling = this.echoFrames <= ECHO_SETTLE_FRAMES && level < this.echo * ECHO_JUMP;
      this.echo += (level - this.echo) * (settling ? ECHO_RISE_SETTLING : ECHO_RISE);
    }
  }

  private adapt(level: number, playing: boolean): void {
    if (playing) {
      this.followEcho(level);
      this.playingFrames++;
    }
    // Follow quiet at once and noise slowly; speech and echo barely move the floor.
    if (level < this.floor) this.floor += (level - this.floor) * 0.2;
    else if (!playing) this.floor += (level - this.floor) * (this.isSpeaking ? 0.002 : 0.02);
  }
}

function measure(pcm: Buffer, offset: number): { level: number; crossings: number } {
  let energy = 0;
  let crossings = 0;
  let previous = 0;
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    const sample = pcm.readInt16LE(offset + i * 2);
    energy += sample * sample;
    if (i > 0 && previous < 0 !== sample < 0) crossings++;
    previous = sample;
  }
  return { level: Math.sqrt(energy / FRAME_SAMPLES), crossings: crossings / FRAME_SAMPLES };
}
