# Continuous Live Audio & Video Session (#80) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn BitBot's live mode into a continuous bidirectional audio-and-video session with spoken turn authorization, separate mic/screen indicators and Pause sharing, bounded queues with immediate Mute/Pause drain and discontinuity reporting, reconnect/consent safety, and opt-in latency/cadence measurements.

**Architecture:** Extend `message.v0.schema.json` first with `voice_turn`, `media_state`, `media_status`, `timing`, and `request.input.turn_seq`. Electron main retains sole authority over `task_id` minting, consent, pause/mute gating, and writes one opt-in JSONL timing log (`timing-log.ts`). On the worker side, `GeminiLiveSession` keeps ADK `Runner.run_live()` with a bounded `_BitBotLiveRequestQueue` (`purge_media` on Mute/Pause/Stop/Reconnect), merges frame metadata and JPEGs by `frame_id`, re-arms listening after `Stop` when live media is active, and handles `go_away`/resumption reconnects without replaying pre-disconnect buffered media.

**Tech Stack:** TypeScript, Electron, React 19, Vite, Vitest + Testing Library, `node:test`, Ajv (`@bitbot/contracts`), Python 3.11+, `unittest`, `google-adk==2.16.1`, `jsonschema`.

**Spec:** `docs/superpowers/specs/2026-12-17-live-mode-session-design.md`

## Global Constraints

- Renderer stays sandboxed (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `connect-src 'none'`); preload may only `require("electron")` and repeats channel strings from `apps/desktop/shared/ipc.ts`.
- Electron main owns `task_id` assignment, authorization, cancellation, and consent (`consent.ts`); bar windows retain `setContentProtection(true)`.
- Contract changes in `packages/contracts/schema/message.v0.schema.json` ship with matching valid/invalid fixtures in `tests/fixtures/messages/` checked by Node and Python tests.
- Never log or write raw PCM audio, JPEG bytes, transcripts, usernames in paths, or API keys to normal logs or timing files.
- Never replay pre-mute audio, pre-pause frames, or pre-disconnect buffered media across Mute, Pause sharing, Stop, or Reconnect.
- All automated tests run offline with `FakeLiveSession`, ADK `StubRunner`, loopback sockets, and synthetic inputs; incomplete timing spans are omitted (never treated as `0 ms`).
- Single version (`0.2.0`) across all four manifests; formatting and schema checks match `.pre-commit-config.yaml` (Prettier, Ruff, LF line endings, check-jsonschema, gitleaks).

## Review Focus

- **Unordered stdin/TCP frame arrival:** `frame` metadata (stdin) and `FRAME` JPEG bytes (TCP) arrive in either order; worker merges by `frame_id` without losing `captured_at_ms` or `displays` geometry/scale, and drops frames arriving while `screen != "active"` (pinned in Task 4).
- **Voice turn arriving during Mute, Stop, or simultaneous typed `sendText`:** `WorkerBridge` rejects/ignores `voice_turn` when `mic.state !== "live"` or stopping, and `Worker` drops unapproved buffered turns if a typed `request` or `cancel` arrives first (pinned in Tasks 4 and 6).
- **Pre-disconnect buffered media on ADK/worker reconnect:** Audio or frames queued in `_audio_queue`, `_latest_frame`, or `_BitBotLiveRequestQueue` before `go_away` or stream error are discarded on reconnect and never replayed onto the new stream, even when `screen == "active"` (pinned in Task 5).
- **In-flight desktop capture finishing after Pause sharing or End Session:** A `capture()` snapshot resolving after `setScreenPaused(true)` or `endSession()` must not emit `frame`, send `FRAME`, or record a stale `lastSent` hash (pinned in Tasks 3 and 6).
- **Privacy & incomplete spans in timing summary:** A canary transcript/token/audio payload passed near timing capture never appears in `BITBOT_TIMING_LOG`, and an interrupted task lacking `first_audio` or `playback_silenced` does not pull `p50`/`p95` toward `0` (pinned in Task 2).

---

### Task 1: Message Contract Schema, Fixtures, and Worker Protocol

**Files:**
- Modify: `packages/contracts/schema/message.v0.schema.json`
- Modify: `tests/fixtures/messages/valid.json`
- Modify: `tests/fixtures/messages/invalid.json`
- Modify: `workers/agent/bitbot_worker/protocol.py`
- Modify: `workers/agent/tests/test_process.py`

**Interfaces:**
- Produces schema-validated messages:
  - `voice_turn` (`task_id: null`, payload `{ turn_seq: int >= 1, reason: "speech" | "barge_in" }`)
  - `request` (`input: { kind: "voice", turn_seq?: int >= 1 }`)
  - `media_state` (`task_id: null`, payload `{ mic: "off" | "live" | "muted", screen: "off" | "active" | "paused", timing?: boolean }`)
  - `media_status` (`task_id: null`, payload `{ event: "audio_dropped" | "frame_dropped" | "discontinuity" | "reconnecting" | "reconnected", count: int >= 0, reason?: "backpressure" | "mute" | "pause" | "reconnect" | "go_away" | "stream_error" | "timeout" }`)
  - `timing` (`task_id: string | null`, payload `{ stage: "frame_arrived" | "turn_start" | "speech_end" | "provider_send" | "first_response" | "first_audio" | "first_tool_call" | "reconnect_start" | "reconnect_done", at_ms: number >= 0, media?: "audio" | "frame" | "text", frame_id?: string | null, queue_depth?: int >= 0, dropped_audio?: int >= 0, dropped_frames?: int >= 0 }`)
- Produces Python `protocol.decode(line)` support for `media_state` and `request.input.turn_seq`, plus `SESSION_TYPES` / `DESKTOP_TYPES` updates.

- [ ] **Step 1: Add valid and invalid message fixtures for the new contract messages**

Add one valid fixture each for `voice_turn`, `request` (`kind: "voice"` with `turn_seq`), `media_state`, `media_status`, and `timing` in `tests/fixtures/messages/valid.json`, and invalid fixtures (`voice_turn` with non-null `task_id`, `media_state` with invalid enum, `media_status` with negative `count` or extra field, `timing` with unknown `stage`, `request` voice `turn_seq: 0`) in `tests/fixtures/messages/invalid.json`. Also add a test in `workers/agent/tests/test_process.py` (`test_protocol_decodes_media_state_and_voice_turn_seq`) checking `protocol.decode` accepts valid `media_state` and `request` with `turn_seq`, and rejects invalid `media_state` / `turn_seq: 0` with `MalformedMessage`.

- [ ] **Step 2: Run contract and protocol tests to verify they fail**

Run:
`npm test`
`.venv\Scripts\python.exe -m unittest tests.test_process.ProcessTests.test_protocol_decodes_media_state_and_voice_turn_seq -v` (in `workers/agent`)
Expected: FAIL (schema rejects new message types; `protocol.decode` rejects `media_state`).

- [ ] **Step 3: Update `packages/contracts/schema/message.v0.schema.json` and `workers/agent/bitbot_worker/protocol.py`**

Update `type.enum`, `allOf` `task_id` rules (`voice_turn`, `media_state`, `media_status` require `task_id: null`; `timing` allows `string` or `null`), and per-type `payload` schemas with `additionalProperties: false`. Update `DESKTOP_TYPES` (`{"request", "frame", "tool_result", "cancel", "shutdown", "media_state"}`) and `SESSION_TYPES` (`{"frame", "shutdown", "ready", "media_state", "voice_turn", "media_status"}`) and validate `media_state` (`mic`, `screen`, optional bool `timing`) and optional `turn_seq` (`int >= 1`, not `bool`) in `protocol.decode`.

- [ ] **Step 4: Run contract, repo, and protocol tests to verify they pass**

Run:
`npm test`
`.venv\Scripts\python.exe -m unittest discover -s tests/contracts -p "test_*.py"`
`Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest tests.test_process -v; Pop-Location`
Expected: PASS across all Node and Python contract/protocol checks.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/schema/message.v0.schema.json tests/fixtures/messages/valid.json tests/fixtures/messages/invalid.json workers/agent/bitbot_worker/protocol.py workers/agent/tests/test_process.py
git commit -m "feat(contracts): add voice_turn, media_state, media_status and timing messages (#80)"
```

---

### Task 2: Opt-In Desktop Timing Logger & Summary Script (`#22` + `#80`)

**Files:**
- Create: `apps/desktop/main/timing-log.ts`
- Create: `scripts/timing-summary.mjs`
- Create: `apps/desktop/test/timing-log.test.mjs`
- Create: `tests/repo/timing-summary.test.mjs`

**Interfaces:**
- Produces in `apps/desktop/main/timing-log.ts` (no Electron import):
  - `export type TimingStage = "frame_capture" | "frame_sent" | "audio_dropped" | "request_sent" | "speech_end" | "proposal_shown" | "stop_detected" | "playback_silenced" | "overlay_display" | "verified_action" | "frame_arrived" | "turn_start" | "provider_send" | "first_response" | "first_audio" | "first_tool_call" | "reconnect_start" | "reconnect_done";`
  - `export interface TimingMeta { machine: { platform: string; release: string; arch: string; cpus: number; node: string; electron?: string }; network: string; provider: { session: "fake" | "gemini_live"; model?: string }; }`
  - `export interface TimingRecordInput { domain: "desktop" | "worker"; tsMs: number; stage: TimingStage; taskId?: string | null; frameId?: string | null; media?: "audio" | "frame" | "text"; queueDepth?: number; droppedAudio?: number; droppedFrames?: number; }`
  - `export class TimingLog { constructor(path: string | undefined, meta: TimingMeta); get enabled(): boolean; record(event: TimingRecordInput): void; close(): void; }`
- Produces `scripts/timing-summary.mjs`: CLI reading JSONL file path (`process.argv[2]`), printing machine/network/provider metadata, per-stage `n`, `p50`, `p95` ms within each monotonic clock domain, local capture FPS vs provider send FPS, max `queue_depth`, and total `dropped_audio` / `dropped_frames`; exports `summarizeTimingLines(lines: string[])` for unit testing.

- [ ] **Step 1: Write failing tests for `TimingLog` privacy/opt-in and `summarizeTimingLines` spans/cadence**

In `apps/desktop/test/timing-log.test.mjs`, assert:
1. When `path` is `undefined`, `new TimingLog(undefined, meta)` has `enabled === false` and writes nothing.
2. When `path` is set, `TimingLog` writes one `meta` line (excluding hostnames/usernames/paths/keys) and allowlisted `event` lines (`domain`, `ts_ms`, `stage`, `task_id`, `frame_id`, `media`, `queue_depth`, `dropped_audio`, `dropped_frames`), ignoring extra properties (`text`, `pcm`, `jpeg`, `token`, `path`) even if passed via an unsafe cast.
In `tests/repo/timing-summary.test.mjs`, feed synthetic JSONL events across desktop and worker domains (including incomplete turns lacking `first_audio`/`playback_silenced` and multiple `frame_capture`/`provider_send` ticks) and assert:
1. `p50`/`p95` and sample counts `n` ignore incomplete spans instead of counting them as `0`.
2. Desktop spans (`frame_capture -> frame_sent`, `request_sent -> proposal_shown`, `speech_end -> proposal_shown`, `stop_detected -> playback_silenced`) and worker spans (`frame_arrived -> provider_send`, `turn_start -> first_response`, `turn_start -> first_audio`, `turn_start -> first_tool_call`, `speech_end -> first_audio`, `reconnect_start -> reconnect_done`) never mix across domains.
3. Local capture FPS vs provider send FPS, max `queue_depth`, and max/total `dropped_audio` / `dropped_frames` match expected values.

- [ ] **Step 2: Run the new tests to verify they fail**

Run:
`node --test "tests/repo/timing-summary.test.mjs"`
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/timing-log.test.mjs"`
Expected: FAIL (modules do not exist yet).

- [ ] **Step 3: Implement `apps/desktop/main/timing-log.ts` and `scripts/timing-summary.mjs`**

`TimingLog` validates `tsMs >= 0`, formats finite rounded timestamps, picks strictly allowlisted fields, and appends NDJSON synchronously or via an open stream (flushed/closed cleanly on `close()`). `summarizeTimingLines` computes exact `p50`/`p95` via nearest-rank/linear percentile on sorted non-negative deltas, tracks cumulative or max drop counters safely, and handles 0/1-frame sessions without `NaN`/`Infinity`.

- [ ] **Step 4: Run tests to verify they pass**

Run:
`node --test "tests/repo/timing-summary.test.mjs"`
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/timing-log.test.mjs"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/main/timing-log.ts scripts/timing-summary.mjs apps/desktop/test/timing-log.test.mjs tests/repo/timing-summary.test.mjs
git commit -m "feat(timing): add opt-in monotonic timing logger and p50/p95 summary script (#22, #80)"
```

---

### Task 3: Desktop MediaClient Bounded Queues, Immediate Mute Drain & Latest-Frame Slot

**Files:**
- Modify: `apps/desktop/main/media-client.ts`
- Modify: `apps/desktop/main/desktop-capture.ts`
- Modify: `apps/desktop/test/media-client.test.mjs`
- Modify: `apps/desktop/test/desktop-capture.test.mjs`

**Interfaces:**
- Produces in `apps/desktop/main/media-client.ts`:
  - `export const MAX_QUEUED_AUDIO_BYTES = 32 * 1024;` (~1 s of 16 kHz PCM; update existing `64 * 1024` assertion in `media-client.test.mjs`)
  - `MediaDropInfo = { kind: "audio" | "frame"; reason: "backpressure" | "mute" | "pause"; count: number; queueDepth: number }`
  - `MediaClientEvents.drop?(info: MediaDropInfo): void`
  - `MediaClientOptions.maxQueuedAudioBytes?: number`
  - `MediaClient.clearAudioQueue(): number`
  - `MediaClient.clearPendingFrame(): boolean`
  - `MediaClient.audioQueueLength: number`
- Produces in `apps/desktop/main/desktop-capture.ts`:
  - `DesktopCaptureOptions.captureRecorded?(metadata: FrameMetadata): void` (called with `{ frame_id, captured_at_ms, displays }` whenever a non-identical/forced snapshot is produced before/regardless of transport backpressure, so local capture cadence is accurate).
  - `DesktopCapture.stop()` clears `lastSent = undefined` and `refreshPending = false` and ensures any in-flight `capture()` resolution is discarded.

- [ ] **Step 1: Write failing tests in `media-client.test.mjs` and `desktop-capture.test.mjs`**

In `apps/desktop/test/media-client.test.mjs`:
1. `test("audio queue drops oldest queued chunks under backpressure and reports discontinuity")`: use a slow/buffered TCP flow or `maxQueuedAudioBytes` (`6400`), push 5 chunks behind an in-flight write, assert newest chunks survive, oldest are dropped, `dropped.micAudio` increments, and `events.drop` fires with `{ kind: "audio", reason: "backpressure", ... }`. (Update the existing `64 KiB` queue test to check `MAX_QUEUED_AUDIO_BYTES` / oldest-drop counting.)
2. `test("clearAudioQueue drops unsent queued audio on mute before it reaches the socket")`: queue chunks behind an in-flight write, call `clearAudioQueue()`, assert discarded count returned, `events.drop` called with `reason: "mute"`, and later chunks never arrive on server.
3. Update `"a frame is dropped, not queued..."` and add `test("pendingFrame keeps only the newest JPEG under slow socket and clearPendingFrame discards it")`: send `f-1` (in flight), `f-2` (enters 1-slot `pendingFrame`), `f-3` (replaces `f-2`, incrementing `dropped.frames === 1` and firing `drop` `{ kind: "frame", reason: "backpressure" }`), assert only `f-1` and `f-3` arrive on server; then repeat with `clearPendingFrame()` while in flight and assert the cleared pending frame does NOT arrive on server.
In `apps/desktop/test/desktop-capture.test.mjs`:
4. `test("stop clears lastSent and refreshPending so resuming sends a fresh frame and discards in-flight capture")`: verify resuming (`new DesktopCapture` or `stop()` behavior) resets `refreshPending` and discards an in-flight capture resolving after `stop()`, and `captureRecorded` fires with monotonic `captured_at_ms`.

- [ ] **Step 2: Run desktop unit tests to verify they fail**

Run:
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/media-client.test.mjs" "apps/desktop/test/desktop-capture.test.mjs"`
Expected: FAIL (`clearAudioQueue`, `clearPendingFrame`, `pendingFrame` replacement, `captureRecorded` not implemented).

- [ ] **Step 3: Implement bounded queue, drain, and latest-frame slot in `media-client.ts` and `desktop-capture.ts`**

In `media-client.ts`, buffer unsent `AUDIO_IN` records in an internal FIFO `audioQueue` drained one write at a time (`pumpAudio()`) up to `maxQueuedAudioBytes`; on overflow, `shift()` the oldest chunk and emit `drop`. Hold `pendingFrame` when `frameInFlight` is true, replacing older `pendingFrame` and emitting `drop` (`reason: "backpressure"`). Implement `clearAudioQueue()` and `clearPendingFrame()`, both also invoked on `close()` / `lose()`. In `desktop-capture.ts`, clear `refreshPending = false` on `stop()` and invoke `captureRecorded` when a snapshot is eligible to send.

- [ ] **Step 4: Run desktop unit tests to verify they pass**

Run:
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/media-client.test.mjs" "apps/desktop/test/desktop-capture.test.mjs"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/main/media-client.ts apps/desktop/main/desktop-capture.ts apps/desktop/test/media-client.test.mjs apps/desktop/test/desktop-capture.test.mjs
git commit -m "feat(desktop): bound media client audio queue, drain on mute, and keep latest pending frame (#80)"
```

---

### Task 4: Worker Coordination for Voice Turns, Metadata Merge, Media State & Timing

**Files:**
- Modify: `workers/agent/bitbot_worker/live.py`
- Modify: `workers/agent/bitbot_worker/worker.py`
- Modify: `workers/agent/bitbot_worker/fake_live.py`
- Modify: `workers/agent/tests/test_worker.py`

**Interfaces:**
- Produces in `workers/agent/bitbot_worker/live.py`:
  - `EventKind` adds `"voice_turn"`, `"media_status"`, `"timing"`.
  - `LiveEvent` adds optional fields `turn_seq: int = 0`, `reason: str = ""`, `status_event: str = ""`, `count: int = 0`, `stage: str = ""`, `at_ms: float = 0.0`, `media: str | None = None`, `queue_depth: int | None = None`, `dropped_audio: int | None = None`, `dropped_frames: int | None = None`.
  - `LiveSession` adds `async def set_media_state(self, mic: str, screen: str, timing: bool = False) -> None`.
- Produces in `workers/agent/bitbot_worker/worker.py`:
  - Handles `media_state` desktop message, forwards to `session.set_media_state(mic, screen, timing)`.
  - Stores bounded frame metadata cache (`_frame_meta`, max 16) keyed by `frame_id`, merges with `on_frame_image`, passes `(frame_id, jpeg, meta)` or sets metadata cleanly; drops/ignores `FRAME` when `screen != "active"` (once `media_state` has been received).
  - Buffers pending `voice_turn` events and worker `timing` events by `turn_seq` (bounded cap, e.g., 256 events per pending turn), emits `voice_turn` (`turn_seq`, `reason`), flushes under `task_id` upon `request(task_id, { kind: "voice", turn_seq })`, and discards unapproved pending turns on `cancel`, typed `request`, or `mic != "live"`.
  - Emits schema-valid `media_status` and `timing` (only when `timing_enabled` is true) messages.

- [ ] **Step 1: Write failing tests in `workers/agent/tests/test_worker.py`**

Add tests covering:
1. `test_voice_turn_buffers_until_authorized_request_then_flushes_with_timing`: scripted/fake session emits `voice_turn` (`turn_seq=1`), `input_transcript`, `output_transcript`, `audio`, `timing(turn_start)`, `turn_complete`; worker emits `voice_turn` first, holds task events until Main sends `request("t-v1", {"kind": "voice", "turn_seq": 1})`, then flushes all events and `timing` tagged with `"t-v1"` (all schema-valid!).
2. `test_unapproved_voice_turn_is_dropped_when_cancelled_or_superseded_by_text`: `voice_turn` followed by `cancel` or typed `request("t-txt", ...)` drops buffered voice-turn events and audio.
3. `test_frame_metadata_and_image_merge_regardless_of_arrival_order_and_clear_on_pause`: `on_frame_image("f-1", b"\xff\xd8")` arriving before `frame("f-1", ...)` (and reverse) preserves `captured_at_ms` and `displays`; `media_state(mic="live", screen="paused")` clears `latest_frame_id` and cached metadata and drops subsequent `on_frame_image`.
4. `test_media_status_and_timing_events_validate_against_schema`: `media_status` and `timing` pass `VALIDATOR` and omit raw media/text.

- [ ] **Step 2: Run worker tests to verify they fail**

Run:
`Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest tests.test_worker -v; Pop-Location`
Expected: FAIL (new `LiveEvent` kinds, `media_state` handling, and `voice_turn` buffering do not exist yet).

- [ ] **Step 3: Implement updates in `live.py`, `fake_live.py`, and `worker.py`**

Keep existing `FakeLiveSession` scripted turn behavior working unchanged for existing tests while adding `set_media_state` tracking (`mic_state`, `screen_state`, `timing_enabled`), `frame_metadata` tracking, and helper support in `FakeLiveSession` / test doubles for `voice_turn` and `media_status`. In `Worker`, keep backward compatibility when `media_state` has never been sent (so existing `test_worker.py` tests calling `on_audio` / `on_frame_image` without `media_state` keep passing!), and enforce strict `mic == "live"` / `screen == "active"` gating once `media_state` is received.

- [ ] **Step 4: Run worker tests to verify they pass**

Run:
`Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest tests.test_worker tests.test_process tests.test_media -v; Pop-Location`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add workers/agent/bitbot_worker/live.py workers/agent/bitbot_worker/worker.py workers/agent/bitbot_worker/fake_live.py workers/agent/tests/test_worker.py
git commit -m "feat(worker): coordinate voice turns, frame metadata merge, media state and timing (#80)"
```

---

### Task 5: Gemini Live Bounded Queues, Continuous Voice/Stop Re-arm & Reconnect Safety

**Files:**
- Modify: `workers/agent/bitbot_worker/gemini_live.py`
- Modify: `workers/agent/tests/test_gemini_live.py`

**Interfaces:**
- Produces in `workers/agent/bitbot_worker/gemini_live.py`:
  - `MAX_WORKER_AUDIO_CHUNKS = 10`
  - `MAX_PROVIDER_QUEUE_ITEMS = 8`
  - `MAX_RECONNECT_ATTEMPTS = 3`
  - `class _BitBotLiveRequestQueue(LiveRequestQueue)` with `purge_media(*, audio: bool = False, frame: bool = False) -> int`
  - `GeminiLiveSession(..., *, max_audio_chunks=..., max_provider_queue=..., max_reconnects=...)`
  - `GeminiLiveSession.set_media_state(mic: str, screen: str, timing: bool = False) -> None`
  - `GeminiLiveSession` emits `voice_turn` when speech/output begins while `_turn is None` (or `barge_in` after `interrupted`), tracks `resumption_handle` from `live_session_resumption_update`, reconnects cleanly on `go_away` / recoverable stream error without replaying buffered media and rejecting orphaned `Runner` tool futures, and re-arms stream immediately after `interrupt()` when `mic == "live"` or `screen == "active"`.

- [ ] **Step 1: Write failing tests in `workers/agent/tests/test_gemini_live.py`**

Add tests using `StubRunner` (keeping all PR #82 tests passing!):
1. `test_concurrent_audio_frames_and_voice_turns_on_one_session`: after `start()` + `set_media_state("live", "active", timing=True)`, send audio + two frames (`f-1`, then updated window `f-2` after first response), feed `input_transcription`, `audio`, `draw_diagram`, `turn_complete` from `StubRunner` without calling `start_turn` first; verify `voice_turn` -> `request(voice, turn_seq)` -> diagram proposal references `f-1` then second spoken turn references `f-2`, all on **one** `StubRunner` session (`len(runner.calls) == 1`).
2. `test_slow_provider_queue_bounds_audio_and_keeps_newest_frame`: fill `_queue._queue` past `max_provider_queue`, send bursty audio (> `max_audio_chunks`) and frames (`f-1`, `f-2`, `f-3`); verify audio queue stays bounded (`audio_dropped` + `discontinuity` emitted) and video drops stale outgoing frames keeping only newest frame `f-3` within `FRAME_INTERVAL_S`.
3. `test_mute_purges_queued_audio_and_sends_audio_stream_end_while_screen_continues`: queue audio + frame, call `set_media_state("muted", "active")`; verify uncommitted audio blobs purged from `_queue._queue` and `_audio_queue`, `audio_stream_end=True` sent, `discontinuity` (`reason="mute"`) emitted, while subsequent frames still send.
4. `test_pause_sharing_clears_latest_frame_and_cancels_flush_while_mic_continues`: set `_latest_frame`, call `set_media_state("live", "paused")`; verify `_latest_frame` is `None`, `_frame_flush` cancelled, uncommitted frame blobs purged, and `send_frame_image` is ignored while `send_audio` keeps flowing.
5. `test_stop_rearms_stream_when_live_media_is_active`: with `set_media_state("live", "active")`, run task `a`, send `cancel("a", "stop")`, verify old stream closed, late events dropped, AND a new listening stream immediately opens (`len(runners[1].calls) == 1`) with pre-Stop audio purged and `_latest_frame` primed only if `screen == "active"`; next spoken `input_transcription` works without typing.
6. `test_reconnect_on_go_away_and_stream_drop_honors_consent_and_discards_buffered_media`: emit `live_session_resumption_update(new_handle="h-1")` + `go_away` (and separately a recoverable `ConnectionError`), while old audio/frame blobs sit buffered; verify `reconnecting` -> `reconnected`, `_open_stream` receives `resumption_handle="h-1"`, pre-disconnect audio & frame blobs are discarded (never replayed onto new stream!), `draw_diagram` pending on old `Runner` is rejected cleanly, paused screen stays paused on new connection, and when `max_reconnects` is exceeded or `PermissionError`/fatal error occurs, `session_failed` surfaces cleanly.

- [ ] **Step 2: Run Gemini Live tests to verify they fail**

Run:
`Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest tests.test_gemini_live -v; Pop-Location`
Expected: FAIL on the 6 new tests.

- [ ] **Step 3: Implement `_BitBotLiveRequestQueue`, outbound queues, voice-turn handling, Stop re-arm, and reconnect handling in `gemini_live.py`**

Key implementation rules:
- Check `self._mic_state == "live"` and `self._screen_state == "active"` (preserving compatibility when `set_media_state` was never called in legacy unit tests: default `_media_state_set = False` allows `start_turn` + `send_audio`/`send_frame_image` in direct unit tests while `_media_state_set = True` enforces strict gating!).
- In `_open_stream(resumption_handle=None)`, pass `types.SessionResumptionConfig(handle=resumption_handle)` so ADK and `StubRunner` both receive the resumption token.
- In `_read`, intercept `live_session_resumption_update` (`new_handle`), `go_away` (triggering reconnect when yielded), and recoverable exceptions (`ConnectionError`, `TimeoutError`, `OSError`) up to `max_reconnects`, breaking out safely when `self._closed` or `queue is not self._queue` (retired by Stop).
- Emit `timing` `LiveEvent`s (`frame_arrived` via Worker, `turn_start`, `speech_end`, `provider_send`, `first_response`, `first_audio`, `first_tool_call`, `reconnect_start`, `reconnect_done`) when `self._timing_enabled`.
- Run `_sender_task` draining `_audio_queue` and `_latest_frame` smoothly whenever `_queue._queue.qsize() < self._max_provider_queue`.

- [ ] **Step 4: Run all worker tests to verify they pass**

Run:
`Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest discover -s tests -t . -v; Pop-Location`
Expected: PASS (all existing + new tests pass, 0 skips when `.venv` live deps installed).

- [ ] **Step 5: Commit**

```bash
git add workers/agent/bitbot_worker/gemini_live.py workers/agent/tests/test_gemini_live.py
git commit -m "feat(worker): add bounded media queues, voice turns, stop re-arm and reconnect safety (#80)"
```

---

### Task 6: Desktop IPC, WorkerBridge Voice-Turn & Media-State Authority, and Main Integration

**Files:**
- Modify: `apps/desktop/shared/ipc.ts`
- Modify: `apps/desktop/shared/sharing.ts`
- Modify: `apps/desktop/preload/preload.ts`
- Modify: `apps/desktop/main/worker-bridge.ts`
- Modify: `apps/desktop/main/main.ts`
- Modify: `apps/desktop/test/bridge.test.mjs`
- Modify: `apps/desktop/test/sharing.test.mjs`
- Modify: `apps/desktop/test/worker-bridge.test.mjs`
- Modify: `apps/desktop/test/fixtures/fake-worker.mjs`

**Interfaces:**
- Produces in `apps/desktop/shared/ipc.ts`:
  - `ScreenDestination = "gemini" | "local"`, `ScreenState = "off" | "active" | "paused"`, `ScreenStatus = { state: ScreenState; to: ScreenDestination }`
  - `MediaNotice = { event: "audio_dropped" | "frame_dropped" | "discontinuity" | "reconnecting" | "reconnected"; count: number; reason?: string }`
  - `CHANNELS` updates: replaces `screenSharing` with `screenStatus: "bitbot:screen-status"`, adds `setScreenPaused: "bitbot:set-screen-paused"`, `playbackFlushed: "bitbot:playback-flushed"`.
  - `EVENTS` updates: replaces `sharing` with `screen: "bitbot:screen"`, adds `mediaNotice: "bitbot:media-notice"`.
  - `BitBotApi`: `screenStatus(): Promise<ScreenStatus>`, `setScreenPaused(paused: boolean): Promise<void>`, `playbackFlushed(): void`, `onScreenStatus(cb)`, `onMediaNotice(cb)`.
- Produces in `apps/desktop/shared/sharing.ts`:
  - `screenSharingLine(screen: ScreenStatus): string`
  - `micSharingLine(mic: MicStatus): string`
- Produces in `apps/desktop/main/worker-bridge.ts`:
  - `BridgeOptions.canAcceptVoiceTurn?: () => boolean`
  - `BridgeOptions.timing?: TimingLog`
  - `WorkerBridge.sendMediaState(state: { mic: MicState; screen: ScreenState; timing?: boolean }): boolean`
  - Handles `voice_turn` (authorizes if `canAcceptVoiceTurn()` and state allows; mints `task_id`, sets `active`, flushes on `barge_in`, sends `request` `{ kind: "voice", turn_seq }`), `media_status`, `timing` (forwarded to `TimingLog`), and records desktop `request_sent`, `speech_end` (typed), `proposal_shown`, `stop_detected`, `playbackFlushed()`.

- [ ] **Step 1: Write failing desktop tests (`bridge.test.mjs`, `sharing.test.mjs`, `worker-bridge.test.mjs`)**

1. `sharing.test.mjs`: test `screenSharingLine` for `{ state: "active" | "paused" | "off", to: "gemini" | "local" }` and `micSharingLine` for `{ state: "live" | "muted" | "off", to: "gemini" | "local" }`.
2. `worker-bridge.test.mjs` + `fake-worker.mjs`:
   - Add `"voice-turn"` and `"barge-in"` scenarios to `fake-worker.mjs`.
   - Test `voice_turn` accepted when `listening` + `canAcceptVoiceTurn() === true` -> sends `request(t-1, { kind: "voice", turn_seq: 1 })` and receives diagram/speech/complete.
   - Test `voice_turn` rejected/ignored when `canAcceptVoiceTurn() === false` (muted/off) or `stopping`.
   - Test `voice_turn` with `reason: "barge_in"` while `working` flushes playback, cancels previous task (`superseded`), and starts new voice task.
   - Test `sendMediaState` validates against `@bitbot/contracts`, and `media_status` / `timing` messages reach callbacks / `TimingLog` without private data.
   - Test `bridge.recordPlaybackFlushed()` logs `playback_silenced` for active/just-stopped task.
3. `bridge.test.mjs`: existing dynamic `CHANNELS`/`EVENTS` sync check automatically verifies `preload.ts` matches `shared/ipc.ts`!

- [ ] **Step 2: Run desktop tests to verify they fail**

Run:
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/bridge.test.mjs" "apps/desktop/test/sharing.test.mjs" "apps/desktop/test/worker-bridge.test.mjs"`
Expected: FAIL.

- [ ] **Step 3: Implement IPC, `sharing.ts`, `preload.ts`, `worker-bridge.ts`, and `main.ts` integration**

In `main.ts`:
- Track `consent = { screen, mic }`, `screenPaused`, `timingLog` (created from `BITBOT_TIMING_LOG`).
- Update `screenStatus()` / `setScreenPaused(paused)`:
  - Pausing (`paused === true`): stops `DesktopCapture`, calls `media?.clearPendingFrame()`, updates `ScreenStatus` to `"paused"`, calls `bridge.sendMediaState(...)`.
  - Resuming (`paused === false`): only allowed when `consent.screen === true`, `shareTarget !== null`, and `media?.connected`; starts a fresh `DesktopCapture`, sets `ScreenStatus` to `"active"`, calls `bridge.sendMediaState(...)`.
- On `setMuted(muted)`: updates `MicSession`, if `muted` calls `media?.clearAudioQueue()`, sends `bridge.sendMediaState(...)` — leaving `DesktopCapture` running if active!
- Wire `MediaClient.events.drop` to `timingLog.record({ domain: "desktop", stage: "audio_dropped", ... })` and `EVENTS.mediaNotice`.
- Wire `CHANNELS.playbackFlushed` -> `bridge?.recordPlaybackFlushed()`.
- Close `timingLog` cleanly on `before-quit` / session shutdown.

- [ ] **Step 4: Run desktop tests and typecheck to verify they pass**

Run:
`npm run typecheck -w @bitbot/desktop`
`npm run build -w @bitbot/desktop && node --test "apps/desktop/test/*.test.mjs"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/shared/ipc.ts apps/desktop/shared/sharing.ts apps/desktop/preload/preload.ts apps/desktop/main/worker-bridge.ts apps/desktop/main/main.ts apps/desktop/test/bridge.test.mjs apps/desktop/test/sharing.test.mjs apps/desktop/test/worker-bridge.test.mjs apps/desktop/test/fixtures/fake-worker.mjs
git commit -m "feat(desktop): wire voice turns, pause sharing, mute queue drain and timing log (#80)"
```

---

### Task 7: Bar UI Controls, Separate Indicators, Playback Flush Ack & Docs

**Files:**
- Modify: `apps/desktop/renderer/src/speech/playback.ts`
- Modify: `apps/desktop/renderer/src/Bar.tsx`
- Modify: `apps/desktop/test/renderer/bar.test.tsx`
- Modify: `apps/desktop/test/speech.test.mjs`
- Modify: `docs/m1/architecture.md`
- Modify: `docs/m1/ui-spec.md`
- Modify: `docs/m1/media-channel.md`
- Modify: `workers/agent/README.md`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Produces in `apps/desktop/renderer/src/speech/playback.ts`:
  - `startPlayback(options?: { onFlushed?: () => void }): SpeechPlayback` (calls `onFlushed?.()` after `flush()` clears `pending` and posts `{ type: "flush" }` to `AudioWorklet`).
- Produces in `apps/desktop/renderer/src/Bar.tsx`:
  - Separate `#screen-status` (`screenSharingLine(screen)`) and `#mic-status` (`micSharingLine(mic)`) status elements.
  - `#share` button (`"Pause sharing"` when active, `"Resume sharing"` when paused, `"Screen off"` disabled when off; `aria-pressed={screen.state === "paused"}`).
  - `onMediaNotice` updates `#notice` with safe fixed-string status updates (`reconnecting`, `reconnected`, dropped counts).
  - Calls `window.bitbot.playbackFlushed()` via `startPlayback({ onFlushed: () => window.bitbot.playbackFlushed() })`.

- [ ] **Step 1: Write failing renderer & playback tests in `bar.test.tsx` and `speech.test.mjs`**

Update `apps/desktop/test/renderer/bar.test.tsx`:
1. Add `screenStatus`, `setScreenPaused`, `playbackFlushed`, `onScreenStatus`, `onMediaNotice` to `makeBitbot()`.
2. Replace combined `"Sharing indicator text"` test with separate indicator assertions: `#screen-status` and `#mic-status` render independently (e.g., screen `"Sharing all displays with Gemini"` stays visible while mic toggles `"Mic live · Gemini"` <-> `"Mic muted"` <-> `"Mic off"`).
3. Add `"Pause sharing toggles screen capture without muting mic or blocking text input"` test: click `#share`, assert `bitbot.setScreenPaused(true)` called, update screen status to `"paused"`, verify `#share` has `aria-pressed="true"`, mic status stays `"Mic live · Gemini"`, `#ask-text` stays enabled, then click again to resume (`setScreenPaused(false)`).
4. Add `"Media notice shows safe drop/reconnect updates"` test.
5. Verify `startPlayback` mock / `onFlushed` behavior in `bar.test.tsx` / `speech.test.mjs` (`flush` calls `onFlushed` -> `playbackFlushed`).

- [ ] **Step 2: Run renderer tests to verify they fail**

Run:
`npm test -w @bitbot/desktop`
Expected: FAIL on the updated `bar.test.tsx` assertions.

- [ ] **Step 3: Implement `playback.ts`, `Bar.tsx`, and update documentation + `CHANGELOG.md`**

Update `playback.ts` and `Bar.tsx` cleanly using `docs/m1/ui-spec.md` accessibility rules (`aria-pressed`, `role="status"`, keyboard focus order). Update `docs/m1/architecture.md`, `docs/m1/ui-spec.md`, `docs/m1/media-channel.md`, `workers/agent/README.md`, and `CHANGELOG.md` (`## [Unreleased]`) to reflect separate mic/screen indicators, Pause sharing, voice turns, bounded queues, reconnect behavior, and `BITBOT_TIMING_LOG` + `scripts/timing-summary.mjs`.

- [ ] **Step 4: Run full verification suite across all packages + smoke test + formatting**

Run all CI checks from repository root:
```powershell
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
Push-Location workers/agent; ..\..\.venv\Scripts\python.exe -m unittest discover -s tests -t .; Pop-Location
npm run typecheck -w @bitbot/desktop
npm test -w @bitbot/desktop
npm run smoke -w @bitbot/desktop
```
Also verify timing summary script end-to-end on a synthetic timing run (with `BITBOT_TIMING_LOG` in temp) and run formatting/lint checks (`ruff`, `prettier`, `pre-commit` or equivalent checks) + `npm run review -- --delegate` before opening/reporting completion.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/renderer/src/speech/playback.ts apps/desktop/renderer/src/Bar.tsx apps/desktop/test/renderer/bar.test.tsx apps/desktop/test/speech.test.mjs docs/m1/architecture.md docs/m1/ui-spec.md docs/m1/media-channel.md workers/agent/README.md CHANGELOG.md
git commit -m "feat(desktop): separate mic and screen status, add pause sharing and docs (#80)"
```
