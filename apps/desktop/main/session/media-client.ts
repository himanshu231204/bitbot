/**
 * The desktop side of the worker's loopback media channel (#10).
 *
 * Screen frames and mic audio go to the worker, and the model's speech comes
 * back, on a TCP socket bound to 127.0.0.1 (docs/m1/media-channel.md). Main
 * connects with the port and one-time token from the worker's `ready`
 * message and sends the token first. The token never leaves main: it is not
 * logged and is not sent to the renderer.
 *
 * Speech comes back tagged with its task ID. A chunk reaches the `audio`
 * callback only if `canPlay(taskId)` says so at the moment it arrives; main
 * answers that from the worker bridge, so audio from a stopped or replaced
 * task is dropped here.
 *
 * Media stays in memory. Log lines carry counts and reasons, never media,
 * the token or message text.
 *
 * This file does not import Electron, so node:test can drive it.
 */

import { connect as netConnect, type Socket } from "node:net";

/** Record kinds, as in workers/agent/bitbot_worker/media.py. */
export const RECORD = { HELLO: 0, AUDIO_IN: 1, FRAME: 2, AUDIO_OUT: 3 } as const;

/** Largest record body either side accepts (8 MiB). */
export const MAX_BODY = 8 * 1024 * 1024;

/** The worker binds the media channel to this address only. */
export const MEDIA_HOST = "127.0.0.1";

/** How long connecting may take before it counts as failed. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 5000;

/** Mic audio waiting to be written past this many bytes drops the oldest queued chunk. */
export const MAX_QUEUED_AUDIO_BYTES = 32 * 1024;

const HEADER_SIZE = 5;
const MAX_TAG_BYTES = 0xffff;

export interface MediaRecord {
  kind: number;
  body: Buffer;
}

/** One record: kind (1 byte), body length (4 bytes, big-endian), body. */
export function encodeRecord(kind: number, body: Buffer): Buffer {
  if (body.length > MAX_BODY) throw new RangeError("media record too large");
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt8(kind, 0);
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

/** A tagged body: tag length (2 bytes, big-endian), tag (UTF-8), payload. */
export function encodeTagged(tag: string, payload: Buffer): Buffer {
  const raw = Buffer.from(tag, "utf8");
  if (raw.length === 0 || raw.length > MAX_TAG_BYTES) throw new RangeError("bad media tag");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(raw.length, 0);
  return Buffer.concat([length, raw, payload]);
}

/** Split a tagged body, or return null if it breaks the format. */
export function decodeTagged(body: Buffer): { tag: string; payload: Buffer } | null {
  if (body.length < 2) return null;
  const length = body.readUInt16BE(0);
  if (length === 0 || body.length < 2 + length) return null;
  const raw = body.subarray(2, 2 + length);
  const tag = raw.toString("utf8");
  // Reject bytes that are not valid UTF-8 rather than accept a replaced tag.
  if (!Buffer.from(tag, "utf8").equals(raw)) return null;
  return { tag, payload: body.subarray(2 + length) };
}

/**
 * Reassembles records from a byte stream. TCP can split or join records
 * anywhere, so push() keeps partial data until a whole record is there.
 * A record over MAX_BODY throws RangeError; MediaClient treats that as a
 * broken channel and closes it.
 */
export class RecordReader {
  private buffered: Buffer = Buffer.alloc(0);

  /** Add received bytes and return every record now complete. Throws on a record over MAX_BODY. */
  push(chunk: Buffer): MediaRecord[] {
    this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk;
    const records: MediaRecord[] = [];
    while (this.buffered.length >= HEADER_SIZE) {
      const length = this.buffered.readUInt32BE(1);
      if (length > MAX_BODY) throw new RangeError("media record too large");
      if (this.buffered.length < HEADER_SIZE + length) break;
      const kind = this.buffered.readUInt8(0);
      // Copy the body so it does not keep the rest of the stream alive.
      const body = Buffer.from(this.buffered.subarray(HEADER_SIZE, HEADER_SIZE + length));
      records.push({ kind, body });
      this.buffered = this.buffered.subarray(HEADER_SIZE + length);
    }
    return records;
  }
}

export interface MediaDropInfo {
  kind: "audio" | "frame";
  reason: "backpressure" | "mute" | "pause";
  count: number;
  queueDepth: number;
}

export interface MediaClientEvents {
  /** Model speech for a playable task: 16-bit signed little-endian mono PCM at 24 kHz. */
  audio(taskId: string, pcm: Buffer): void;
  /**
   * The channel closed or broke while it was in use. Not called after close().
   * The worker accepts no new media once this happens, so main ends the session.
   */
  lost(): void;
  /** Unsent audio chunks or pending frames discarded before reaching the socket. */
  drop?(info: MediaDropInfo): void;
  /** Diagnostic lines: no media, token or message text. */
  log(line: string): void;
}

export interface MediaClientOptions {
  port: number;
  token: string;
  /**
   * Whether speech tagged with this task may play now. Main asks the worker bridge.
   * Called for every speech chunk as it arrives, so keep it fast and synchronous.
   */
  canPlay(taskId: string): boolean;
  events: Partial<MediaClientEvents>;
  /** Defaults to DEFAULT_CONNECT_TIMEOUT_MS. */
  connectTimeoutMs?: number;
  /** Defaults to MAX_QUEUED_AUDIO_BYTES. */
  maxQueuedAudioBytes?: number;
}

type Status = "new" | "connecting" | "open" | "closed";

export class MediaClient {
  private socket: Socket | null = null;
  private status: Status = "new";
  private frameInFlight = false;
  private pendingFrame: Buffer | null = null;
  private audioInFlight = false;
  /** Unsent AUDIO_IN records waiting behind an active socket write. Frames are counted apart. */
  private readonly audioQueue: Buffer[] = [];
  private audioQueuedBytes = 0;
  private readonly reader = new RecordReader();
  /** Records refused or dropped since connect, for diagnostics. */
  readonly dropped = { staleAudio: 0, badAudio: 0, frames: 0, micAudio: 0 };

  constructor(private readonly options: MediaClientOptions) {}

  get connected(): boolean {
    return this.status === "open";
  }

  get audioQueueLength(): number {
    return this.audioQueue.length;
  }

  /**
   * Connect to 127.0.0.1 and send HELLO with the token first.
   * Resolves once HELLO is written; rejects if the channel cannot be opened.
   * Call it once per client.
   */
  connect(): Promise<void> {
    if (this.status !== "new") return Promise.reject(new Error("media client already used"));
    const { port, token } = this.options;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.status = "closed";
      return Promise.reject(new Error("media port is not valid"));
    }
    if (typeof token !== "string" || !token) {
      this.status = "closed";
      return Promise.reject(new Error("media token is missing"));
    }
    this.status = "connecting";
    const socket = netConnect({ host: MEDIA_HOST, port });
    this.socket = socket;
    socket.setNoDelay(true);
    const timeoutMs = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail("timed out"), timeoutMs);
      const fail = (why: string) => {
        clearTimeout(timer);
        socket.removeListener("connect", onConnect);
        if (this.status === "connecting") {
          this.status = "closed";
          this.socket = null;
          socket.destroy();
          this.log(`media channel could not connect: ${why}`);
        }
        reject(new Error(`media channel could not connect: ${why}`));
      };
      const onConnect = () => {
        clearTimeout(timer);
        if (this.status !== "connecting") return; // close() was called while connecting
        socket.removeAllListeners("error");
        this.status = "open";
        socket.write(encodeRecord(RECORD.HELLO, Buffer.from(token, "utf8")));
        socket.on("data", (chunk: Buffer) => this.onData(chunk));
        socket.on("error", (err: NodeJS.ErrnoException) =>
          this.lose(`socket error (${err.code ?? "unknown"})`),
        );
        socket.on("close", () => this.lose("closed by the worker"));
        this.log("media channel connected");
        resolve();
      };
      socket.once("connect", onConnect);
      // Only the error code is logged: a message can include the address, never the token,
      // but codes are enough to diagnose a loopback connection.
      socket.once("error", (err: NodeJS.ErrnoException) => fail(err.code ?? "socket error"));
    });
  }

  /**
   * Send one chunk of mic audio: 16-bit signed little-endian mono PCM at 16 kHz.
   * Buffers unsent chunks up to maxQueuedAudioBytes, dropping the oldest queued
   * chunks under backpressure. Returns false, and sends nothing, if the channel
   * is not open, the chunk is invalid, or a single record exceeds the queue cap.
   */
  sendAudio(pcm: Buffer): boolean {
    if (!this.connected || !this.socket) return false;
    if (!Buffer.isBuffer(pcm) || pcm.length === 0 || pcm.length % 2 !== 0) return false;
    if (pcm.length > MAX_BODY) return false;
    // Count only audio, so a large frame being written does not make the mic drop out.
    const record = encodeRecord(RECORD.AUDIO_IN, pcm);
    const maxBytes = this.options.maxQueuedAudioBytes ?? MAX_QUEUED_AUDIO_BYTES;
    if (record.length > maxBytes) {
      this.dropped.micAudio++;
      this.emitDrop({
        kind: "audio",
        reason: "backpressure",
        count: 1,
        queueDepth: this.audioQueue.length,
      });
      return false;
    }
    let droppedNow = 0;
    while (this.audioQueue.length > 0 && this.audioQueuedBytes + record.length > maxBytes) {
      const oldest = this.audioQueue.shift();
      if (!oldest) break;
      this.audioQueuedBytes -= oldest.length;
      droppedNow++;
    }
    this.audioQueue.push(record);
    this.audioQueuedBytes += record.length;
    if (droppedNow > 0) {
      this.dropped.micAudio += droppedNow;
      this.emitDrop({
        kind: "audio",
        reason: "backpressure",
        count: droppedNow,
        queueDepth: this.audioQueue.length,
      });
    }
    this.pumpAudio();
    return true;
  }

  /** Drop all unsent queued mic audio (e.g. on mute). Returns discarded chunk count. */
  clearAudioQueue(): number {
    return this.drainAudioQueue(true);
  }

  private pumpAudio(): void {
    while (this.connected && this.socket && !this.audioInFlight && this.audioQueue.length > 0) {
      const next = this.audioQueue.shift();
      if (!next) break;
      this.audioQueuedBytes -= next.length;
      this.audioInFlight = true;
      const socket = this.socket;
      let deferred = false;
      socket.write(next, () => {
        if (this.socket !== socket || !this.connected) return;
        this.audioInFlight = false;
        if (deferred) this.pumpAudio();
      });
      deferred = true;
    }
  }

  private drainAudioQueue(emit: boolean): number {
    const count = this.audioQueue.length;
    this.audioQueue.length = 0;
    this.audioQueuedBytes = 0;
    if (emit && count > 0) {
      this.dropped.micAudio += count;
      this.emitDrop({ kind: "audio", reason: "mute", count, queueDepth: 0 });
    }
    return count;
  }

  /**
   * Send one desktop frame as JPEG, tagged with its frame ID.
   * Keeps at most one pending latest-frame slot while an earlier frame write
   * is in flight, replacing any older pending frame. Returns false if the
   * channel is not open, the frame ID is empty or too long, or the data is
   * not a JPEG.
   */
  sendFrame(frameId: string, jpeg: Buffer): boolean {
    if (!this.connected || !this.socket) return false;
    if (typeof frameId !== "string" || !frameId) return false;
    // A cheap guard against sending the wrong buffer (JPEG start-of-image marker),
    // not a full JPEG check; the worker passes the bytes on as they are.
    if (!Buffer.isBuffer(jpeg) || jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)
      return false;
    let body: Buffer;
    try {
      body = encodeTagged(frameId, jpeg);
      if (body.length > MAX_BODY) return false;
    } catch {
      return false; // frame ID too long
    }
    const record = encodeRecord(RECORD.FRAME, body);
    if (this.frameInFlight) {
      const replaced = this.pendingFrame !== null;
      this.pendingFrame = record;
      if (replaced) {
        this.dropped.frames++;
        this.emitDrop({
          kind: "frame",
          reason: "backpressure",
          count: 1,
          queueDepth: 1,
        });
      }
      return true;
    }
    this.writeFrame(record);
    return true;
  }

  /** Discard any pending frame waiting behind an in-flight write (e.g. on pause). */
  clearPendingFrame(): boolean {
    return this.discardPendingFrame(true);
  }

  private writeFrame(record: Buffer): void {
    const socket = this.socket;
    if (!this.connected || !socket) return;
    this.frameInFlight = true;
    socket.write(record, () => {
      if (this.socket !== socket || !this.connected) return;
      this.frameInFlight = false;
      const next = this.pendingFrame;
      this.pendingFrame = null;
      if (next) this.writeFrame(next);
    });
  }

  private discardPendingFrame(emit: boolean): boolean {
    if (!this.pendingFrame) return false;
    this.pendingFrame = null;
    if (emit) {
      this.dropped.frames++;
      this.emitDrop({ kind: "frame", reason: "pause", count: 1, queueDepth: 0 });
    }
    return true;
  }

  /** Close the channel on purpose (end of session). Does not call `lost`. */
  close(): void {
    if (this.status === "closed") return;
    const wasConnecting = this.status === "connecting";
    // While connecting, an error settles connect() at once instead of at its timeout.
    this.resetChannel(wasConnecting ? new Error("closed") : undefined);
  }

  private onData(chunk: Buffer): void {
    if (this.status !== "open") return;
    let records: MediaRecord[];
    try {
      records = this.reader.push(chunk);
    } catch {
      return this.lose("the worker sent a record over the size limit");
    }
    for (const record of records) {
      if (this.status !== "open") return;
      if (record.kind !== RECORD.AUDIO_OUT) {
        return this.lose(`the worker sent an unexpected record kind ${record.kind}`);
      }
      const tagged = decodeTagged(record.body);
      if (!tagged) return this.lose("the worker sent a speech record with a bad task tag");
      if (tagged.payload.length === 0 || tagged.payload.length % 2 !== 0) {
        this.dropped.badAudio++;
        continue;
      }
      // Ask at arrival time: Stop or a newer request makes the old task unplayable at once.
      if (!this.options.canPlay(tagged.tag)) {
        this.dropped.staleAudio++;
        continue;
      }
      this.options.events.audio?.(tagged.tag, tagged.payload);
    }
  }

  private lose(why: string): void {
    if (this.status !== "open") return;
    this.resetChannel();
    this.log(`media channel lost: ${why}`);
    this.options.events.lost?.();
  }

  private resetChannel(destroyError?: Error): void {
    this.status = "closed";
    this.frameInFlight = false;
    this.audioInFlight = false;
    this.drainAudioQueue(false);
    this.discardPendingFrame(false);
    const socket = this.socket;
    this.socket = null;
    socket?.destroy(destroyError);
  }

  private emitDrop(info: MediaDropInfo): void {
    this.options.events.drop?.(info);
  }

  private log(line: string): void {
    this.options.events.log?.(line);
  }
}
