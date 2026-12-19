// Plays model speech in the renderer: a 24 kHz AudioContext whose worklet
// holds the jitter buffer. Chunks that arrive before the worklet is ready wait
// here; flush drops them and tells the worklet to drop its queue too.
import { pcm16ToFloat32, SPEECH_SAMPLE_RATE } from "../../../shared/speech";
import workletUrl from "./worklet.ts?worker&url";

type PlaybackMessage = { type: "push"; samples: Float32Array } | { type: "flush" };

export interface SpeechPlayback {
  /** One chunk of 24 kHz 16-bit little-endian mono PCM. */
  push(pcm: Uint8Array): void;
  /** Drop queued speech and silence playback now. */
  flush(): void;
  /** Stop playback and release the audio context. */
  close(): void;
}

export interface SpeechPlaybackOptions {
  /** Called after flush() clears pending audio and notifies the worklet. */
  onFlushed?: () => void;
}

function post(
  node: AudioWorkletNode,
  message: PlaybackMessage,
  transfer: Transferable[] = [],
): void {
  node.port.postMessage(message, transfer);
}

export function startPlayback(options?: SpeechPlaybackOptions): SpeechPlayback {
  const onFlushed = options?.onFlushed;
  const fallback = (): SpeechPlayback => ({
    push() {},
    flush() {
      onFlushed?.();
    },
    close() {},
  });
  let closed = false;
  let node: AudioWorkletNode | null = null;
  let pending: Float32Array[] = [];
  let context: AudioContext;
  try {
    context = new AudioContext({
      sampleRate: SPEECH_SAMPLE_RATE,
      latencyHint: "interactive",
    });
  } catch {
    // No audio output available: the bar still works, only playback is lost.
    return fallback();
  }
  // Electron allows audio without a gesture by default, but resume in case
  // the context starts suspended (for example after a sleep).
  void context.resume().catch(() => {});
  try {
    void context.audioWorklet
      .addModule(workletUrl)
      .then(() => {
        if (closed) return;
        node = new AudioWorkletNode(context, "bitbot-speech", {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: "explicit",
        });
        node.connect(context.destination);
        for (const samples of pending) post(node, { type: "push", samples }, [samples.buffer]);
        pending = [];
      })
      .catch(() => {
        // Without the worklet, stop holding chunks for a node that will never exist.
        closed = true;
        pending = [];
        void context.close().catch(() => {});
      });
  } catch {
    void context.close().catch(() => {});
    return fallback();
  }

  return {
    push(pcm) {
      if (closed) return;
      const samples = pcm16ToFloat32(pcm);
      if (samples.length === 0) return;
      if (node) post(node, { type: "push", samples }, [samples.buffer]);
      else pending.push(samples);
    },
    flush() {
      pending = [];
      if (node) post(node, { type: "flush" });
      onFlushed?.();
    },
    close() {
      if (closed) return;
      closed = true;
      pending = [];
      if (node) {
        post(node, { type: "flush" });
        node.disconnect();
        node = null;
      }
      void context.close().catch(() => {});
    },
  };
}
