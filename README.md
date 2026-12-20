<div align="center">

<h1>
<a id="bitbot-desktop"></a>
<img src="assets/readme-header.svg" alt="BitBot Desktop: a voice-first desktop assistant for Windows. Speak a goal, and BitBot answers out loud, then points, draws or clicks for you." width="100%" />
</h1>

[![CI](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml/badge.svg)](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6.svg)](QUICKSTART.md)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB.svg)](workers/agent/pyproject.toml)
[![Node 22.16+](https://img.shields.io/badge/node-22.16%2B-339933.svg)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

BitBot is an open-source, voice-first assistant for Windows. You talk while you work, it sees your screen through Gemini Live, answers out loud, and points, draws or clicks for you. Electron main stays in charge: the model only proposes, and the desktop checks every proposal before anything happens.

> **v0.4.0 developer preview.** The [Windows x64 installer build](apps/desktop/README.md#windows-x64-installer) bundles Electron and the Python worker. It is unsigned. Running from source requires Node.js and Python. The default fake session needs no API key and receives neither Gemini API-key environment variable. Gemini Live is opt-in (`BITBOT_SESSION=gemini_live`; the bar asks for your own Gemini API key and keeps it in Windows secure storage) and has not yet been checked end to end on Windows hardware. See the [changelog](CHANGELOG.md) for known limits.
>
> **Early development.** BitBot talks, draws diagrams and draws on the desktop today. Pointing, verified clicking, semantic UI controls, Notepad input, general visual desktop control, Playwright browser control, opening apps and editing files are opt-in previews with live Windows hardware checks still pending. [What BitBot can do today](#what-bitbot-can-do-today) has the details.

The floating BitBot bar uses the original mascot and starts compact; expand for typed requests, settings and canvas. Press `Ctrl+Shift+Space` to reveal/focus BitBot (hide only when idle), and `Ctrl+Alt+Shift+X` or double-Escape within a second to stop from any app while a task runs or its answer is still playing.

## How it works

```mermaid
flowchart TB
    User(["User<br/>voice · typing · screen · Stop keys"])

    subgraph Desktop["Electron Desktop App (apps/desktop)"]
        direction TB
        subgraph UI["Sandboxed UI"]
            Bar["Floating bar & transcript<br/>renderer/src/bar"]
            Canvas["Editable diagram canvas<br/>renderer/src/canvas"]
            Audio["Mic capture (16 kHz) &<br/>speech playback (24 kHz)"]
        end

        subgraph Main["Electron Main — trusted controller (main/)"]
            Bridge["WorkerBridge & task gate<br/>session/worker-bridge.ts"]
            MediaClient["Loopback media client<br/>session/media-client.ts"]
            Capture["Desktop capture (≤1 fps)<br/>capture/"]
            Memory["Local SQLite + FTS5/vec<br/>memory/ (opt-in)"]
            KeyStore["OS key store (DPAPI) &<br/>cost meter (session/)"]
            Actions["Action & consent gate<br/>actions/"]
            Overlays["Overlay controller<br/>overlay/"]
        end

        OverlayWin["Click-through overlay windows<br/>desktop drawing & dark arrow cursor"]
        Browser["Isolated Chromium<br/>Playwright Core (opt-in)"]
        WinHost["Windows UIA, native input,<br/>RobotJS & PowerShell hosts"]
    end

    subgraph Worker["Python Worker (workers/agent/bitbot_worker)"]
        direction TB
        Core["Task & proposal router<br/>worker.py · tool_args.py"]
        Gemini["GeminiLiveSession<br/>providers/gemini/ (ADK)"]
        Fake["FakeLiveSession<br/>fake_live.py (default)"]
        Ollama["OllamaLiveSession<br/>ollama_live.py (CLI only)"]
    end

    Contracts["packages/contracts<br/>v0 JSON Schemas (34 message types)"]
    GeminiAPI[("Gemini Live API<br/>& embeddings")]
    LocalOllama[("Local Ollama<br/>loopback only")]
    MCP["packages/integrations<br/>MCP connector host (not yet wired)"]

    User <--> Bar
    User -- "mic / speakers" --> Audio
    User -- "Ctrl+Alt+Shift+X / Esc×2" --> Actions
    Bar <-->|"typed IPC (preload)"| Bridge
    Audio <-->|"typed IPC (preload)"| Bridge
    Bridge --> Canvas

    Bridge <-->|"NDJSON control<br/>stdin / stdout"| Core
    MediaClient <-->|"binary TCP 127.0.0.1<br/>token-protected"| Core
    Capture --> MediaClient

    Core --> Gemini
    Core --> Fake
    Core --> Ollama
    Gemini <-->|"audio · frames · tool calls"| GeminiAPI
    Ollama <-->|"text · images · tools"| LocalOllama

    Bridge --> Actions
    Bridge --> Overlays
    Bridge --> Memory
    Bridge --> KeyStore
    Overlays --> OverlayWin
    Actions --> WinHost
    Actions --> Browser
    Memory -. "embeddings (only when on)" .-> GeminiAPI

    Contracts -. "validates both sides" .- Bridge
    Contracts -. "validates both sides" .- Core
    MCP -. "planned wiring" .- Actions
```

- **Electron main** (`apps/desktop/main`) owns authorization, cancellation, task IDs, the API key, memory and every desktop dispatch. The model only proposes; main checks every proposal against the active task, consent and target before applying it.
- **Bar, canvas and audio** (`apps/desktop/renderer`) run sandboxed with no network access. The floating bar starts compact, captures the mic at 16 kHz, plays 24 kHz model speech with immediate flush on Stop, and opens the React Flow canvas when desktop drawing is off or fails.
- **The Python worker** (`workers/agent`) runs against a `LiveSession` interface: `FakeLiveSession` (default, scripted, no API key), `GeminiLiveSession` via Google ADK (`providers/gemini/`), or `OllamaLiveSession` (worker CLI only). It talks to main over NDJSON on stdin/stdout and a token-protected loopback TCP media channel.
- **Shared contracts** (`packages/contracts`) are versioned JSON Schemas (34 control message types, diagram schema, connector manifest schema) that both sides validate.
- **Memory** is optional and off by default. BitBot keeps the conversation across Stop in worker RAM while the app runs; with **Remember conversations** on, main saves short text notes in a local SQLite file (FTS5 + sqlite-vec). Memory text is sent to Google for embeddings only while that setting is on. See [docs/memory.md](docs/memory.md).
- **Drawing on the desktop:** on Windows, diagrams and `draw_on_screen` marks (arrows, circles, boxes, highlights, freehand strokes, text) are painted in click-through, capture-protected overlay windows (`BITBOT_DESKTOP_DRAW=0` falls back to the canvas). See [apps/desktop/overlay](apps/desktop/overlay/README.md).
- **Pointing and clicking (Windows preview):** under `BITBOT_DESKTOP_ACTIONS=1`, Gemini Live can read the foreground UI Automation tree (`read_screen`), point with a tag-free dark classic arrow cursor (`show_annotation`), and propose verified clicks (`click_element`) after explicit **Allow clicks and input** consent. See [apps/desktop](apps/desktop/README.md#clicking-for-you-off-by-default).
- **Semantic Windows controls & Notepad input (Windows preview):** `desktop_input` handles checkbox/selection/expand-collapse states on supported UIA controls with fresh verification, plus bounded Notepad typing, navigation keys and scrolling. See [apps/desktop/main](apps/desktop/main/README.md#semantic-windows-controls).
- **Visual desktop actions (Windows preview):** under `BITBOT_DESKTOP_ACTIONS=1` and `BITBOT_GENERAL_DESKTOP=1`, `desktop_action` combines RobotJS pointer positioning with guarded native Windows input, window operations and UIA numeric ranges. Each action requires explicit approval and a fresh foreground observation. Real Windows acceptance is pending.
- **Direct browser SDK (preview):** under `BITBOT_BROWSER_TOOLS=1`, direct Playwright Core tools (`browser_navigate`, `browser_read_page`, `browser_action`) run in an isolated Chromium context with local/private-address blocking and per-action approvals (no MCP server). See [apps/desktop/main](apps/desktop/main/README.md#direct-browser-sdk-40-preview).
- **Bounded write actions:** `open_app` opens an allowlisted app by name (no shells, script hosts or uninstallers) and `edit_file` edits one file in a folder you choose, after you confirm. Both run only in Electron main under a separate actions consent. See [apps/desktop/main](apps/desktop/main/README.md#bounded-write-actions-31).
- **Planned:** takeover on physical mouse/keyboard input, countdown review before risky steps, broader typing/scrolling, desktop selection for Ollama, and wiring connectors such as Gmail and Buffer through the MCP host in `packages/integrations`.

The design decisions behind this (the Skydive comparison, the live loop, framework choice, interruption and privacy rules) are in [docs/design.md](docs/design.md).

## What BitBot can do today

This is the state of `main` on 21 December 2026. "Tested in CI" means automated tests on GitHub's Ubuntu and Windows runners, not a check on a real PC.

| Capability | Status | How to turn it on |
| --- | --- | --- |
| Compact floating voice and text bar with transcript and Stop | Works with the fake session; tested in CI | `npm start -w @bitbot/desktop` (`Ctrl+Shift+Space` to toggle) |
| Stop from any app while BitBot works or speaks: `Ctrl+Alt+Shift+X`, or Escape twice within a second | Built; the Escape watch is Windows only and not yet run on Windows hardware | On while a task runs and until its speech has played |
| Gemini Live: hears the mic, sees the screen, speaks back | Built; not yet run end to end on Windows hardware | `BITBOT_SESSION=gemini_live`, then your own Gemini API key, kept in Windows secure storage |
| Editable diagram canvas | Works; tested in CI | On by default where desktop drawing is off or fails |
| Diagrams and marks drawn on the desktop (`draw_diagram`, `draw_on_screen`) | Works on Windows; tested in CI | On by default on Windows; `BITBOT_DESKTOP_DRAW=0` uses the canvas instead |
| Memory | Conversation kept across Stop while the app runs; saved recaps off by default | **Remember conversations**, confirmed in a dialog. See [docs/memory.md](docs/memory.md) |
| Running cost estimate and session limit | Built; an estimate, not a billing cap | `BITBOT_SESSION_LIMIT_USD` |
| Read the window's controls (`read_screen`) | Works on Windows; tested in CI | `BITBOT_DESKTOP_ACTIONS=1` |
| Point at a control (`show_annotation`) | Wired to Gemini Live with tag-free dark classic arrow cursor; real-monitor and DPI checks pending ([#30](https://github.com/himanshu231204/bitbot/issues/30)) | `BITBOT_DESKTOP_ACTIONS=1` and screen sharing |
| Click a control with the real mouse, then check it worked (`click_element`) | Native driver exercised in Windows CI; live Gemini hardware check pending | `BITBOT_DESKTOP_ACTIONS=1`, screen sharing, actions consent and **Allow clicks and input** |
| Semantic UIA controls & Notepad input pilot (`desktop_input`) | Built; real Windows hardware checks pending | `BITBOT_DESKTOP_ACTIONS=1`, screen sharing, actions consent and **Allow clicks and input** |
| Visual desktop control preview (`desktop_action`) | Built with RobotJS + guarded native Windows host; real Windows acceptance pending | `BITBOT_DESKTOP_ACTIONS=1` and `BITBOT_GENERAL_DESKTOP=1`, plus per-action approval |
| Direct Playwright browser preview (`browser_navigate`, `browser_read_page`, `browser_action`) | Built; isolated Chromium, local/private addresses blocked; native Windows/provider checks pending | `BITBOT_BROWSER_TOOLS=1`, actions consent and separate browser approval |
| Open an allowlisted app (`open_app`) and edit a file in a folder you choose (`edit_file`) | Built; not run on Windows hardware | Actions consent at the start of a Gemini session, or `BITBOT_DESKTOP_ACTIONS=1` |
| Connectors through MCP | Plugin host built in `packages/integrations`; not connected to the app, no Gmail or Buffer yet | Not available yet |
| Offline session with Gemma through Ollama | Worker only; the desktop cannot pick it yet | `python -m bitbot_worker --session ollama` |
| Windows installer | Unsigned x64 preview | [Build and verify](apps/desktop/README.md#windows-x64-installer) |

The model only proposes. Electron main checks every action against the active task and a fresh read of the screen, and Stop cancels anything still waiting or running. A voice interruption identifies the reply it interrupted, so a delayed interruption cannot cancel a newer request.

## Quick start

Needs Git, Node.js 22.16+ and Python 3.11+. No API key, GPU or Windows machine is needed for the tests.

```bash
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
npm test
```

[QUICKSTART.md](QUICKSTART.md) has the full steps for Windows, macOS and Linux, including the demo where the worker turns a Hinglish request into a diagram. Gemini Live's optional [estimate-based session limit](QUICKSTART.md#5-try-gemini-live-optional-experimental) is not a provider billing cap.

## Contribute in 10 minutes

You don't need Windows, an API key or a microphone to help. The contracts and the Python worker run on Windows, macOS and Linux against a fake Gemini Live session.

1. Clone and install, as in steps 1 and 2 of the [quickstart](QUICKSTART.md).
2. Run the tests and the demo (quickstart steps 3 and 4). The worker turns a Hinglish request into a diagram.
3. Pick an issue labelled [`good first issue`](https://github.com/himanshu231204/bitbot/labels/good%20first%20issue) or [`help wanted`](https://github.com/himanshu231204/bitbot/labels/help%20wanted), and comment `/claim` on it to take it.
4. Open a pull request. Until you have a commit in BitBot (usually your first merged pull request), the local Open Code Review step is optional.

## Roadmap

| Milestone | Goal | Where it stands |
| --- | --- | --- |
| M1: Voice and canvas | Say an idea, hear a short explanation and get an editable diagram | Built and tested in CI; the real Gemini Live run on Windows is left |
| M2: Show me where | Highlight a control in the current Windows app. See [the overlay issue](https://github.com/himanshu231204/bitbot/issues/30) and [the VS Code acceptance test](https://github.com/himanshu231204/bitbot/issues/34). | Desktop drawing and opt-in guide pointer wired; Windows hardware check pending |
| M3: Do it for me | Scoped desktop, browser and PowerShell actions. [Verify a native Windows click end to end](https://github.com/himanshu231204/bitbot/issues/78). | Verified click, semantic UIA controls, Notepad input pilot, visual `desktop_action` preview, Playwright browser preview, `open_app` and `edit_file` behind opt-in settings; takeover and countdown review left |
| M4: Live mode hardening | Consent, privacy pauses, cost limits and long sessions | Cost estimate and limit, memory and key storage built; privacy pauses and long sessions left |
| M5: Connectors | Gmail and Buffer through a plugin host for MCP servers | Plugin host built; Gmail and Buffer left |
| M6: Offline mode | A local fallback through Ollama, and benchmarks | Ollama session in the worker; desktop setting and benchmarks left |
| M7: Windows installer | A signed installer with the worker bundled | Bundling implemented, signing and clean-machine checks pending |

Each milestone is a set of GitHub issues; [ROADMAP.md](ROADMAP.md) lists them.

## Documentation

| Read | For |
| --- | --- |
| [QUICKSTART.md](QUICKSTART.md) | Running the code and tests in a few minutes |
| [docs/windows-setup.md](docs/windows-setup.md) | Step-by-step Windows 11 setup |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Architecture details, Windows notes, API keys and debugging |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Branches, commits, reviews and how pull requests work |
| [docs/design.md](docs/design.md) | Product and architecture decisions, and the first milestone's handoff |
| [docs/memory.md](docs/memory.md) | What BitBot remembers, where it is stored and what is sent to Google |
| [docs/skydive-parity.md](docs/skydive-parity.md) | The long plan: what Skydive does and how BitBot matches it on Windows |
| [docs/m1](docs/m1/README.md) | First-milestone docs: UI spec, media channel and test plan |

## Repository layout

See [docs/repository-layout.md](docs/repository-layout.md) for the full tree and where new code goes.

| Path | Start here for |
| --- | --- |
| [apps/desktop](./apps/desktop/README.md) | Electron UI, trusted controller and Windows packaging |
| [apps/desktop/main](./apps/desktop/main/README.md) | Electron entry point and modules for actions, capture, memory, overlays and worker sessions |
| [apps/desktop/overlay](./apps/desktop/overlay/README.md) | Click-through pointer, annotation and action-ring overlay |
| [workers/agent](./workers/agent/README.md) | ADK and the Gemini Live session |
| [packages/contracts](./packages/contracts/README.md) | Shared message, diagram and connector manifest schemas ([draft v0](./packages/contracts/schema/README.md)) |
| [packages/integrations](./packages/integrations/README.md) | Windows, browser and connector adapters; MCP host with locally reviewed per-tool permissions |
| [tests](./tests/README.md) | Fixtures and end-to-end validation |
| [assets](./assets/README.md) | Mascot and desktop artwork |

## Contributing and license

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md). BitBot is released under the [MIT License](LICENSE).
