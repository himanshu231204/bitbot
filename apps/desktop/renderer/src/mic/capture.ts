// Opens the default microphone and hands out 100 ms PCM chunks.
import type { MicFailure } from "../../../shared/ipc";
import { MIC_SAMPLE_RATE } from "../../../shared/pcm";
import workletUrl from "./worklet.ts?worker&url";

function failureFor(err: unknown): MicFailure {
  const name = err instanceof DOMException ? err.name : "";
  // Windows reports its privacy setting as either of the first two.
  if (name === "NotAllowedError" || name === "NotReadableError") return "blocked";
  if (name === "NotFoundError") return "missing";
  return "ended";
}

/** Returns a stop function, safe to call before capture has started. */
export function startCapture(
  onChunk: (chunk: ArrayBuffer) => void,
  onFail: (reason: MicFailure) => void,
): () => void {
  let stopped = false;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  const release = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    void context?.close().catch(() => {});
    context = null;
  };
  const fail = (reason: MicFailure) => {
    if (stopped) return;
    stopped = true;
    release();
    onFail(reason);
  };
  const run = async () => {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true },
    });
    if (stopped) return release();
    // A 16 kHz context makes Chromium resample from the device's rate.
    context = new AudioContext({ sampleRate: MIC_SAMPLE_RATE });
    await context.audioWorklet.addModule(workletUrl);
    if (stopped) return release();
    const node = new AudioWorkletNode(context, "bitbot-pcm", {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (!stopped) onChunk(event.data);
    };
    context.createMediaStreamSource(stream).connect(node);
    stream.getAudioTracks()[0]?.addEventListener("ended", () => fail("ended"));
  };
  run().catch((err: unknown) => fail(failureFor(err)));
  return () => {
    stopped = true;
    release();
  };
}
