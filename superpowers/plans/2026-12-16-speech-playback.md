# Speech Playback Implementation Plan

**Goal:** Stream `AUDIO_OUT` 24 kHz PCM to the speakers with a 100 ms jitter buffer, and flush it on Stop, double Escape, worker `interrupted`, a new request or session end (#13).

**Architecture:** `WorkerBridge` emits a `flush` event for control-plane cancellation; main forwards checked chunks and flushes over one preload event channel; the renderer plays them through an `AudioWorklet` backed by a pure `SpeechBuffer` in `shared/speech.ts`.

**Spec:** `superpowers/specs/2026-12-16-speech-playback-design.md`

## Global Constraints

- Audio is 24 kHz, mono, 16-bit signed little-endian PCM; keep it in memory, never log it or write it to disk.
- Main checks task eligibility before forwarding; renderer only receives chunks that passed `canPlay`.
- Flush must clear every queued sample and require a fresh 100 ms prefill for later speech.
- No new dependencies. Tests first. Commands run from the repository root.

## Tasks

### Task 1: Pure speech buffer and IPC types

**Files:** Create `apps/desktop/shared/speech.ts`, `apps/desktop/test/speech.test.mjs`; edit `apps/desktop/shared/ipc.ts`, `apps/desktop/preload/preload.ts`, `apps/desktop/renderer/src/speech/{worklet,playback}.ts`.

- [x] Write failing tests for PCM16 little-endian conversion, 100 ms prefill, ordered pulls, underrun reprefill, and `flush()` leaving no queued audio.
- [x] Implement `SPEECH_SAMPLE_RATE`, `JITTER_PREFILL_MS`, `JITTER_PREFILL_FRAMES`, `pcm16ToFloat32()`, and `SpeechBuffer` with `push`, `pull`, `flush`, `bufferedFrames`, `started`.
- [x] Add `SpeechAudioEvent` and `onSpeechAudio` to shared IPC and preload; test channel names stay in sync.
- [x] Add the playback AudioWorklet and renderer controller, subscribing in `Bar.tsx` while a session is active.

### Task 2: Main flush triggers

**Files:** Edit `apps/desktop/main/worker-bridge.ts`, `apps/desktop/main/main.ts`, `apps/desktop/test/fixtures/fake-worker.mjs`, `apps/desktop/test/worker-bridge.test.mjs`, `apps/desktop/renderer/src/Bar.tsx`.

- [x] Add failing bridge test: Stop, new request, worker `interrupted`, failure and shutdown emit `flush`; normal completion does not.
- [x] Add `flush()` to `BridgeEvents` and emit it from `stopTask`, valid `sendText`, handled `interrupted`, `fail` and `runShutdown`.
- [x] Wire main to forward chunks from the `MediaClient` audio callback and flush from the bridge/close path over `EVENTS.speechAudio`.
- [x] Add double Escape within 1 s in the bar as Stop.

### Task 3: Docs, smoke and verification

**Files:** Edit `apps/desktop/test/smoke.mjs`, `README.md`, `apps/desktop/README.md`, `docs/m1/architecture.md`, `docs/m1/media-channel.md`, `docs/m1/test-plan.md`, `CHANGELOG.md`.

- [x] Extend smoke to exercise speech arrival and interrupted flush through the preload bridge, plus double Escape Stop.
- [x] Update docs and changelog.
- [x] Run `npm run typecheck -w @bitbot/desktop`, `npm test -w @bitbot/desktop`, root `npm test`, contract tests, worker tests, and smoke. Format with Prettier if available.
