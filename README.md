<div align="center">

<h1>
<a id="bitbot-desktop"></a>
<img src="assets/readme-header.svg" alt="BitBot Desktop: a voice-first desktop assistant for Windows. Speak a goal, and BitBot answers out loud, then points, draws or clicks for you." width="100%" />
</h1>

[![CI](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml/badge.svg)](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6.svg)](QUICKSTART.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

**Say it in English, Hindi or Hinglish. BitBot shows you, or does it, and asks before anything that matters.**

[Try it](#try-it-in-a-minute) · [What works today](#what-works-today) · [Safety](#you-stay-in-charge) · [Contribute](#contribute) · [Docs](#documentation)

</div>

BitBot is an open-source, voice-first assistant for Windows. You talk while you work. It sees the screen you choose to share, answers out loud, and points, draws or clicks for you. The AI model only proposes: the desktop app checks every proposal before anything happens.

<p align="center">
<img src="assets/screenshots/demo.png" alt="The BitBot bar in a demo session. The request 'Mic se model tak ka flow draw karo' has produced an editable diagram with three boxes: Mic, Gemini Live and Model." width="720" />
<br />
<sub>The built-in demo session: scripted answers, no AI and no key.</sub>
</p>

> [!IMPORTANT]
> **BitBot is a developer preview.** Automated tests run on Ubuntu and Windows, but nobody has yet recorded a full Gemini Live session or a real desktop action on a Windows PC. Dry run is on by default, so BitBot shows what it would do and changes nothing until you turn it off.

## Try it in a minute

**On Windows, with the installer.** Version 0.5.0 is the first release with one. Once it is published, download `BitBot-Setup.exe` from [Releases](https://github.com/himanshu231204/bitbot/releases). It needs no Python or Node.js. The installer is not signed yet, so Windows warns you before it runs. To check your download, compare this with `SHA256SUMS.txt` from the same release:

```powershell
Get-FileHash .\BitBot-Setup.exe -Algorithm SHA256
```

**From source**, on Windows, macOS or Linux, with Git, Node.js 22.16+ and Python 3.11+:

```bash
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
npm start -w @bitbot/desktop
```

The first start asks how you want to begin:

| Choice | What answers you | What leaves your computer |
| --- | --- | --- |
| **Try the demo** | Scripted answers, no AI and no key | Nothing |
| **Use Gemini Live** | Google's live voice and vision model, with your own API key | Your voice, your requests and the screen you share go to Google |
| **Stay offline** | A model in [Ollama](https://ollama.com) on your computer. Typed requests only | Nothing |

<p align="center">
<img src="assets/screenshots/first-run.png" alt="BitBot's first-run card, with the buttons Try the demo, Use Gemini Live and Stay offline, and what each one sends." width="560" />
</p>

`Ctrl+Shift+Space` brings BitBot to the front. `Ctrl+Alt+Shift+X`, or Escape twice within a second on Windows, stops it from any app. [QUICKSTART.md](QUICKSTART.md) has the full steps.

## You stay in charge

- **Dry run first.** BitBot points at what it would click and does nothing. A badge in the bar shows that it is on.
- **Every action is checked right before it runs:** the task is still active, you allowed it, the screen read is fresh and the window has not moved.
- **Risky steps wait for you.** Anything that would send, publish, delete, buy, overwrite or run something shows a review with a countdown. No answer means no. Deleting many things at once is always refused.
- **Take the mouse and BitBot pauses.** It continues only when you give control back.
- **Sharing pauses by itself** when a password field, a banking or UPI window, or a window on your own list is in front. You can also share one window instead of the whole desktop.
- **Stop means stop.** Anything still waiting is cancelled, and late answers are dropped.
- **You can see what it did.** A log on your computer lists each action, without typed text or screenshots.

These are safeguards, not guarantees. Checks go by window titles and button names, which a page can get wrong. [docs/privacy.md](docs/privacy.md) lists the known gaps.

## What works today

State of version 0.5.0. "CI" means automated tests on GitHub's Ubuntu and Windows runners, with synthetic input. It does not mean someone tried it on a real PC.

| Capability | Status | How to use it |
| --- | --- | --- |
| Voice and text bar, transcript, Stop, editable diagrams | Works in the demo; CI | On |
| Drawing on the desktop | CI; Windows only | On; `BITBOT_DESKTOP_DRAW=0` uses the bar's canvas |
| Gemini Live: hears you, sees the shared screen, speaks back | CI against a stand-in; real session not recorded | Choose it in the bar and add your key |
| Offline session through Ollama | CI against a stand-in; typed requests only | Choose it in the bar |
| Privacy pauses and one-window sharing | CI; Windows checks pending | On whenever the screen is shared |
| Interrupting by voice, and spoken stop words | CI with synthetic audio; Windows checks pending | On. Stop words use the session's transcript, or a [local model](workers/agent/README.md) |
| Opening an app straight from your words | CI; Windows checks pending | `BITBOT_FAST_PATH=1` |
| Pointing, verified clicks, checkboxes, Notepad typing | Native click runs in Windows CI; live check pending | `BITBOT_DESKTOP_ACTIONS=1` and your consent |
| Opening apps, editing files in a folder you pick | CI; Windows checks pending | Your consent at session start |
| Visual desktop control | CI; Windows checks pending | Also `BITBOT_GENERAL_DESKTOP=1` |
| Browser actions in a separate Chromium | CI; live check pending | `BITBOT_BROWSER_TOOLS=1` |
| Gmail and Buffer: read, and draft or send after a review | CI against stand-in servers; no real account yet | [Connect them in the bar](docs/connectors.md) |
| Git status of a folder you pick | CI | Connect it in the bar |
| Memory across conversations | CI | Off until you choose **Remember conversations** ([details](docs/memory.md)) |
| Cost estimate and session limit | CI; an estimate, not a billing cap | `BITBOT_SESSION_LIMIT_USD` |

## How it works

```mermaid
flowchart LR
    You(["You<br/>voice · typing · screen"]) <--> Bar["BitBot bar<br/>sandboxed, no network"]
    Bar <--> Main["Electron main<br/>checks and decides"]
    Main <-->|proposals| Worker["Python worker<br/>only proposes"]
    Worker <--> Models["Gemini Live · Ollama · demo"]
    Main -->|"allowed or approved"| Do["Point · draw · click<br/>apps · files · browser"]
    Main <-->|"writes need a review"| Connect["Gmail · Buffer · Git"]
```

The worker talks to the model and turns its answers into typed proposals. Electron main owns your key, your consent, the task and every action, and answers each proposal with what really happened. Both sides validate every message against the same schemas. [DEVELOPMENT.md](DEVELOPMENT.md) has the detailed diagram, and [docs/design.md](docs/design.md) the reasons.

## Contribute

You don't need Windows, an API key or a microphone. The demo session and the tests run on Windows, macOS and Linux.

1. Set up from source as above, then run `npm test`.
2. Pick an issue labelled [`good first issue`](https://github.com/himanshu231204/bitbot/labels/good%20first%20issue) or [`help wanted`](https://github.com/himanshu231204/bitbot/labels/help%20wanted) and comment `/claim`.
3. Open a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) explains the rest, and first-time contributors can skip the local code review step.

**Have a Windows 11 PC?** The most useful thing you can do is run one of the [checks that need real hardware](https://github.com/himanshu231204/bitbot/labels/needs%3A%20windows) and write down what happened, including what failed.

## Roadmap

| Milestone | Where it stands |
| --- | --- |
| M1 Voice and canvas | Built; real Gemini Live run on Windows left |
| M2 Show me where | Built; Windows monitor and scaling checks left |
| M3 Do it for me | Built, with review and takeover; Windows checks left |
| M4 Live mode hardening | Built; Windows checks and a 30-minute live session left |
| M5 Connectors | Gmail, Buffer and Git status built; test-account checks left |
| M6 Offline and benchmarks | Built; no real measurements yet |
| M7 Windows installer | Built, unsigned; signing certificate and clean-PC check left |

[ROADMAP.md](ROADMAP.md) links every issue.

## Documentation

| Read | For |
| --- | --- |
| [QUICKSTART.md](QUICKSTART.md) | Running the app and the tests |
| [docs/windows-setup.md](docs/windows-setup.md) | A clean Windows 11 PC, step by step |
| [docs/privacy.md](docs/privacy.md) | What is shared, when sharing pauses, and known gaps |
| [docs/connectors.md](docs/connectors.md) | Gmail, Buffer and Git status |
| [docs/memory.md](docs/memory.md) | What BitBot remembers and where |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Architecture, settings and debugging |
| [docs/repository-layout.md](docs/repository-layout.md) | Where code lives and where new code goes |
| [docs/design.md](docs/design.md) | Product decisions |
| [docs/benchmarks.md](docs/benchmarks.md) | Comparing models on the same requests |
| [docs/signing.md](docs/signing.md) | Signing the installer |
| [docs/brand.md](docs/brand.md) | Name, logo, colours and tone |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |

## License

[MIT](LICENSE). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).
