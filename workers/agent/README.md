# workers/agent

Python worker for Google ADK and the Gemini Live session. Electron main starts it and exchanges newline-delimited JSON messages on stdin and stdout, as defined in [`message.v0.schema.json`](../../packages/contracts/schema/message.v0.schema.json).

| Module | Role |
| --- | --- |
| `bitbot_worker/worker.py` | Task bookkeeping: forwards input to the session, turns tool calls into proposals for the active task, drops events from stopped, superseded or finished tasks |
| `bitbot_worker/live.py` | The `LiveSession` interface the worker drives |
| `bitbot_worker/fake_live.py` | Scripted session for offline tests, read from `tests/fixtures/live/*.json` |
| `bitbot_worker/diagram.py` | Diagram rules JSON Schema cannot express: unique node IDs, edges between existing nodes |
| `bitbot_worker/protocol.py` | NDJSON framing and input checks |

The Gemini Live adapter (ADK `run_live`) is not written yet. Until it lands, the worker runs only with the fake session.

```bash
python -m pip install -r requirements-dev.txt
```

```bash
python -m unittest discover -s tests -t .
```

```bash
python -m bitbot_worker --script ../../tests/fixtures/live/diagram-flow.json
```
