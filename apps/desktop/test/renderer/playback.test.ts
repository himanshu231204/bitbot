import { afterEach, expect, test, vi } from "vitest";
import { startPlayback } from "@/speech/playback";

// Real startPlayback() tests with stubbed Web Audio globals.

const originalAudioContext = globalThis.AudioContext;
const originalAudioWorkletNode = globalThis.AudioWorkletNode;

afterEach(() => {
  globalThis.AudioContext = originalAudioContext;
  globalThis.AudioWorkletNode = originalAudioWorkletNode;
  vi.restoreAllMocks();
});

test("startPlayback.flush clears pending chunks, posts flush to worklet, and calls onFlushed", async () => {
  const messages: unknown[] = [];
  let resolveModule!: () => void;

  class FakeAudioContext {
    destination = {};
    audioWorklet = {
      addModule: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveModule = resolve;
          }),
      ),
    };
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
  }

  class FakeAudioWorkletNode {
    port = {
      postMessage: vi.fn((msg: unknown) => {
        messages.push(msg);
      }),
    };
    connect = vi.fn();
    disconnect = vi.fn();
  }

  globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode as unknown as typeof AudioWorkletNode;

  const onFlushed = vi.fn();
  const playback = startPlayback({ onFlushed });

  // Flush before worklet is ready clears pending chunks and still acknowledges.
  playback.push(new Uint8Array([1, 0, 2, 0]));
  playback.flush();
  expect(onFlushed).toHaveBeenCalledTimes(1);
  expect(messages).toEqual([]);

  // Resolve worklet module: dropped pre-flush chunk must not be posted.
  resolveModule();
  await Promise.resolve();
  await Promise.resolve();
  expect(messages).toEqual([]);

  // Flush after worklet is ready posts { type: "flush" } and calls onFlushed.
  playback.flush();
  expect(messages).toEqual([{ type: "flush" }]);
  expect(onFlushed).toHaveBeenCalledTimes(2);

  // close() must not fire onFlushed.
  playback.close();
  expect(onFlushed).toHaveBeenCalledTimes(2);
});

test("startPlayback.flush still calls onFlushed when AudioContext is unavailable", () => {
  globalThis.AudioContext = class {
    constructor() {
      throw new Error("no audio device");
    }
  } as unknown as typeof AudioContext;

  const onFlushed = vi.fn();
  const playback = startPlayback({ onFlushed });
  playback.flush();
  expect(onFlushed).toHaveBeenCalledTimes(1);
  playback.close();
  expect(onFlushed).toHaveBeenCalledTimes(1);
});
