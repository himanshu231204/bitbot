# Desktop architecture (M1)

This page describes how `apps/desktop` is put together and where new M1 code goes. The worker side is described in [DEVELOPMENT.md](../../DEVELOPMENT.md) and the message schema in [`packages/contracts`](../../packages/contracts/schema/README.md).

## Processes

```mermaid
flowchart TB
    subgraph Electron["Electron Desktop App (apps/desktop)"]
        R["Renderer (renderer/src)<br/>bar/ · canvas/ · mic/ · speech/"]
        O["Click-through overlays (overlay/)<br/>desktop drawing · dark arrow cursor"]
        subgraph M["Main Process (main/)"]
            Core["main.ts · security.ts · bar-window.ts"]
            Sess["session/: worker-bridge · media-client<br/>key-store · cost-meter"]
            Cap["capture/: desktop-capture · mic"]
            Mem["memory/: SQLite FTS5 + sqlite-vec"]
            Act["actions/: UIA · click · input · desktop-control<br/>browser-tools · app-launcher · file-editor · stop-keys"]
            Ovl["overlay/: desktop-drawing · pointer-overlay"]
        end
        R <-->|"window.bitbot (preload/preload.ts)"| Core
        Ovl <-->|"paint/clear (preload/overlay*.ts)"| O
        Core --> Sess & Cap & Mem & Act & Ovl
    end

    Act --> Win["Windows UIA · RobotJS · PowerShell (*.ps1)"]
    Act --> Br["Isolated Chromium (Playwright Core)"]
    Sess <-->|"NDJSON stdin/stdout"| W["Python worker (workers/agent)<br/>worker.py · tool_args.py"]
    Sess <-->|"loopback TCP media channel"| W
    W --> G["providers/gemini/ (ADK run_live)"]
    W --> F["fake_live.py / ollama_live.py"]
    G <--> Google[(Google Gemini Live)]
    Mem -. "opt-in embeddings" .-> Google
```

| Process | Folder | Owns | Must not |
| --- | --- | --- | --- |
| Main | `main/` | Worker lifecycle, the active task, Stop, every check on worker proposals, the API key, screen and mic capture permissions, window creation | Trust anything the renderer or worker sends without checking it |
| Preload | `preload/` | The `window.bitbot` API, built with `contextBridge`. One function per allowed action | Expose `ipcRenderer`, Node APIs or a generic `send(channel, ...)` |
| Renderer | `renderer/` | The bar, the canvas, local editing of nodes, in React ([UI stack](ui-stack.md)). Displays what main tells it | Talk to the worker, hold the API key, load remote content |
| Worker | `workers/agent` | The Gemini Live session, transcripts, speech, tool calls turned into proposals | Apply anything to the desktop itself |

## Security rules

These are set in `main/security.ts` and checked by `test/security.test.mjs`. A PR that loosens one must say why in its description.

- Every window uses `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, no `<webview>`.
- One Content Security Policy, sent as a header by main and repeated as a `<meta>` tag: `script-src 'self'`, no inline scripts or styles, no `eval`, `connect-src 'none'`. The renderer never makes network requests; only main and the worker do.
- Navigation is limited to the app's own page. `window.open` is denied; `https:` links open in the user's browser.
- No Chromium permission is granted by default. The one exception is audio capture for the bar's own page, during a session whose user chose the mic (#12). Screen capture goes through main (#11).
- BitBot's own windows call `setContentProtection(true)`, so they are left out of screen capture and the model doesn't see its own bar or drawings.
- The preload script is CommonJS and may only `require("electron")`, because sandboxed preloads can't load other modules. Types come from `shared/` with `import type`.
- The Gemini API key lives in the Windows credential store (#17). Main passes it to the worker as `GEMINI_API_KEY` in the worker's environment only. It never reaches the renderer, logs, crash reports or prompts.

## IPC

Channel names and the `window.bitbot` type live in `shared/ipc.ts`, so main, preload and renderer agree at compile time. To add a call:

1. Add the channel to `CHANNELS` and the method to `BitBotApi` in `shared/ipc.ts`.
2. Add the matching line to `preload/preload.ts`. Repeat the channel string there (preload can't import runtime values); `test/bridge.test.mjs` checks the two lists match.
3. Handle it in `main/` with `ipcMain.handle`. Validate every argument: type, length, and that it refers to the active task.
4. Use it from `renderer/`.

Events from main to renderer (state changes, transcripts, diagrams) use `webContents.send` and a preload `on…(callback)` method that returns an unsubscribe function.

M1 surface:

| Method | Direction | Issue |
| --- | --- | --- |
| `appInfo()` | renderer → main | done |
| `sessionState()`: the current session state, for a page that reloads while a session runs | renderer → main | done (#9) |
| `startSession()`, `endSession()`, `stopTask()` | renderer → main | done (#9) |
| `sendText(text)`: resolves `false` with no session, or empty or over 2,000 characters | renderer → main | done (#9) |
| `onState(cb)`, `onTranscript(cb)`, `onSpeech(cb)`, `onDiagram(cb)`, `onError(cb)` | main → renderer | done (#9) |
| `setMuted(muted)`, `micStatus()` | renderer → main | done (#12) |
| `sendMicAudio(chunk)`: one 3,200-byte chunk, dropped unless the mic is live | renderer → main | done (#12) |
| `micFailed(reason)`: the renderer could not capture, or the mic stopped | renderer → main | done (#12) |
| `onMicStatus(cb)` | main → renderer | done (#12) |
| `screenStatus()`, `setScreenPaused(paused)`, `onScreenStatus(cb)`: separate screen sharing state and Pause / Resume control | renderer ↔ main | done (#80) |
| `onMediaNotice(cb)`: fixed-enum drop, discontinuity, and reconnect notices (`audio_dropped`, `frame_dropped`, `discontinuity`, `reconnecting`, `reconnected`) | main → renderer | done (#80) |
| `playbackFlushed()`: fire-and-forget ack after `playback.flush()` clears queued speech | renderer → main | done (#80) |
| `onSpeechAudio(cb)`: a checked 24 kHz PCM chunk or a playback flush | main → renderer | done (#13) |
| `diagramEdited(diagram)` | renderer → main | planned (#15) |

Additional post-M1 IPC methods live in `shared/ipc.ts`: `setBarView(view)`, `costStatus()` / `onCost(cb)`, `memoryStatus()` / `setMemoryEnabled(enabled)` / `forgetMemory()`, and `apiKeyStatus()` / `setApiKey(key)` / `removeApiKey()`.

Main answers these only for the bar's own page. Errors reach the renderer as a fixed sentence per error code; the worker's own error text can quote model output, so main neither sends it to the renderer nor logs it.

## Task state in main

Main keeps one active task ID. Every worker message carries a `task_id`. Main drops any message whose task is not the active one, **before** it reaches the renderer or the media player. This is the zero-stale-actions rule.

The task ID check is necessary but not enough on its own, because ADK `run_live` events carry no BitBot task ID. On Stop or supersede (including Stop while the just-completed task's buffered speech is still playing), the worker retires that turn's Gemini Live stream, drops late events, queued reader errors and `draw_diagram` calls from it, and opens a fresh conversation primed with the latest captured frame on the next request ([#21](https://github.com/himanshu231204/bitbot/issues/21)). During a continuous live session ([#80](https://github.com/himanshu231204/bitbot/issues/80)), spoken turns arrive from the worker as `voice_turn` proposals; Electron main validates them against the active session and live mic state before minting a `task_id` and sending `request` with `turn_seq`, and rejects them while muted or stopping. A `barge_in` proposal carries `interrupted_task_id`. Main accepts it only for the active task or the last reply eligible for playback. Only an accepted interruption uses the `barge_in` cancellation reason to keep the provider stream for the next voice request. On Stop with live media still active, the worker re-arms listening cleanly. Fake-session and ADK-harness tests verify this isolation; audible cut-off, frame handoff, spoken turn-taking, reconnect behaviour and multi-turn Stop against real Gemini Live on Windows 11 hardware remain to be verified.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Starting: startSession
    Starting --> Listening: worker ready
    Listening --> Working: request (voice or text) → new task_id
    Working --> Working: newer request → cancel(superseded), new task_id
    Working --> Listening: complete
    Working --> Listening: Stop → cancel(stop), task invalid at once
    Listening --> Idle: end session / shutdown
    Starting --> Error: worker exits or session_failed
    Error --> Idle: user dismisses
```

- Stop marks the task invalid locally first, flushes playback, and sends `cancel` (for the active task, or for the just-completed task whose speech may still be playing). It does not wait for `cancel_ack`. The renderer sends `playbackFlushed()` once `playback.flush()` clears queued speech so main can record `playback_silenced` in the opt-in timing log and clear `lastStoppedTask`.
- Main forwards live `media_state` updates (`mic`: `off`/`live`/`muted`, `screen`: `off`/`active`/`paused`) to the worker whenever mic or screen sharing changes, and pauses screen capture immediately without muting the mic or closing the session.
- A `diagram_proposal` is checked against the diagram schema and the active task. Main answers with `tool_result` (`ok: false` and a reason when it rejects it), and only then sends the diagram to the renderer.
- `AUDIO_OUT` records on the media channel are tagged with a task ID and dropped the same way, with one difference: speech from the task that just completed still plays until Stop, a newer request or the end of the session, because its last chunks can arrive on the media socket after `complete` arrives on stdout. Speech from a stopped or replaced task never plays. `WorkerBridge.canPlay(taskId)` answers this for the media client.
- Stop, a newer request, an active task's `interrupted` message, session failure, shutdown and media channel close all make `WorkerBridge` or main emit a playback `flush`. Main forwards checked chunks and flushes in order to the renderer, where the AudioWorklet's jitter buffer drops queued audio and waits for a fresh 100 ms prefill before playing again.

## Dispatch gate, review and takeover

Every action goes through one `DispatchGate` (`main/actions/dispatch-gate.ts`) in the same turn of the event loop as its dispatch, and again after every wait. It answers `allow`, `review` or `refuse`.

- It refuses a stopped or replaced task, a paused gate, a missing permission, an old screen read, a window that changed or moved, a changed account, and any bulk delete. In a **dry run** it refuses everything except drawing and pointing, last of all, so the other checks still apply.
- `risk-rules.ts` names the risk from the control's name and its dialog, in English, Hindi and Hinglish. A risky action needs a **review** (`review.ts`): the bar shows the exact content with a countdown, and an answer counts only for that content. No answer is a no. The worker gets `review_required` so the model waits.
- **Takeover** (`takeover.ts`, Windows): input that BitBot did not make pauses the gate during an action. The worker gets `takeover`, then `resume` when the user gives control back.
- Connector writes use the same gate and review through `main/connectors/connector-review.ts`.
- `ActionLog` keeps the outcome of each action on this computer, without typed text, page text or frames.

## Worker lifecycle

`main/session/worker-bridge.ts` does all of this and has no Electron import, so `test/worker-bridge.test.mjs` drives it with a scripted fake worker (`test/fixtures/fake-worker.mjs`) and once with the Python worker's fake session. `main/session/worker-config.ts` builds the command from these settings:

| Variable | Default |
| --- | --- |
| `BITBOT_SESSION` | Unset: the session chosen in the bar, `fake` at first. `fake`, `gemini_live` (needs the key) or `ollama` overrides and locks that choice |
| `BITBOT_FAST_PATH` | Unset (off). `1` lets main open an app from a complete spoken command, after the actions consent |
| `BITBOT_ASR_MODEL` | Unset (off). Folder of a faster-whisper model for local speech recognition in the worker |
| `BITBOT_LIVE_MODEL` | Unset (worker uses its default `gemini-3.8-live`) |
| `BITBOT_FAKE_SCRIPT` | `tests/fixtures/live/diagram-flow.json` |
| `BITBOT_PYTHON` | `python` on Windows, `python3` elsewhere |
| `BITBOT_WORKER_DIR` | `workers/agent` in this checkout |
| `BITBOT_DESKTOP_DRAW` | On by default on Windows (`0` falls back to the bar's canvas; `1` enables elsewhere for dev) |
| `BITBOT_DESKTOP_ACTIONS` | Unset (off). `1` enables `read_screen`, `show_annotation`, `click_element` and `desktop_input` on Windows |
| `BITBOT_GENERAL_DESKTOP` | Unset (off). `1` (with `BITBOT_DESKTOP_ACTIONS=1`) enables visual `desktop_action` preview |
| `BITBOT_BROWSER_TOOLS` | Unset (off). `1` enables direct Playwright Core browser tools |
| `BITBOT_SESSION_LIMIT_USD` | Unset (no limit). Positive number ends a Gemini Live session when estimated usage reaches it |
| `BITBOT_TIMING_LOG` | Unset (off). Set to a file path to write an opt-in NDJSON monotonic timing log with strict field allowlisting (no audio, frames, transcripts, usernames or keys) |
| `BITBOT_TIMING_NETWORK` | `unknown`. Optional network label written into timing log metadata (e.g. `wifi`, `ethernet`) |

Summarize a timing log with `node scripts/timing-summary.mjs <path-to-timing.jsonl>`, which reports per-stage `n`, `p50`, and `p95` strictly within each monotonic clock domain (desktop vs worker), omits incomplete spans rather than treating them as `0 ms`, and compares local capture FPS vs provider send FPS alongside max queue depth and drop counts. No real Gemini Live latency figures have been measured yet; automated tests use synthetic inputs and offline fake/stub sessions only.

Windows packages start `resources/bitbot-worker/bitbot-worker.exe` with that directory as the working directory. The bundled fake session reads `diagram-flow.json` beside the executable. The installed app ignores the development overrides `BITBOT_PYTHON`, `BITBOT_WORKER_DIR` and `BITBOT_FAKE_SCRIPT`. Both launch paths use the same bridge, media channel and shutdown protocol.

- Main validates every line with `validateMessage`, drops lines that are not JSON or fail the schema, and drops message types only the desktop may send. It also checks every message it writes.
- Main starts the worker with `python -m bitbot_worker --session gemini_live`. In tests and in development without a key, use the fake session, which needs a script: `python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json`, run from `workers/agent` like every worker command. Stdout is protocol only; stderr goes to the log.
- Main waits for `ready`. If `ready.media` is present it connects to the media channel with `main/session/media-client.ts` (see [media-channel.md](media-channel.md)). If that channel closes while the session runs, main ends the session with a recoverable error.
- A worker crash ends the session and shows a recoverable error in the bar. Main does not restart it in a loop; the user starts a new session.
- On quit, main sends `shutdown`, waits up to 2 seconds, then kills the process. If the process is still running 2 seconds after the kill, main sends SIGKILL and stops waiting for it, so a stuck worker never blocks quitting or a new session, and nothing it sends later reaches that session.

## Folder layout

```
apps/desktop/
  main/        main process (TypeScript → dist/main, CommonJS)
    actions/   UIA, clicks, input, desktop-control, browser-tools, open_app, edit_file, Stop keys, *.ps1
    capture/   desktop frame capture and mic state
    memory/    opt-in SQLite store (FTS5 + sqlite-vec) and embeddings
    overlay/   desktop drawing and guide pointer window controllers
    connectors/ Gmail, Buffer and Git status, sign-in and their review
    voice/     barge-in, stop words and the app-opening fast path
    session/   worker bridge, media client, OS key store and cost meter
  preload/     preload scripts (→ dist/preload, CommonJS, only require electron)
  renderer/    bar (src/bar/) and canvas (src/canvas/) UI: React + Vite + Tailwind + shadcn/ui (→ dist/renderer)
  overlay/     click-through drawing overlay and dark classic agent cursor assets
  shared/      types, IPC channels, pricing and audio constants shared by all three
  scripts/     build helpers
  test/        node:test unit tests, Vitest renderer tests, Playwright e2e and Electron smoke tests
  forge.config.js  packaging (Squirrel installer and zip)
```
