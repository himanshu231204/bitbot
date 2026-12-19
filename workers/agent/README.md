# workers/agent

Python worker for Google ADK and the Gemini Live session. Electron main starts it and exchanges newline-delimited JSON messages on stdin and stdout, as defined in [`message.v0.schema.json`](../../packages/contracts/schema/message.v0.schema.json).

| Module | Role |
| --- | --- |
| `bitbot_worker/worker.py` | Task bookkeeping: forwards input to the session, turns tool calls into proposals for the active task, drops events from stopped, superseded or finished tasks |
| `bitbot_worker/live.py` | The `LiveSession` interface the worker drives |
| `bitbot_worker/gemini_live.py` | Gemini Live session through ADK `run_live`: mic audio and desktop frames in, speech audio, transcripts and tool calls out (`draw_diagram`, `read_screen`, `show_annotation`, `clear_annotations`) |
| `bitbot_worker/media.py` | Loopback binary channel for frames, mic audio and model speech |
| `bitbot_worker/fake_live.py` | Scripted session for offline tests, read from `tests/fixtures/live/*.json` |
| `bitbot_worker/diagram.py` | Diagram rules JSON Schema cannot express: unique node IDs, edges between existing nodes |
| `bitbot_worker/protocol.py` | NDJSON framing and input checks |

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

## Gemini Live session

- **Run config:** bidirectional streaming with audio replies, input and output transcription, context window compression (audio and video sessions otherwise end after 2 minutes) and session resumption, with `save_live_blob` off so ADK keeps no audio or frames. On the Gemini API, ADK reconnects on `GoAway` with the latest resumption handle; transparent resumption is Vertex AI only.
- **Frames:** sent at most once per second, as the Live API allows. Frames that arrive faster are replaced by the newest one, and the proposal records which frame the model last saw.
- **Tool calls:** every tool only asks the desktop and returns Electron main's `tool_result`. `draw_diagram`, `show_annotation` and `clear_annotations` are declared `NON_BLOCKING`, so the model keeps talking while main decides, and wait up to 15 seconds. `read_screen` is a quick lookup the model must wait for, so it blocks and gives up after 3 seconds; main answers with the window's controls, one `[e12] Button "Play"` line each, and the `snapshot_id` those refs belong to. The worker checks `show_annotation` arguments (an `e` ref, a snapshot ID, a label up to 60 characters) before sending anything. Stop resolves pending calls with a cancellation result. Until the Windows UI Automation reader ([#31](https://github.com/himanshu231204/bitbot/issues/31)) lands, main refuses screen requests with a reason the model can say.
- **Stop and supersede:** Electron flushes playback immediately. The worker retires the stopped task's Gemini Live stream and drops late events and tool calls from it. The next request opens a fresh Gemini conversation and sends the latest captured frame. The worker drops mic chunks received between the two streams.
- **Voice requests:** The desktop has to send a `request` for spoken input. The model's own turn detection is not yet mapped to tasks.
