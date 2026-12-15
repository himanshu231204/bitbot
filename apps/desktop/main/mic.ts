/**
 * The session's mic state and the gate in front of the media channel (#12).
 * The renderer is untrusted: main decides what is sent. No Electron here.
 */

import { isArrayBuffer } from "node:util/types";

import type { MicState } from "../shared/ipc";
import { CHUNK_BYTES } from "../shared/pcm";

export class MicSession {
  private consented = false;
  private muted = false;
  private send: ((pcm: Buffer) => boolean) | null = null;
  private reported: MicState = "off";

  constructor(private readonly changed: (state: MicState) => void) {}

  get state(): MicState {
    if (!this.consented || !this.send) return "off";
    return this.muted ? "muted" : "live";
  }

  /** Whether the renderer may open the microphone now. */
  get allowed(): boolean {
    return this.state !== "off";
  }

  /** The user's answer for a new session, which starts unmuted. */
  begin(consented: boolean): void {
    this.consented = consented;
    this.muted = false;
    this.report();
  }

  connect(send: (pcm: Buffer) => boolean): void {
    this.send = send;
    this.report();
  }

  disconnect(): void {
    this.send = null;
    this.report();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.report();
  }

  /** The microphone failed: off for the rest of this session. */
  fail(): void {
    this.consented = false;
    this.report();
  }

  accept(chunk: unknown): boolean {
    if (this.state !== "live" || !this.send) return false;
    let pcm: Buffer;
    if (isArrayBuffer(chunk)) pcm = Buffer.from(chunk);
    else if (ArrayBuffer.isView(chunk))
      pcm = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else return false;
    return pcm.length === CHUNK_BYTES && this.send(pcm);
  }

  private report(): void {
    if (this.state === this.reported) return;
    this.reported = this.state;
    this.changed(this.reported);
  }
}
