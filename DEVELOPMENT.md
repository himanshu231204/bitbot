# Development guide

This guide explains how BitBot's code fits together and how to work on it day to day. For the five-minute setup, start with [QUICKSTART.md](QUICKSTART.md). For PR rules, see [CONTRIBUTING.md](CONTRIBUTING.md).

## What exists today

| Part | Status |
| --- | --- |
| Shared contracts (`packages/contracts`) | v0 schemas for 39 control message types, diagrams and connector manifests, plus a JavaScript validator |
| Python worker (`workers/agent`) | Working: task bookkeeping, `FakeLiveSession`, `GeminiLiveSession` (`providers/gemini/` via ADK), `OllamaLiveSession`, loopback media channel |
| Electron desktop app (`apps/desktop`) | Compact/expanded bar (`renderer/src/bar/`), transcript, Stop (`Ctrl+Alt+Shift+X` and Windows double-Escape), typed requests, screen and mic capture, speech playback, editable diagram canvas, desktop drawing on Windows, opt-in SQLite memory, cost estimate and DPAPI API key storage. Opt-in actions (`read_screen`, `show_annotation`, `click_element`, `desktop_input`, `desktop_action`, `browser_*`, `open_app`, `edit_file`) are gated and dispatched only by main. See [docs/m1](docs/m1/README.md) and [apps/desktop/main](apps/desktop/main/README.md) |
| Overlay (`apps/desktop/overlay`) | Desktop drawing (`draw_diagram`, `draw_on_screen`) is on by default on Windows. Pointer overlay with a tag-free dark classic arrow cursor handles `show_annotation` behind `BITBOT_DESKTOP_ACTIONS=1` |
| Integrations (`packages/integrations`) | MCP plugin host with manifest checks, per-tool permissions and retries. Gmail, Buffer and Git status are connected in `apps/desktop/main/connectors` ([docs/connectors.md](docs/connectors.md)); no real account has been used yet |
| Local Gemma via Ollama | Typed requests only. Choose **Offline (Ollama)** in the bar; tested against a stand-in server |

## How the pieces fit

```mermaid
flowchart TB
    User(["User<br/>voice · typing · screen · Stop keys"])

    subgraph Desktop["Electron Desktop App (apps/desktop)"]
        direction TB
        subgraph Renderer["Sandboxed Renderer (renderer/src)"]
            Bar["bar/ — compact/expanded bar,<br/>transcript, key & memory controls"]
            Canvas["canvas/ — React Flow<br/>diagram editor"]
            MicPlay["mic/ (16 kHz) &<br/>speech/ (24 kHz)"]
        end

        subgraph Main["Electron Main — trusted controller (main/)"]
            Bridge["session/worker-bridge.ts<br/>task IDs, Stop, proposal checks"]
            Media["session/media-client.ts<br/>token-protected loopback TCP"]
            Capture["capture/<br/>desktop (≤1 fps) & mic"]
            KeyCost["session/<br/>key-store.ts · cost-meter.ts"]
            Mem["memory/<br/>SQLite FTS5 + sqlite-vec"]
            Act["actions/<br/>consent, UIA, clicks, apps, files,<br/>desktop-control, browser-tools, stop-keys"]
            Ovl["overlay/<br/>desktop-drawing · pointer-overlay"]
        end

        OvlWin["Click-through overlay windows<br/>overlay/ (drawing & dark arrow cursor)"]
        Playwright["Isolated Chromium<br/>Playwright Core"]
        WinNative["Windows UIA, RobotJS &<br/>PowerShell hosts (*.ps1)"]
    end

    subgraph Worker["Python Worker (workers/agent/bitbot_worker)"]
        direction TB
        Core["worker.py · tool_args.py · task_notes.py<br/>protocol.py · media.py"]
        LiveIF{"LiveSession (live.py)"}
        Gemini["providers/gemini/<br/>ADK run_live"]
        Fake["fake_live.py<br/>scripted offline"]
        Ollama["ollama_live.py<br/>offline"]
    end

    Contracts["packages/contracts<br/>v0 JSON Schemas"]
    MCP["packages/integrations<br/>MCP ConnectorHost<br/>Gmail · Buffer · Git status"]
    Google[("Google Gemini Live<br/>& embeddings")]
    LocalOllama[("Local Ollama<br/>127.0.0.1")]

    User <--> Bar
    User <--> MicPlay
    User -- "global Stop / Esc×2" --> Act
    Bar <-->|"preload IPC"| Bridge
    MicPlay <-->|"preload IPC"| Bridge
    Bridge --> Canvas

    Bridge <-->|"NDJSON stdin/stdout"| Core
    Capture --> Media
    Media <-->|"127.0.0.1 TCP socket"| Core

    Core --> LiveIF
    LiveIF --> Gemini
    LiveIF --> Fake
    LiveIF --> Ollama
    Gemini <--> Google
    Ollama <--> LocalOllama

    Bridge --> Act
    Bridge --> Ovl
    Bridge --> Mem
    Bridge --> KeyCost
    Ovl --> OvlWin
    Act --> WinNative
    Act --> Playwright
    Mem -. "opt-in embeddings" .-> Google

    Contracts -. "validate both sides" .- Bridge
    Contracts -. "validate both sides" .- Core
    MCP -. "planned" .- Act
```

- **Control channel.** Electron main starts the worker as a child process and exchanges one JSON message per line on stdin and stdout. Every message follows [`message.v0.schema.json`](packages/contracts/schema/message.v0.schema.json) (39 message types). Stdout is reserved for protocol messages; the worker writes diagnostics to stderr.
- **Media channel.** Screen frames and audio are too big for JSON, so the worker listens on a random port on `127.0.0.1` and announces the port and a one-time token in its `ready` message. See [`media.py`](workers/agent/bitbot_worker/media.py) and [docs/m1/media-channel.md](docs/m1/media-channel.md) for the record format. Media stays in memory.
- **Sessions.** The worker drives a `LiveSession` ([`live.py`](workers/agent/bitbot_worker/live.py)): `FakeLiveSession` plays a scripted JSON file, `GeminiLiveSession` (`providers/gemini/`) talks to Gemini Live through ADK, and `OllamaLiveSession` talks to a loopback Ollama server when invoked from the CLI.
- **Who decides.** The model only proposes. Every tool call (`draw_diagram`, `draw_on_screen`, `read_screen`, `show_annotation`, `clear_annotations`, `click_element`, `desktop_input`, `desktop_action`, `browser_*`, `open_app`, `edit_file`, `recall_memory`) becomes a message that Electron main checks against the active task, consent and target before replying with `tool_result`. Stop, a newer request or completion drops late events from the old task on both sides. A delayed voice `barge_in` names `interrupted_task_id` so it cannot cancel a newer request.

## Repository layout

See [docs/repository-layout.md](docs/repository-layout.md) for the full tree and where new code goes.

| Path | Contents |
| --- | --- |
| `apps/desktop/main/{actions,capture,memory,overlay,session}` | Electron main process grouped by responsibility. See [apps/desktop/main/README.md](apps/desktop/main/README.md) |
| `apps/desktop/{preload,renderer,overlay,shared}` | Preload bridge, React bar (`bar/`) and canvas (`canvas/`), click-through overlays and shared IPC/constants |
| `packages/contracts/schema` | JSON Schemas (draft 2020-12) |
| `packages/contracts/src/index.mjs` | `validateMessage`, `validateManifest` and `diagramProblems` for Node |
| `packages/integrations/src` | MCP connector host and stdio/HTTP transports |
| `workers/agent/bitbot_worker` | Worker source, including `providers/gemini/`. See [workers/agent/README.md](workers/agent/README.md) for each module |
| `workers/agent/tests` | Worker unit and process tests |
| `tests/contracts`, `tests/integrations`, `tests/repo` | Root checks run by `npm test`, plus Python contract tests |
| `tests/fixtures` | Synthetic fixtures shared by both languages |
| `docs/skydive-parity.md` | Architecture and build plan |

## Windows setup notes

Windows 11 is the target platform. For a step-by-step walkthrough from a clean machine, see the [Windows 11 setup guide](docs/windows-setup.md). CI runs every test on `windows-latest`, but the notes below have not all been tried by hand yet.

- Install Node.js 22 LTS from nodejs.org, and Python 3.12 from python.org with **"Add python.exe to PATH"** ticked. The `py` launcher lets you pick a version: `py -3.12 -m venv .venv`.
- If PowerShell refuses to run `.venv\Scripts\Activate.ps1`, allow local scripts for your user once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- PowerShell has no `<` input redirection. Pipe files in with `Get-Content file | command`.
- The worker writes `\n` line endings on Windows too, so Electron can split its output the same way on every platform.
- Later milestones need a microphone, speakers and, for multi-monitor tests, a second display. Record which hardware you used in your PR.

## API keys and environment variables

| Variable | Used by | Needed for |
| --- | --- | --- |
| `GOOGLE_API_KEY` or `GEMINI_API_KEY` | `GeminiLiveSession` (fallback if no key is saved in OS storage) | `--session gemini_live` only |
| `BITBOT_SESSION` | `apps/desktop/main/session/session-settings.ts` | `fake`, `gemini_live` or `ollama`. Overrides and locks the choice in the bar |
| `BITBOT_FAST_PATH` | `apps/desktop/main/voice` | `1` opens an app straight from your words. Needs the session's actions consent |
| `BITBOT_ASR_MODEL` | worker | Folder of a faster-whisper model for local speech recognition (install `faster-whisper` yourself; the packaged worker leaves it out) |
| `BITBOT_LIVE_MODEL` | `apps/desktop/main` / worker | Optional Gemini Live model override |
| `BITBOT_FAKE_SCRIPT` | `worker-config.ts` | Script path for `--session fake` (default: `tests/fixtures/live/diagram-flow.json`) |
| `BITBOT_PYTHON` | `worker-config.ts` | Python executable override (`python` on Windows, `python3` elsewhere) |
| `BITBOT_WORKER_DIR` | `worker-config.ts` | Folder containing `bitbot_worker` (default: `workers/agent`) |
| `BITBOT_DESKTOP_DRAW` | `apps/desktop/main/overlay` | Desktop drawing overlay (`1` by default on Windows; set `0` to use the canvas instead) |
| `BITBOT_DESKTOP_ACTIONS` | `apps/desktop/main/actions` | `1` enables Windows UIA `read_screen`, `show_annotation`, `click_element`, `desktop_input`, `open_app` and `edit_file` |
| `BITBOT_GENERAL_DESKTOP` | `apps/desktop/main/actions/desktop-control.ts` | `1` (with `BITBOT_DESKTOP_ACTIONS=1`) enables visual `desktop_action` preview via RobotJS + native Windows host |
| `BITBOT_BROWSER_TOOLS` | `apps/desktop/main/actions/browser-tools.ts` | `1` enables direct Playwright Core browser tools in an isolated Chromium context |
| `BITBOT_SESSION_LIMIT_USD` | `apps/desktop/main/session/cost-meter.ts` | Optional estimate-based spend limit for Gemini Live (not a provider billing cap) |
| `BITBOT_TIMING_LOG` | `apps/desktop/main/timing-log.ts` | Optional path to write opt-in monotonic NDJSON timing logs |
| `BITBOT_TIMING_NETWORK` | `apps/desktop/main/timing-log.ts` | Optional network label (e.g. `wifi`, `ethernet`) for timing logs |

Tests and the fake session need no API keys, and the fake worker never receives `GOOGLE_API_KEY` or `GEMINI_API_KEY`.

[`.env.example`](.env.example) lists the variables. Copy it to `.env` (which git ignores) and fill in your key. The worker does **not** load `.env` by itself, so load it into your shell before running:

macOS or Linux:

```bash
set -a; source .env; set +a
```

Windows (PowerShell), for the current session:

```powershell
$env:GOOGLE_API_KEY = "your-key"
```

In the finished app, Electron main reads the key from the Windows credential store and passes it to the worker; contributors should never put a key in code, fixtures, logs or screenshots. On Google AI Studio's free tier, Google may use what you send (including screen frames and audio) to improve its products, so don't test with private screens.

## Running the worker

From `workers/agent`, with your virtual environment active:

```bash
# Offline, scripted session (what the tests use)
python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json < ../../tests/fixtures/quickstart/hello.ndjson

# Real Gemini Live (needs requirements-live.txt and an API key)
python -m bitbot_worker --session gemini_live
python -m bitbot_worker --session gemini_live --model gemini-3.8-live
```

Without a key, `--session gemini_live` prints one `session_failed` error and exits. That part is tested. A real Gemini Live session has **not** been run for this guide, because it needs a key and live audio and frames from the desktop app.

To try the worker by hand, run it without input redirection and paste one JSON message per line. The shapes are in [`tests/fixtures/messages/valid.json`](tests/fixtures/messages/valid.json).

## Tests

| What | Command | Where to run |
| --- | --- | --- |
| Node contracts and repo checks | `npm test` | repo root |
| Python contract checks | `python -m unittest discover -s tests/contracts -p "test_*.py"` | repo root |
| Worker | `python -m unittest discover -s tests -t .` | `workers/agent` |
| One worker test module | `python -m unittest tests.test_worker -v` | `workers/agent` |

The Gemini Live adapter tests use a fake ADK runner and need `requirements-live.txt`; without it they are skipped (13 skips), not failed.

When you change a schema, add or update fixtures in `tests/fixtures/messages` so both Node and Python check the change.

## Linting and formatting

Linting and formatting run through [pre-commit](https://pre-commit.com/), configured in [`.pre-commit-config.yaml`](.pre-commit-config.yaml) with pinned hook versions:

| Hook | Checks | Settings |
| --- | --- | --- |
| pre-commit-hooks | trailing whitespace, final newline, LF line endings, YAML/JSON/TOML syntax, merge markers, files over 1 MB, private keys | |
| gitleaks | API keys and tokens: staged files on commit, every commit in the repo in CI | [`.gitleaks.toml`](.gitleaks.toml) allows only exact fake values from test fixtures; keep real keys in `.env`, which git ignores |
| Ruff | Python lint (pyflakes, pycodestyle, import order, pyupgrade, bugbear) and formatting | [`ruff.toml`](ruff.toml), 100 columns |
| Prettier | JavaScript, TypeScript and JSON under `apps`, `packages`, `tests` and `.github/scripts` | [`.prettierrc.json`](.prettierrc.json); fixtures in `tests/fixtures` keep their hand-written layout |
| check-jsonschema | every `packages/contracts/schema/*.schema.json` is a valid JSON Schema | |

```bash
python -m pip install pre-commit==4.7.0   # once, in your virtual environment
pre-commit install                        # once per clone: run on every commit
pre-commit run --all-files                # check the whole repo
pre-commit run ruff-check --all-files     # run one hook
pre-commit run --hook-stage manual gitleaks-history --all-files  # the CI secret scan
pre-commit autoupdate                     # bump hook versions (open a PR for it)
```

The first run downloads the hook environments into `~/.cache/pre-commit` and takes a minute; later runs take seconds. gitleaks needs Go, which pre-commit uses from your system or installs for you. The `Pre-commit hooks` job in CI runs the same command on every pull request, then scans the whole git history for secrets, because the commit-time scan only sees staged files.

## AI code review (Open Code Review)

[Open Code Review](https://github.com/alibaba/open-code-review) (OCR, v1.14.14) reviews diffs with an LLM. BitBot uses it in three places:

| Where | What runs | Needs |
| --- | --- | --- |
| Your machine | `npm run review` ([`scripts/ocr-review.mjs`](scripts/ocr-review.mjs)) reviews `origin/main..HEAD` and prints the summary block for the PR | the `ocr` CLI and a provider key, or `--delegate` with your coding agent |
| PR check | [`ocr-summary.yml`](.github/workflows/ocr-summary.yml) fails a PR whose description lacks a filled-in summary | nothing; works on fork PRs |
| PR review | [`ocr-review.yml`](.github/workflows/ocr-review.yml) runs OCR on NVIDIA's hosted API and posts inline comments on PRs from branches in this repo; a collaborator can comment `/open-code-review` to run it again | the `NVIDIA_API_KEY` repository secret; skipped when it isn't set |

```bash
npm install -g @alibaba-group/open-code-review@1.14.14
npm run review                                # native mode, output in .ocr/
npm run review -- --delegate                  # list files for your coding agent to review
npm run review -- --base upstream/main        # compare against another base
ocr review --from main --preview              # which files OCR would review, no model calls
ocr rules check workers/agent/bitbot_worker/worker.py   # which review rule applies to a file
```

Project review rules are in [`.opencodereview/rule.json`](.opencodereview/rule.json): the worker's stdout protocol and key handling, the desktop app's Electron sandbox and CSP, and contract versioning. Test fixtures and assets are not reviewed. The agent skills are in [`.agents/skills`](.agents/skills/README.md), with links in `.claude/skills` for Claude Code.

Local providers: CONTRIBUTING.md has the setup for NVIDIA (same as CI) and Gemini. Any provider OCR supports works, as long as the model supports tool calls, because OCR sends its review tools through Chat Completions.

**Maintainer setup for the PR review:** add an NVIDIA API key (`nvapi-...`, from [build.nvidia.com](https://build.nvidia.com)) as the repository secret `NVIDIA_API_KEY` (Settings → Secrets and variables → Actions). The workflow calls `https://integrate.api.nvidia.com/v1` with `nvidia/nemotron-3-ultra-550b-a55b`, which NVIDIA lists with a free endpoint and function calling, with reasoning turned off to save requests. To use another catalog model, set the repository variable `OCR_NVIDIA_MODEL` to its ID; it must support tool calling. NVIDIA describes the hosted API as a free trial for prototyping, development and testing, with limits that vary by model and traffic (about 40 requests a minute per key), and says production use needs an NVIDIA AI Enterprise license. Every review in the repository shares that one key, so the workflow runs one review at a time across all PRs, sends one request at a time, and caps each review at 2M tokens. If NVIDIA still refuses requests (HTTP 429), the job waits 90 seconds and reviews once more; if the second attempt is also refused, the job passes with a warning instead of failing, and `/open-code-review` runs it again later. Any other failure, such as a bad key, still fails the job. To make the summary check mandatory, add **OCR summary in PR description** as a required status check in the branch protection rule for `main`.

## Debugging

- **Stdout is protocol only.** Print debug output to stderr (`print(..., file=sys.stderr)`), or Electron will treat it as a broken message.
- **Watch the message stream.** Run the worker with the fake session and a small `.ndjson` input file to reproduce a bug without the desktop app.
- **Late or missing events.** The worker drops events from a task after Stop, a newer request or `complete`. If something seems to vanish, check the task ID and order of your input messages.
- **Schema errors.** In Node, `validateMessage(message)` from `@bitbot/contracts` returns a list of problems; an empty list means valid.

## Common problems

| Problem | Fix |
| --- | --- |
| `npm test` says `Cannot find package '@bitbot/contracts'` | Run `npm ci` in the repo root first. |
| A pre-commit hook says "files were modified" | The hook fixed formatting for you. `git add` the files and commit again. |
| `No module named bitbot_worker` | Run the worker from `workers/agent`, not the repo root. |
| 13 tests reported as skipped | `requirements-live.txt` isn't installed. That's fine for offline work. |
| `session_failed` ... `no Gemini API key` | Set `GOOGLE_API_KEY` or `GEMINI_API_KEY` in the same shell. |
| `session_failed` ... `needs requirements-live.txt installed` | Install `workers/agent/requirements-live.txt` in your virtual environment. |
| PowerShell won't activate the venv | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, then open a new terminal. |
| `<` doesn't work in PowerShell | Use `Get-Content file \| command`. |
| `npm run review` says the ocr command was not found | `npm install -g @alibaba-group/open-code-review@1.14.14`, then open a new terminal. |
| The Open Code Review summary check fails | Paste the block from `npm run review` into the PR description, fill in every line and tick the box. Editing the description re-runs the check. |

## Tested

Run on Linux (Node 22.23.5, npm 10.9.9, Python 3.13) from a fresh clone on 15 December 2026: `npm ci`, both pip installs, all three test commands, the fake-session demo, and `--session gemini_live` with no key (prints `session_failed`). Not run by hand: the Windows commands (CI covers the tests on Windows) and a real Gemini Live session.
