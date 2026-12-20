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

> **v0.3.0 developer preview.** It runs from source with Node.js and Python; there is no installer or signed build yet. The default fake session needs no API key and receives neither Gemini API-key environment variable. Gemini Live is opt-in (`BITBOT_SESSION=gemini_live`; the bar asks for your own Gemini API key and keeps it in Windows secure storage) and has not yet been checked end to end on Windows hardware. See the [changelog](CHANGELOG.md) for known limits.

The floating BitBot bar uses the original mascot and starts compact; expand for typed requests, settings and canvas. Press Ctrl+Shift+Space to reveal/focus BitBot (hide only when idle).
>
> **Early development.** The desktop app has a testable fake session, screen and microphone capture, speech playback, and an editable diagram canvas. On-screen pointing and native Windows actions are planned. See [Show me where](ROADMAP.md#m2-show-me-where) and [Do it for me](ROADMAP.md#m3-do-it-for-me).

## How it works

<p align="center">
<img src="assets/architecture.svg" alt="BitBot architecture: you speak and share the screen with the Electron app, which talks to a Python worker over JSON lines and a media socket; the worker talks to Gemini Live. The overlay, desktop actions and connectors are planned." width="100%" />
</p>

- **Electron main** (`apps/desktop`) runs the bar, captures the desktop at up to 1 frame per second and the mic at 16 kHz, and checks every message from the worker against the active task.
- **The Python worker** (`workers/agent`) runs Google ADK. It talks to Gemini Live, or to a scripted fake session so tests need no API key.
- **Shared contracts** (`packages/contracts`) are versioned JSON Schemas that both sides validate, so a change to a message is a change to the schema first.
- **Memory** is optional and off by default. BitBot keeps the conversation across Stop while the app runs, and with "Remember conversations" on it saves short text notes in a local SQLite file that only Electron main opens. Memory text is sent to Google for embeddings only while that setting is on. See [docs/memory.md](docs/memory.md).
- **Clicking** is an early, opt-in preview (`BITBOT_DESKTOP_ACTIONS=1`, Windows only). Electron main checks each proposed click against the active task and a fresh read of the window, moves the real mouse, and reports success only when the screen shows the expected change. See [apps/desktop](apps/desktop/README.md#clicking-for-you-off-by-default).
- **Bounded write actions:** `open_app` opens an allowlisted app by name (no shells, script hosts or uninstallers) and `edit_file` edits one file in a folder you choose, after you confirm. Both run only in Electron main under a separate actions consent asked at the start of Gemini sessions, and the model only proposes. See [apps/desktop/main](apps/desktop/main/README.md#bounded-write-actions-31).
- **Planned:** a click-through overlay that points on screen, more actions in Windows apps and the browser, and connectors such as Gmail and Buffer through MCP.

The design decisions behind this (the Skydive comparison, the live loop, framework choice, interruption and privacy rules) are in [docs/design.md](docs/design.md).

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

| Milestone | Goal |
| --- | --- |
| M1: Voice and canvas | Say an idea, hear a short explanation and get an editable diagram |
| M2: Show me where | Highlight a control in the current Windows app. See [the overlay issue](https://github.com/himanshu231204/bitbot/issues/30) and [the VS Code acceptance test](https://github.com/himanshu231204/bitbot/issues/34). |
| M3: Do it for me | Scoped desktop, browser and PowerShell actions. [Verify a native Windows click end to end](https://github.com/himanshu231204/bitbot/issues/78). |
| M4: Live mode hardening | Consent, privacy pauses, cost limits and long sessions |
| M5: Connectors | Gmail and Buffer through a plugin host for MCP servers |
| M6: Offline mode | A local fallback through Ollama, and benchmarks |
| M7: Windows installer | A signed installer with the worker bundled |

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

| Path | Start here for |
| --- | --- |
| [apps/desktop](./apps/desktop/README.md) | Electron UI, trusted controller and Windows packaging |
| [apps/desktop/overlay](./apps/desktop/overlay/README.md) | Click-through pointer, annotation and action-ring overlay |
| [workers/agent](./workers/agent/README.md) | ADK and the Gemini Live session |
| [packages/contracts](./packages/contracts/README.md) | Shared message, diagram and connector manifest schemas ([draft v0](./packages/contracts/schema/README.md)) |
| [packages/integrations](./packages/integrations/README.md) | Windows, browser and connector adapters; MCP host with locally reviewed per-tool permissions |
| [tests](./tests/README.md) | Fixtures and end-to-end validation |
| [assets](./assets/README.md) | Mascot and desktop artwork |

## Contributing and license

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md). BitBot is released under the [MIT License](LICENSE).
