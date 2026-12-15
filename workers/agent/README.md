# workers/agent

Python worker for Google ADK and the Gemini Live session. Electron main starts it and exchanges newline-delimited JSON messages on stdin and stdout, as defined in [`message.v0.schema.json`](../../packages/contracts/schema/message.v0.schema.json).

| Module | Role |
| --- | --- |
| `bitbot_worker/worker.py` | Task bookkeeping: forwards input to the session, turns tool calls into proposals for the active task, drops events from stopped, superseded or finished tasks |
| `bitbot_worker/live.py` | The `LiveSession` interface the worker drives |
| `bitbot_worker/gemini_live.py` | Gemini Live session through ADK `run_live`: mic audio and desktop frames in, speech audio, transcripts and `draw_diagram` tool calls out |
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
- **Tool calls:** `draw_diagram` is declared `NON_BLOCKING`, so the model keeps listening while the desktop decides. The tool waits up to 15 seconds for the desktop's `tool_result` and answers the model with it. Stop answers the stopped turn's pending calls at once.
- **Limits to check on hardware:** Gemini Live has no call to cancel a reply in progress. After Stop or a new request, the worker drops the old turn's output and the desktop stops playback, but a reply the model was already generating can arrive labelled with the new turn. Voice requests also rely on the desktop sending a `request` when it detects speech; the model's own turn detection is not yet mapped to tasks.
