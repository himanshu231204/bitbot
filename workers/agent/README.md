# workers/agent

Python worker for Google ADK and the Gemini Live session. Electron main starts it and exchanges newline-delimited JSON messages on stdin and stdout, as defined in [`message.v0.schema.json`](../../packages/contracts/schema/message.v0.schema.json).

| Module                                            | Role                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bitbot_worker/worker.py`                         | Task bookkeeping: forwards input to the session, turns tool calls into proposals for the active task, drops events from stopped, superseded or finished tasks                                                                                                                        |
| `bitbot_worker/tool_args.py`                      | Checks each tool call's arguments and builds the proposal payload Electron main receives                                                                                                                                                                                             |
| `bitbot_worker/task_notes.py`                     | What one task asked and said, for the memory recap the worker proposes at its end                                                                                                                                                                                                    |
| `bitbot_worker/live.py`                           | The `LiveSession` interface the worker drives                                                                                                                                                                                                                                        |
| `bitbot_worker/providers/gemini/live.py`          | Gemini Live session through ADK `run_live`: mic audio and desktop frames in, speech audio, transcripts and tool calls out (`draw_diagram`, `draw_on_screen`, `read_screen`, `show_annotation`, `clear_annotations`, `click_element`, `desktop_input`, `desktop_action`, `browser_navigate`, `browser_read_page`, `browser_action`, `recall_memory`, `remember_preference`, `open_app`, `edit_file`) |
| `bitbot_worker/providers/gemini/media.py`         | Gemini Live frame and mic audio input: keeps the newest frame, at most one per second, and bounds queued audio                                                                                                                                                                       |
| `bitbot_worker/providers/gemini/desktop_tools.py` | The Gemini Live tools; each asks the desktop through a `tool_call` and waits for main's `tool_result`                                                                                                                                                                                |
| `bitbot_worker/providers/gemini/events.py`        | Turns ADK events into BitBot events: transcripts, speech, voice-turn timing and usage                                                                                                                                                                                                |
| `bitbot_worker/providers/gemini/prompt.py`        | The Gemini Live instructions, with saved memories and the diagram on the canvas                                                                                                                                                                                                      |
| `bitbot_worker/providers/gemini/tools.py`         | Gemini Live tool argument models and their conversion to BitBot's diagram and drawing shapes                                                                                                                                                                                         |
| `bitbot_worker/ollama_live.py`                    | Offline fallback: Gemma through a local Ollama server (`/api/chat` streaming, tools, images), same events and tool proposals as Gemini Live                                                                                                                                          |
| `bitbot_worker/media.py`                          | Loopback binary channel for frames, mic audio and model speech                                                                                                                                                                                                                       |
| `bitbot_worker/fake_live.py`                      | Scripted session for offline tests, read from `tests/fixtures/live/*.json`                                                                                                                                                                                                           |
| `bitbot_worker/diagram.py`                        | Diagram rules JSON Schema cannot express: unique node IDs, edges between existing nodes                                                                                                                                                                                              |
| `bitbot_worker/protocol.py`                       | NDJSON framing and input checks                                                                                                                                                                                                                                                      |

## Setup and tests

```bash
python -m pip install -r requirements-live.txt -r requirements-dev.txt
```

```bash
python -m unittest discover -s tests -t .
```

Without `requirements-live.txt` the Gemini Live adapter tests are skipped and the rest still run.

## Running

Offline, with the scripted session:

```bash
python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json
```

With Gemini Live. Electron main will read the key from the Windows credential store and pass it in the child process environment; for a manual run, set `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) in your shell first and never commit it:

```bash
python -m bitbot_worker --session gemini_live
```

`--model` overrides the default `gemini-3.8-live`. Without a key or without the live requirements, the worker writes one `session_failed` error and exits.

## Offline session (Ollama and Gemma)

```bash
ollama serve            # in another terminal
ollama pull gemma3:4b   # a placeholder default; the model is chosen by the 16 GB benchmark (#52)
python -m bitbot_worker --session ollama --model gemma3:4b
```

- **Local only:** `--ollama-host` must be `localhost`, `127.0.0.1` or `::1`, so prompts and screen frames never leave the machine.
- **Startup checks:** Ollama reachable, model installed, and `tools` in its capabilities. Any failure writes one `session_failed` error that names the fix (`ollama serve`, `ollama pull <model>`, pick a tool-capable model). A model without `vision` still works; frames are not sent to it.
- **Tools:** four core tools (`draw_diagram`, `read_screen`, `show_annotation`, `clear_annotations`). `read_screen` waits up to 3 seconds and the model continues with the answer; the other three are fire and continue. Everything is a proposal that Electron main decides.
- **Not yet:** local speech recognition and speech output. Voice turns get a short "type your request" reply and mic audio is dropped. Tests use a fake Ollama server (`tests/fake_ollama.py`); a real Gemma run on a 16 GB machine is not done yet.

## Gemini Live session

- **Run config:** bidirectional streaming with audio replies, input and output transcription, context window compression (audio and video sessions otherwise end after 2 minutes) and session resumption, with `save_live_blob` off so ADK keeps no audio or frames.
- **Bounded queues and discontinuity notices:** `_BitBotLiveRequestQueue` caps queued provider items (`MAX_PROVIDER_QUEUE_ITEMS = 8`) and the worker caps queued mic chunks (`MAX_WORKER_AUDIO_CHUNKS = 10`) and tracked frame metadata (`MAX_FRAME_META = 16`). Frame metadata (stdin `frame`) and JPEG bytes (TCP `FRAME`) are merged by `frame_id` regardless of arrival order, preserving `captured_at_ms` and display geometry; frames arriving while `screen != "active"` are dropped. Mute, Pause sharing, Stop, and Reconnect call `purge_media` so pre-mute audio, pre-pause frames, and pre-disconnect media are never replayed, and emit `media_status` notices (`audio_dropped`, `frame_dropped`, `discontinuity`, `reconnecting`, `reconnected`).
- **Reconnect safety:** On `GoAway` or stream errors, the worker attempts up to `MAX_RECONNECT_ATTEMPTS = 3` reconnects with the latest resumption handle, discards any media buffered before disconnect (even when `screen == "active"`), and emits `media_status` updates (`reconnecting`, `reconnected`, or `discontinuity` with `reason="reconnect"`). Transparent resumption is Vertex AI only.
- **Frames:** sent at most once per second, as the Live API allows. Frames that arrive faster are replaced by the newest one, and the proposal records which frame the model last saw.
- **Tool calls:** every tool only asks the desktop and returns Electron main's `tool_result`. `draw_diagram`, `draw_on_screen`, `show_annotation`, `clear_annotations`, `remember_preference`, `open_app` and `edit_file` are declared `NON_BLOCKING`, so the model keeps talking while main decides. `read_screen`, `recall_memory`, `click_element`, `desktop_input`, `desktop_action`, `browser_navigate`, `browser_read_page` and `browser_action` are declared `BLOCKING`, so the model waits for main's answer. Default timeout is 15 seconds; `edit_file` waits up to 150 seconds (because main closes its confirmation dialog after 120 seconds), `read_screen` gives up after 3 seconds, `recall_memory` waits up to 8 seconds, `browser_*` wait up to 25 seconds, and `desktop_action` waits up to 30 seconds. The worker checks `draw_on_screen` shapes, `show_annotation` arguments and action schemas before sending anything. Stop resolves pending calls with a cancellation result. Without `BITBOT_DESKTOP_ACTIONS=1`, `BITBOT_GENERAL_DESKTOP=1` or `BITBOT_BROWSER_TOOLS=1`, main refuses those requests with a speakable reason.
- **Stop and supersede:** Electron flushes playback immediately (the renderer sends `playbackFlushed()` to main over IPC once its buffer clears so main can record `playback_silenced`). The worker retires the stopped task's Gemini Live stream, drops late events and tool calls from it, and re-arms listening cleanly when live media remains active. The next request opens a fresh Gemini conversation and sends the latest captured frame.
- **Voice turns:** When the mic is live and the model detects a spoken turn, the worker emits `voice_turn` (with `turn_seq`). Electron main validates it against session and mic state before minting a `task_id` and replying with `request` carrying `turn_seq`; unapproved buffered turns are dropped if a typed `request` or `cancel` arrives first.
- **Opt-in timing:** When `BITBOT_TIMING_LOG` is set in the desktop environment, main sends `media_state.timing = true` and the worker reports timing spans (`frame_arrived`, `turn_start`, `provider_send`, `first_response`, `first_audio`, `first_tool_call`, `reconnect_start`, `reconnect_done`) on its monotonic clock via `timing` messages without audio, frames, or transcripts. All automated tests run offline; real Gemini Live latency, echo cancellation, reconnect, and Windows 11 hardware checks remain to be verified.
- **Memory:** the worker never stores anything. It keeps the ADK conversation across Stop, because each new stream gets a new session ID seeded with the old session's events and state (a late tool call from the stopped stream still cannot reach the new one), and `memory_forget` drops it. When main sends `memory_context` with memory on, the model's instructions list the saved memories as data, and after each finished task the worker proposes a one-line `memory_recap` (what was asked, what BitBot said, whether it drew a diagram); a stopped task proposes nothing. See [docs/memory.md](../../docs/memory.md).

### Action and browser preview tools

- `desktop_input` (blocking): uses the latest `read_screen` snapshot to propose semantic UIA control state changes (`checked`, `unchecked`, `selected`, `expanded`, `collapsed`) or bounded Notepad input (up to 256 printable characters, navigation keys, or 1–3 page scrolls). Only trusted Electron main authorizes it; dispatched input is not independent verification.
- `desktop_action` (blocking, 30 s): visual desktop control preview using `observe` first, then one frame-bound operation (`click`, `right_click`, `double_click`, `move`, `drag`, `scroll`, `range`, text, allowlisted keys, or window ops) under `BITBOT_GENERAL_DESKTOP=1` and per-action approval.
- `browser_navigate`, `browser_read_page`, `browser_action` (blocking, 25 s): direct Playwright Core tools in an isolated Chromium context under `BITBOT_BROWSER_TOOLS=1`, with local/private-address blocking and per-action approval.
