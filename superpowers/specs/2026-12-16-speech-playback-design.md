# Streamed speech playback and immediate silence (#13)

Status: design agreed on 2026-12-16.

## Goal

Play `AUDIO_OUT` speech from the worker as it arrives: 24 kHz, 16-bit
little-endian mono PCM with a small jitter buffer. On Stop, double Escape, a
worker `interrupted` message, a new request or the end of the session, drop
whatever is still queued and silence playback at once.

`MediaClient` already asks `WorkerBridge.canPlay(taskId)` for every speech chunk
and drops audio for stopped or replaced tasks. This change adds playback after
that check, plus the flush path for audio that already passed it.

## Audio path

```
worker media socket -> MediaClient (task check) -> main -> preload onSpeechAudio
  -> renderer AudioContext (24 kHz) -> AudioWorklet + SpeechBuffer -> speakers
```

- Playback lives in the renderer because Chromium owns audio output and the
  app already uses an AudioWorklet for the microphone. Main stays authoritative:
  it only forwards chunks that passed `canPlay` and sends the flush event.
- Audio chunks and flushes travel on one main-to-renderer event channel
  (`EVENTS.speechAudio`) so the renderer sees them in the order main sent them.
  The event is `{ kind: "chunk", pcm: Uint8Array }` or `{ kind: "flush" }`.
- The renderer creates an `AudioContext` at 24 kHz while a session is active,
  loads one AudioWorklet and keeps it connected to the destination. Chunks that
  arrive before the worklet is ready wait in a small pending list; a flush
  clears that list and also messages the worklet.
- The worklet uses `SpeechBuffer` from `shared/speech.ts`. It converts 16-bit
  little-endian PCM to float samples and waits until 100 ms (2,400 frames) is
  buffered before it starts output. That prefill absorbs network jitter. If the
  buffer runs dry mid-reply it pauses output and waits for the prefill again.
- `flush()` discards every queued sample and resets playback to waiting. The
  next audio needs a fresh prefill, so an old reply cannot leak into a new one.

## Flush triggers

`WorkerBridge` owns the control-plane triggers and emits a `flush` event:

| Trigger | Where |
| --- | --- |
| Stop button | `IPC stopTask` -> `WorkerBridge.stopTask()` |
| Double Escape within 1 s | bar key listener calls `stopTask()` |
| New request | `WorkerBridge.sendText()` after validation, before the request is written |
| Worker `interrupted` | `WorkerBridge` handles the active task's message |
| Session failure / shutdown | `WorkerBridge.fail()` / `runShutdown()` |
| Session ends | main closes media and flushes once more defensively |

Main forwards each flush as `{ kind: "flush" }` on the same `speechAudio`
channel. Renderer unmounting the active session also closes the AudioContext.

## Components

| Unit | Does |
| --- | --- |
| `shared/speech.ts` | PCM16 -> float conversion and the jitter buffer `SpeechBuffer`. No Electron or DOM, so `node:test` drives it |
| `shared/ipc.ts` | `SpeechAudioEvent` and `onSpeechAudio` on `BitBotApi` |
| `preload/preload.ts` | Typed event subscription for `bitbot:speech-audio` |
| `main/worker-bridge.ts` | Emits `flush` on stop, new request, interrupted, failure and shutdown |
| `main/main.ts` | Forwards checked chunks and flush events to the bar |
| `renderer/src/speech/worklet.ts` | Audio-thread queue backed by `SpeechBuffer` |
| `renderer/src/speech/playback.ts` | Creates the 24 kHz context, loads the worklet and forwards push/flush/close |
| `renderer/src/Bar.tsx` | Subscribes while a session is active and implements double Escape as Stop |

## Testing

Tests are written first.

- `shared/speech.ts`: little-endian conversion includes signed values; the
  jitter buffer waits for 100 ms, preserves sample order across pulls and chunks,
  reprefills after an underrun, and `flush()` leaves no queued audio and emits
  silence.
- `WorkerBridge`: Stop, a new request, a worker `interrupted` message and
  session end each emit `flush`; ordinary completion does not flush its last
  speech.
- Preload and IPC channel tests cover the new event.
- Electron smoke check with the fake worker's `say hello` script verifies the
  renderer receives the speech chunks, an `interrupted` message produces an
  extra flush (on top of the new-request flush), and escaping twice sends Stop
  and produces another flush.

## Out of scope

Measuring acoustic Stop-to-silence on real hardware needs a speaker and
microphone/loopback setup and is reported separately in the PR. A global
double-Escape hook outside the bar window and the wider bar work remain #14.
