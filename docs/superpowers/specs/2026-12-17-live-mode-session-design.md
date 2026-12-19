# Continuous Live Audio & Video Session (#80)

Status: reviewed design ready for user approval (Option 1 — M1 live streaming, controls, reconnect safety, and opt-in measurements).

## 1. Intent and Why

Make BitBot listen and observe the Windows desktop continuously throughout a user-approved live session—including while it speaks or across window changes—without restarting capture, requiring typed prompts to start voice turns, or requesting individual screenshots.

BitBot already has 16 kHz mic capture (#12), 1 FPS multi-display JPEG capture (#11), a loopback binary media channel (#10), 24 kHz speech playback (#13), and Stop turn isolation (#21). Today those pieces do not form a continuous hands-free loop: spoken turns are dropped unless a typed request is active, `Stop` closes the ADK live stream until the next typed request, mic and screen status are merged into one line, there is no pause-sharing control, outbound queues lack backpressure/drop reporting and immediate Mute drain, reconnect handling (`#20`) is untested, and opt-in latency/cadence logging (`#22`) does not exist yet.

## 2. Scope: Goals, Non-Goals, and Anti-Goals

### Goals (Option 1)
1. **Continuous bidirectional live session & voice turns:** Keep one live session listening from session start through spoken/typed turns and immediately re-armed after `Stop`, mapping spoken utterances to desktop-authorized `task_id`s while preserving `#21` late-event isolation.
2. **Independent mic & screen controls + separate status:** Display mic and screen sharing states separately in the BitBot bar; add **Pause sharing** / **Resume sharing** when screen consent was granted without interrupting mic audio or typed input.
3. **Bounded queues, backpressure & immediate revocation/mute drain:** Bound audio and frame queues in both desktop main and the Python worker; keep one latest-frame slot (preserving `frame_id`, monotonic `captured_at_ms`, display `bounds`, and `scale_factor`); drop outgoing stale frames under slow transport; report dropped chunks/frames and discontinuities; on Mute, immediately drain queued unsent audio while leaving permitted screen sharing active; on Pause sharing or End Session, immediately clear buffered frames.
4. **Reconnect & consent guarantees (`#20`, `#43`):** Handle `GoAway` / session resumption / recoverable disconnects without losing active state, re-check current consent/pause/mute state before resuming sends, and never replay pre-disconnect buffered media.
5. **Opt-in monotonic measurements (`#22`, `#80` #6):** Record opt-in local timing (frame capture, provider send, first response, Stop-to-silence, plus extension points for `overlay_display` and `verified_action`), queue depth, and dropped counts, plus a script reporting `p50`/`p95` and local-vs-provider frame cadence with machine, network, and provider labels.

### Non-Goals (explicitly deferred from this change)
- **Windows UI Automation click driver, foreground UIA inspection, and post-action verification (`#78`, `#31`, `#35`–`#37`):** Deferred to M3, though the timing schema/logger reserves `overlay_display` and `verified_action` stage names for those milestones to emit.
- **Click-through annotation overlay (`#30`):** Deferred to M2.
- **Windows credential store key setup UI (`#17`):** Uses existing `GOOGLE_API_KEY` / `GEMINI_API_KEY` environment configuration.
- **Password-field / blocked-app auto-privacy pause (`#44`):** Deferred to M4.

### Anti-Goals
- Never let the worker or model mint `task_id` or authorize desktop/media actions; Electron main stays the sole authority.
- Never write raw PCM audio, JPEG images, transcripts, usernames in paths, or API keys to logs or timing files.
- Never replay pre-mute audio, pre-pause frames, or pre-disconnect buffered media after Mute, Pause sharing, Stop, or Reconnect.
- Never treat incomplete timing spans as `0 ms` or conflate simulated fake-session timings with real Windows + Gemini Live measurements.

## 3. Constraints

- **Process & security rules (`docs/m1/architecture.md`, `apps/desktop/main/security.ts`):** Renderer remains sandboxed (`contextIsolation: true`, `nodeIntegration: false`, `connect-src 'none'`). Sandboxed preload (`preload.ts`) may only `require("electron")` and repeats channel literals checked by `test/bridge.test.mjs`. Bar window retains `setContentProtection(true)`.
- **Contracts first (`CONTRIBUTING.md`):** Schema changes in `packages/contracts/schema/message.v0.schema.json` ship in the same change with valid and invalid fixtures in `tests/fixtures/messages/` checked by both Node and Python tests.
- **Offline CI testability:** All automated tests run without a Gemini API key or physical mic/display hardware using `FakeLiveSession`, ADK `StubRunner`, local loopback sockets, and synthetic audio/JPEGs.
- **Single version & formatting:** All four package manifests keep the same version; pre-commit hooks (Prettier, Ruff, gitleaks, check-jsonschema, LF line endings) must pass.

## 4. Approaches Considered

1. **Pre-allocated `voice` task in Main on session start:** Main sends `request(kind="voice")` immediately at `ready`. *Rejected:* breaks `listening` vs `working` bar state (the bar would display `Working...` with `Stop` enabled while idle) and conflicts with typed `sendText` superseding.
2. **Worker-minted `task_id` for voice turns:** Worker assigns task IDs when speech starts. *Rejected:* violates `AGENTS.md` ("Electron main is in charge" of task IDs and authorization).
3. **Worker-proposed `voice_turn` + Desktop-authorized `request` + Authoritative `media_state` (Chosen):**
   - Worker signals `voice_turn` when open-mic speech/reply begins on the live stream; Main mints `task_id` and answers with `request(kind="voice", turn_seq)` if permitted and unmuted, while Main also sends authoritative `media_state` (`mic`, `screen`) so the worker enforces mute/pause/consent locally on queues and across reconnects.
   - *Tradeoff:* Adds ~1 local IPC/pipe hop (< 1 ms) before voice-turn events flush to the renderer; solved cleanly by bounded turn-event buffering in the worker until `request` arrives.
4. **Two-process timing file writes vs Main-owned single timing writer (Chosen: Main-owned):**
   - Worker emits lightweight `timing` telemetry messages (monotonic timestamp + stage + counts, no private text/media) when timing is enabled; Electron main records desktop and worker stages into one JSONL file (`BITBOT_TIMING_LOG`). Avoids Windows file-locking/interleaving across two processes and enforces one privacy sanitizer before disk write.

## 5. Design Specification

### 5.1 Contract Additions (`packages/contracts/schema/message.v0.schema.json`)

Add four message types and extend `request.payload.input`:

| Message | Direction | `task_id` | Payload | Purpose |
| --- | --- | --- | --- | --- |
| `voice_turn` | worker -> desktop | `null` | `{ "turn_seq": int >= 1, "reason": "speech" \| "barge_in" }` | Worker proposes a new spoken turn detected by the live session. |
| `request` (`voice`) | desktop -> worker | `string` | `{ "input": { "kind": "voice", "turn_seq"?: int >= 1 } }` | Existing `voice` input gains optional `turn_seq` (backward-compatible). |
| `media_state` | desktop -> worker | `null` | `{ "mic": "off" \| "live" \| "muted", "screen": "off" \| "active" \| "paused", "timing"?: boolean }` | Main's authoritative consent/mute/pause state and opt-in worker timing flag. |
| `media_status` | worker -> desktop | `null` | `{ "event": "audio_dropped" \| "frame_dropped" \| "discontinuity" \| "reconnecting" \| "reconnected", "count": int >= 0, "reason"?: "backpressure" \| "mute" \| "pause" \| "reconnect" \| "go_away" \| "stream_error" \| "timeout" }` | Fixed-enum diagnostics (no free-text/model strings). |
| `timing` | worker -> desktop | `string \| null` | `{ "stage": "frame_arrived" \| "turn_start" \| "speech_end" \| "provider_send" \| "first_response" \| "first_audio" \| "first_tool_call" \| "reconnect_start" \| "reconnect_done", "at_ms": number >= 0, "media"?: "audio" \| "frame" \| "text", "frame_id"?: string \| null, "queue_depth"?: int >= 0, "dropped_audio"?: int >= 0, "dropped_frames"?: int >= 0 }` | Opt-in monotonic worker timestamps and queue counters. |

Update `workers/agent/bitbot_worker/protocol.py` (`DESKTOP_TYPES`, `SESSION_TYPES`, payload checks), `apps/desktop/main/worker-bridge.ts` (`FROM_WORKER`, validation/callbacks), and add valid + invalid fixtures in `tests/fixtures/messages/`.

### 5.2 Desktop Consent, Pause Sharing, and Separate Bar Status (`apps/desktop`)

1. **Consent (`apps/desktop/main/consent.ts`, `main.ts`):**
   - Keep the existing per-session consent dialog before starting. Media (`MicSession`, `DesktopCapture`) still only starts after consent and `ready.media` connection.
   - Track session consent (`consent = { screen, mic }`) and pause state (`screenPaused = false`) in main.
2. **Screen status model & IPC (`shared/ipc.ts`, `shared/sharing.ts`, `preload/preload.ts`, `main.ts`):**
   - Replace/expand screen status to `ScreenStatus = { state: "off" | "active" | "paused"; to: "gemini" | "local" }` (matching `MicStatus = { state: "off" | "live" | "muted"; to: "gemini" | "local" }`).
   - Add IPC invoke `setScreenPaused(paused: boolean): Promise<void>` (`bitbot:set-screen-paused`), update `screenStatus(): Promise<ScreenStatus>` / `onScreenStatus(cb)`, and add fire-and-forget `playbackFlushed(): void` (`bitbot:playback-flushed`) for `#22` timing measurement after `playback.flush()` clears the `AudioWorklet`.
   - Main ignores `setScreenPaused(false)` unless `consent.screen === true` and the session is active.
   - Main sends `media_state` to the worker via `WorkerBridge.sendMediaState(...)` on `ready` and on every change to `mic.state` or `screenStatus.state`.
3. **Separate UI indicators & Pause sharing button (`renderer/src/Bar.tsx`, `shared/sharing.ts`, `docs/m1/ui-spec.md`):**
   - Render two distinct status elements in the bar:
     - Screen status (`#screen-status`): `"Sharing all displays with Gemini"` (or `"the local test worker"`), `"Screen sharing paused"`, or `"Screen off"` (while in session; hidden when idle if nothing active, or consistent with `#mic-status`).
     - Mic status (`#mic-status`): `"Mic live · Gemini"` (or `"the local test worker"`), `"Mic muted"`, or `"Mic off"`.
   - Add a **Pause sharing** / **Resume sharing** toggle button (`#share`, `aria-pressed={screen.state === "paused"}`) enabled whenever `inSession && screen.state !== "off"` (when `screen.state === "off"` during a session, disabled and labelled `"Screen off"`).
   - Surface safe non-identifying status notices for discontinuities / dropped media / reconnects (e.g., `"Reconnecting live session…"` or `"Audio delayed; dropped N mic chunks"`), never raw payloads.

### 5.3 Desktop Capture, Media Channel & Mic Queue Bounds (`apps/desktop/main`)

1. **Bounded & Drainable Audio Queue (`media-client.ts`, `mic.ts`, `main.ts`):**
   - Replace direct fire-and-forget `socket.write` for mic audio in `MediaClient` with a bounded internal pending chunk queue (`MAX_QUEUED_AUDIO_BYTES = 32 * 1024`, ~1 s of 16 kHz PCM, configurable in `MediaClientOptions`) that writes one chunk at a time to the socket (`audioInFlight`).
   - If pushing a new chunk would exceed `MAX_QUEUED_AUDIO_BYTES`, drop the **oldest** queued chunk (keeping recent speech low-latency) or reject if `MAX_QUEUED_AUDIO_BYTES` is smaller than one chunk, increment `dropped.micAudio`, mark discontinuity, and invoke a `discontinuity` / `metrics` callback (`onMediaDrop` -> logged without audio and recorded in timing metrics).
   - Add `MediaClient.clearAudioQueue(): number` returning how many queued unsent chunks were discarded.
   - When `MicSession.setMuted(true)` runs (or mic fails/session ends):
     1. Main sets `muted = true` (`MicSession` rejects any in-flight IPC chunks immediately).
     2. Main calls `mediaClient.clearAudioQueue()` to prevent already-queued unsent mic audio from reaching the socket.
     3. Main immediately sends `media_state` (`mic: "muted"`) on stdin to the worker.
     4. Screen sharing (`DesktopCapture`) continues unaffected if permitted and unpaused.
2. **Latest-Frame Slot & Pause/End Clearing (`desktop-capture.ts`, `media-client.ts`):**
   - Keep preserving `{ frame_id, captured_at_ms, displays: [{ display_id, bounds, scale_factor }] }` in `DesktopCapture` and `WorkerBridge.sendFrame`.
   - When `DesktopCapture` tries to send a frame while `MediaClient` has a frame write in flight (`frameInFlight`), instead of dropping silently without tracking, `MediaClient` keeps **at most one pending latest-frame slot** (`pendingFrame: { frameId, jpeg, onDrop }`). If an even newer frame arrives while `frameInFlight` is true and `pendingFrame` is already occupied, overwrite `pendingFrame` with the newer frame (calling `onDrop` for the superseded stale frame and incrementing `dropped.frames`). Once the current socket write finishes, send `pendingFrame` if not cleared!
   - When `setScreenPaused(true)` or `End session` / `closeMedia` runs:
     1. `DesktopCapture.stop()` stops timer and discards any in-flight `capture()` result on resolution (`this.state !== "running"` already checks this; also reset `lastSent = undefined` and `refreshPending = false` so resuming always sends a fresh frame!).
     2. `MediaClient.clearPendingFrame()` clears `pendingFrame` immediately so no queued stale frame writes after pause/revocation.
     3. Main sends `media_state` (`screen: "paused"` or `"off"`).
     4. On `setScreenPaused(false)`, Main creates/restarts `DesktopCapture` (only if `consent.screen` is true) and sends `media_state` (`screen: "active"`).

### 5.4 Worker & Gemini Live Session (`workers/agent/bitbot_worker`)

1. **Frame Metadata Preservation & Synchronization (`worker.py`, `gemini_live.py`):**
   - `Worker` caches recent `frame` metadata keyed by `frame_id` (bounded small LRU/dict, e.g., max 16 entries, cleared on `media_state.screen != "active"` and `close()`).
   - `GeminiLiveSession` stores the latest frame record (`_latest_frame = LatestFrame(frame_id, jpeg, captured_at_ms, displays)`) rather than discarding `send_frame` metadata. Metadata and image bytes arriving on stdin and TCP in either order merge cleanly by `frame_id`.
   - On `media_state` with `screen in ("paused", "off")`:
     - Immediately clear `Worker.latest_frame_id`, metadata cache, and `GeminiLiveSession._latest_frame`, `_frame_flush`, and `model_frame_id = None` (for future priming).
     - Refuse/ignore any stale `FRAME` still arriving on TCP while `screen != "active"`.
2. **Bounded Outbound Worker Queues & Backpressure (`gemini_live.py`):**
   - **Our call (ADK `LiveRequestQueue` integration):** Keep ADK `Runner.run_live()` as decided in `docs/design.md`, and subclass `LiveRequestQueue` as `_BitBotLiveRequestQueue` with:
     1. A bounded outbound dispatcher (`_sender_task`) in `GeminiLiveSession` holding a bounded audio buffer (`_audio_queue`, max `MAX_WORKER_AUDIO_CHUNKS = 10`, ~1 s) and single `_latest_frame` slot, forwarding into `_BitBotLiveRequestQueue` only while `_queue._queue.qsize() < MAX_PROVIDER_QUEUE_ITEMS` (e.g., `8`, configurable in tests).
     2. A `purge_media(audio=..., frame=...)` method on `_BitBotLiveRequestQueue` that synchronously strips uncommitted `AUDIO_IN` / `FRAME` blobs still sitting inside `_queue._queue` whenever Mute, Pause sharing, Stop, or Reconnect occurs—while keeping `_queue._queue` inspection compatible with existing `StubRunner` unit tests (`queued(session)`).
   - **Audio backpressure:** When `_audio_queue` is full under slow transport, pop the oldest chunk (`dropped_audio += 1`), emit `media_status("audio_dropped", reason="backpressure")` + `discontinuity`.
   - **On Mute (`media_state.mic != "live"`):** immediately clear `_audio_queue`, call `_queue.purge_media(audio=True)`, drop any incoming `AUDIO_IN` while `mic != "live"`, emit `media_status("discontinuity", reason="mute")` if chunks were cleared, and enqueue `send_audio_stream_end()` on the open `LiveRequestQueue` if the stream was open and previously live.
   - **Video single latest-frame slot:** paced at `FRAME_INTERVAL_S = 1.0`. If the provider queue is backed up (`_queue._queue.qsize() >= MAX_PROVIDER_QUEUE_ITEMS`) when the interval expires, drop/skip sending the older frame and wait for the newest frame (counting superseded outgoing stale frames as `dropped_frames += 1` and emitting `media_status("frame_dropped", reason="backpressure")`) rather than piling frames into `LiveRequestQueue`.
3. **Continuous Listening, Voice Turns & Stop Isolation (`worker.py`, `gemini_live.py`, `fake_live.py`):**
   - **Listening while idle (`_turn is None`):**
     - `GeminiLiveSession.start()` opens the live stream (`_open_stream()`).
     - When `translate(event)` receives `input_transcription`, `output_transcription`, `audio`, or `draw_diagram` while `_turn is None` (and no pending voice turn is open):
       - Start a local pending voice turn (`turn_seq += 1`), emit `LiveEvent(turn=0, kind="voice_turn", turn_seq=turn_seq, reason="speech")`, and buffer translated events (and opt-in `timing` telemetry stamped with their true occurrence `time.monotonic() * 1000`) for `turn_seq` in a bounded pending list (up to a cap; cleared on close/interrupt/decline).
       - `Worker` emits `voice_turn` (`{ turn_seq, reason }`) to `WorkerBridge`.
       - When `WorkerBridge` authorizes it by sending `request(task_id, { kind: "voice", turn_seq })`, `Worker` maps `turn_seq` -> `task_id` and flushes the buffered events and timing telemetry under `task_id`!
       - If Main instead sends a typed `request` or `cancel`, or `mic != "live"`, `Worker` drops the unapproved pending voice turn.
     - **Barge-in (`interrupted` while a task is active):**
       - When `interrupted` arrives on the live stream during an active task (`_turn is not None`), `Worker` forwards `interrupted` for that task (Main flushes playback). If new `input_transcription` or a new response begins after `interrupted` (without a preceding `turn_complete` or after `turn_complete`), `GeminiLiveSession` proposes a new `voice_turn` (`reason: "barge_in"`), allowing Main to supersede the old task cleanly and mint a new `task_id`.
     - **Stop (`interrupt(turn)`):**
       - Retire the stopped stream immediately (`_queue = None`, `queue.close()`, `_pump.cancel()`, reject pending tool futures, clear `_audio_queue` and pending voice turns) — keeping PR #82's strict zero-leak guarantee.
       - If `media_state` indicates continuous media is active (`mic == "live"` or `screen == "active"`), immediately re-arm a fresh listening stream (`_open_stream()`) so voice turns continue working right after Stop without requiring a typed prompt! Priming `_latest_frame` on the new stream happens **only** if `screen == "active"`. (When `media_state` has not marked media active, e.g., legacy unit tests that call `start_turn` manually, `_open_stream()` opens on `start_turn` as before.)
4. **Reconnect & Consent Safety (`gemini_live.py`, `worker.py`, `workers/agent/README.md`):**
   - Inspect `live_session_resumption_update` (`new_handle`) and `go_away` on ADK `Event`s as well as recoverable stream exceptions (`ConnectionError`, `TimeoutError`, ADK reconnect exhaustion).
   - **Our call (ADK internal resume vs worker-level stream replacement):** In `google-adk==2.16.1`, `run_live_flow()` intercepts `go_away` and transient `ConnectionClosed`/`APIError(1000, 1006, 1011)` internally and resumes inside the same `Runner` when a resumption handle exists (keeping pending tool calls alive). In addition, `GeminiLiveSession` implements worker-level reconnect (up to `MAX_RECONNECT_ATTEMPTS = 3`) when `StubRunner`/stream surfaces `go_away` or when `run_live()` exits with a recoverable stream error:
     1. Emit `media_status("reconnecting", reason="go_away" | "stream_error")` and `timing("reconnect_start")`.
     2. Clear `_audio_queue`, call `_queue.purge_media(audio=True, frame=True)`, cancel `_frame_flush`, and **discard any pre-disconnect buffered media**—never replay audio or frames captured before the disconnect onto the new connection.
     3. When opening a replacement `Runner` (`_open_stream(resumption_handle=self._resumption_handle)`), reject any orphaned pending `draw_diagram` futures from the dead `Runner` cleanly (`_reject_pending("live stream reconnected")`) since ADK binds background tool tasks to the closed `Runner`, while keeping active `self._turn` task correlation intact when resuming before tool execution or during internal ADK resume; fail with `session_failed` if retries exhaust or the error is non-recoverable (e.g., auth/missing key).
     4. Re-check authoritative `media_state` before accepting/sending any new frames or audio—and do **not** replay pre-disconnect `_latest_frame` automatically on reconnect; wait for the next live capture/audio chunk after reconnect while honoring current `screen`/`mic` consent and pause/mute state.
     5. Tag retired stream tasks with `queue` identity so late callbacks/errors from any prior connection are rejected (`queue is not self._queue`).
     6. Emit `media_status("reconnected")` and `timing("reconnect_done")`.

### 5.5 Opt-In Monotonic Measurements & Summary Script (`#22`, `#80` #6)

1. **Timing Logger (`apps/desktop/main/timing-log.ts`):**
   - Activated only when `BITBOT_TIMING_LOG` is set to a file path.
   - Writes NDJSON records (`{ kind: "meta", machine, network, provider, started_at_iso }` and `{ kind: "event", domain, ts_ms, stage, task_id, frame_id, media, queue_depth, dropped_audio, dropped_frames }`).
   - **Desktop stages (`performance.now()` monotonic clock):**
     - `frame_capture` (logged with `ts_ms = metadata.captured_at_ms` and `frame_id` whenever `DesktopCapture` finishes a snapshot and passes it to send, so local capture cadence includes snapshots later dropped by transport backpressure)
     - `frame_sent` (when `MediaClient.sendFrame` & `WorkerBridge.sendFrame` accept and enqueue/dispatch the frame)
     - `audio_dropped` (on desktop audio queue drop/discontinuity, recording `dropped_audio` and `queue_depth`—not per-chunk noise)
     - `request_sent` (when `WorkerBridge` writes `request`, both typed and voice)
     - `speech_end` (recorded on desktop at `sendText` for typed turns; for spoken turns there is no local VAD in M1, so spoken `speech_end` comes from the worker domain below)
     - `proposal_shown` (when `Bar.tsx` / Main emits validated `diagram_proposal` to renderer)
     - `stop_detected` (when `WorkerBridge.stopTask()` begins)
     - `playback_silenced` (**Our call:** logged in Main when the renderer sends fire-and-forget `playbackFlushed()` immediately after `playback.flush()` clears pending audio and posts `{ type: "flush" }` to the `AudioWorklet`; physical speaker cut-off remains a Windows hardware check)
     - Reserved schema/logger stages for M2/M3: `overlay_display`, `verified_action`.
   - **Worker stages (`time.monotonic() * 1000` via `timing` message when `media_state.timing === true`):**
     - `frame_arrived` (when `Worker.on_frame_image` receives `FRAME`, tagged with `frame_id`)
     - `turn_start` (**Our call:** when `Worker._start` binds `task_id` for a typed request, or when `GeminiLiveSession` opens a spoken `voice_turn` buffer, correlated by `task_id`)
     - `speech_end` (when `GeminiLiveSession` observes `input_transcription.finished == True` for a voice turn, correlated by `task_id`)
     - `provider_send` (when `GeminiLiveSession._send_frame_now` sends a frame to `LiveRequestQueue`, tagged with `media: "frame"`, `frame_id`, `queue_depth`, `dropped_frames`, `dropped_audio`; audio chunks do not emit per-chunk `provider_send` lines unless `dropped_audio` changes)
     - `first_response` (first `output_transcript`, `speech`, `audio`, or `tool_call` for `task_id`)
     - `first_audio` (first `audio` chunk for `task_id`)
     - `first_tool_call` (first `tool_call` for `task_id`)
     - `reconnect_start`, `reconnect_done`.
   - **Privacy enforcement:** Strict field allowlist in `timing-log.ts` + no free-form strings, usernames, paths, transcripts, audio bytes, or image bytes.
2. **Summary Script (`scripts/timing-summary.mjs`):**
   - Reads a `.jsonl` timing log, computes intervals strictly within each monotonic clock domain (never subtracting desktop `performance.now()` from Python `time.monotonic()` across processes), drops incomplete spans rather than counting them as `0`, and prints:
     - `machine`, `network`, `provider` metadata
     - Desktop spans (`n`, `p50`, `p95` ms): `frame_capture -> frame_sent` (by `frame_id`), `request_sent -> proposal_shown` (by `task_id`), `speech_end -> proposal_shown` (by `task_id`), `stop_detected -> playback_silenced` (by `task_id`)
     - Worker spans (`n`, `p50`, `p95` ms): `frame_arrived -> provider_send` (by `frame_id`), `turn_start -> first_response`, `turn_start -> first_audio`, `turn_start -> first_tool_call`, `speech_end -> first_audio` (by `task_id`), `reconnect_start -> reconnect_done`
     - Local capture FPS (from `frame_capture` count/duration) vs provider send FPS (from `provider_send` with `media: "frame"` count/duration)
     - Max `queue_depth` and total `dropped_audio` / `dropped_frames`.

## 6. What's Left to the Builder

- Exact buffer sizes/thresholds (`MAX_QUEUED_AUDIO_BYTES`, `MAX_WORKER_AUDIO_CHUNKS`, `MAX_PROVIDER_QUEUE_ITEMS`, `MAX_RECONNECT_ATTEMPTS`) are tunable constants with tests proving boundedness under slow transport.
- Exact UI layout classes for `#screen-status`, `#mic-status`, and `#share` in `Bar.tsx` matching `docs/m1/ui-spec.md` accessibility rules (`aria-pressed`, contrast, keyboard order).
- Updating existing `bar.test.tsx`, `sharing.test.mjs`, and `test_gemini_live.py` assertions where separate indicators or continuous voice-listening behavior supersedes combined-line assumptions, while keeping every security and Stop-isolation guarantee intact.
- Updating `docs/m1/architecture.md`, `docs/m1/ui-spec.md`, `docs/m1/media-channel.md`, `workers/agent/README.md`, and `CHANGELOG.md`.

## 7. Verification Plan

1. **Contract tests:** `npm test` + `python -m unittest discover -s tests/contracts -p "test_*.py"` covering all new message types (`voice_turn`, `media_state`, `media_status`, `timing`, `request.input.turn_seq`) with valid and invalid fixtures.
2. **Worker tests (`workers/agent/tests`):**
   - Concurrent audio, frame input, and streamed output on a single session (`FakeLiveSession` + ADK `StubRunner`).
   - Voice-turn start while idle and barge-in supersede while working.
   - Slow/backpressured provider queue keeps audio & frame queues bounded, preserves newest frame with `frame_id`/`captured_at_ms`/`displays`, and emits `audio_dropped`/`frame_dropped`/`discontinuity`.
   - Mute immediately clears queued audio and sends `audio_stream_end` while leaving screen sharing active.
   - Pause sharing clears `_latest_frame` and cancels flush timer while leaving mic/typing active.
   - `Stop` isolates old turn and immediately re-arms listening when live media is active.
   - Reconnect (`go_away`, resumption update, recoverable drop, and exhausted failure): keeps task across resumption, clears pre-disconnect buffered media, honors current consent/pause/mute, and rejects prior-connection callbacks.
3. **Desktop tests (`apps/desktop`):**
   - `media-client.test.mjs`: bounded audio queue, oldest-drop & discontinuity callback, `clearAudioQueue()` on Mute, single pending latest-frame replacement under slow socket, `clearPendingFrame()` on pause/close.
   - `desktop-capture.test.mjs` & `mic.test.mjs`: pause/resume clearing, mute while screen sharing continues, restart after pause.
   - `worker-bridge.test.mjs`: `voice_turn` authorization (accepted when listening/live, rejected/ignored when muted/off/stopping), `media_state` dispatch, `media_status` & `timing` validation.
   - `bar.test.tsx` & `sharing.test.mjs`: separate screen/mic indicators, Pause/Resume sharing button, Mute button, Stop, End session.
   - `timing-log` + `timing-summary.mjs` tests: zero private content (synthetic token/transcript/audio canary test), incomplete spans omitted from p50/p95, cadence calculation.
4. **Manual Windows 11 live check (run with user's API key on Windows):**
   - Start live session with screen + mic consent, speak English and Hinglish requests, hear spoken response, switch visible window mid-session, verify follow-up references updated window, test Mute + Pause sharing + Stop + End Session, and attach `timing-summary.mjs` output labelled with machine, network, and provider.
