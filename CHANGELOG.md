# Changelog

All notable changes to BitBot are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, minor versions may include breaking changes.

## [Unreleased]

## [0.5.0] - 2026-12-22

A developer preview, and the first release with a Windows installer. The installer is unsigned. No full Gemini Live session, real desktop action on a Windows PC, or real Gmail or Buffer account has been recorded yet, so dry run is on by default.

### Added

- First run: BitBot asks how you want to start (demo, Gemini Live or offline) and says what each one sends.
- Dry run, on by default: BitBot shows what it would click, type, open or send, and does none of it. A badge shows that it is on, and you can turn it off in the bar.
- Choose Demo, Gemini Live or Offline (Ollama) in the bar. Installed apps no longer need an environment variable for Gemini.
- Every action is checked right before it runs: the task, Stop, your permission, the age of the screen read and the window's place. Names that mean sending, publishing, deleting, buying, overwriting or running something are recognised in English, Hindi and Hinglish (#29, #33, #36).
- Review before risky actions: the bar shows exactly what would happen, with a countdown. No answer means no (#39).
- Takeover: on Windows, moving the mouse or typing during an action pauses BitBot until you give control back (#38). `takeover`, `resume` and `review_required` messages, and the `declined` and `paused` outcomes (#35).
- A log on your computer of what BitBot did or refused, without typed text or full web addresses. View or clear it in the bar (#99).
- Choose how fast BitBot's pointer moves (#37).
- Screen sharing pauses by itself while a password field, a banking, UPI or password-manager window, or a window on your own list is in front (#44).
- Share one chosen window instead of the whole desktop. BitBot never falls back to the desktop if that window closes (#43).
- Interrupt BitBot by talking over it, and stop it with spoken stop words in English, Hindi and Hinglish (#97).
- Optional: open an app straight from your words, without waiting for the model (`BITBOT_FAST_PATH=1`), and optional local speech recognition (`BITBOT_ASR_MODEL`) (#96).
- Connect Gmail or Buffer from the bar. Both are off by default and work only in a Gemini Live session. Every draft, message and post waits for your approval (#49, #50).
- Let BitBot read the Git status of a folder you pick. It never changes the repository (#41).
- `scripts/benchmark.mjs` and [docs/benchmarks.md](docs/benchmarks.md) to compare sessions on the same requests (#52).
- Releases can sign the app and installer when a signing account is set up ([docs/signing.md](docs/signing.md)); until then they stay unsigned (#54). The installer is uploaded with `SHA256SUMS.txt`.
- [Brand guide](docs/brand.md) and a static site page in [`site/`](site/README.md).
- Build an unsigned Windows x64 installer with the Python worker, Gemini Live dependencies and offline demo bundled (#53).
- Add an opt-in Windows visual desktop controller using RobotJS pointer positioning and guarded native Windows input/window/range APIs, with frame-bound targets and per-action approval.
- Add state-aware Windows accessibility controls for checkbox, selection and expand/collapse operations, with fresh target checks and independent verification.
- Opt-in direct Playwright SDK browser tools for navigation, page reading, confirmed clicks and text fill, scrolling, and tabs in an isolated browser context (#40 preview).
- Add an opt-in Windows native input pilot for focused Notepad text insertion, navigation keys and page scrolling with fresh focus checks and Stop cancellation.
- Documented the repository layout and where new code goes ([docs/repository-layout.md](docs/repository-layout.md)).
- Stop BitBot from any app while a task runs or its answer is still being spoken (#98). `Ctrl+Alt+Shift+X` is a global shortcut, and on Windows two Escape presses within a second, in any app, also stop. Both use the bar's Stop path, so speech, drawings and pending screen actions stop the same way. The shortcut and the Escape watch exist only while a task runs and until its queued speech has played. The Escape watch (`escape-watch.ps1`) is a low-level keyboard hook that reports only physical Escape presses, ignores injected input and passes every key on unchanged. Windows hardware verification is pending.
- Compact floating BitBot voice bar (#81 UI slice): original bundled mascot, separate mic/screen indicators, Start/End, Mute, Pause and Stop remain visible; expand for typing, transcript, memory, key setup and canvas. Fixed bounded view sizing and Ctrl+Shift+Space reveal/focus (idle-only shortcut hiding). Live pointer and Windows hardware acceptance remain pending.
- Gemini Live can propose verified clicks on Windows controls from a `read_screen` snapshot with `BITBOT_DESKTOP_ACTIONS=1`, active screen sharing and explicit click consent for the session.
- Gemini Live can show a click-through guide pointer at a resolved Windows control. It follows its control when the window moves or resizes and stays up after BitBot finishes the turn. It clears when the control or window is gone, another window comes to the front, the display changes, sharing is paused, you press Stop or start a new request, or after 10 seconds. Windows hardware verification is pending.

### Changed

- The question before a session names what you share (whole desktop or one window) and who receives it (#43).
- Buttons that send, delete, buy and so on now need a review. Before, allowing clicks was enough.
- The README is shorter and states what has and has not been checked.
- The packaged smoke test checks the native modules and the PowerShell helpers, and an installed app's start error no longer mentions Python.
- Updated documentation (`README.md`, `DEVELOPMENT.md`, `QUICKSTART.md`, `ROADMAP.md`, `docs/`, and workspace READMEs) to match how BitBot currently works on `main`, and replaced the README's static architecture image with a current Mermaid diagram.
- Updated the guide pointer cursor to a tag-free dark classic arrow (near-black `#0b0d12` with a crisp white outer rim and subtle drop shadow), removing the "BitBot" pill tag while keeping the mint target ring, label, curved travel and arrival pulse.
- Moved the Gemini Live worker modules into `bitbot_worker/providers/gemini/` without changing behaviour: `gemini_live.py` is now `providers/gemini/live.py`, and `gemini_media.py`, `gemini_desktop_tools.py`, `gemini_events.py`, `gemini_prompt.py` and `gemini_tools.py` dropped their prefix the same way. The worker wheel now lists the new packages, and a test checks that every package is listed.
- Split the bar UI without changing what it renders: `renderer/src/Bar.tsx` moved to `renderer/src/bar/`, with its header, session controls, API key form, request box and memory controls as separate components, its effects as hooks (`hooks.ts`) and its text formatting in `format.ts`.
- Split `GeminiLiveSession` without changing behaviour: frame and audio input moved from `gemini_live.py` to `gemini_media.py`, the tool calls to `gemini_desktop_tools.py` and event translation to `gemini_events.py`. `gemini_live.py` keeps the stream, turns and reconnects.
- Split the worker's two largest modules without changing behaviour: tool argument checks moved from `worker.py` to `tool_args.py` and task recap notes to `task_notes.py`; the Gemini Live instructions moved from `gemini_live.py` to `gemini_prompt.py` and its tool argument models to `gemini_tools.py`.
- Grouped Electron main modules by responsibility so contributors can find actions, capture, memory, overlay and worker-session code in dedicated folders.

### Fixed

- The offline session ignores proxy settings and redirects and refuses Ollama's cloud models, so requests stay on this computer.
- The timing summary no longer mixes runs, and shows first audio and first tool call for the demo and Ollama (#22).
- Gemini memory search uses the key saved in the app.
- Prevent delayed voice interruptions from cancelling a newer request or restarting work after Stop (#148).
- A Gemini API key typed while the previous one was still being saved is no longer cleared when that save finishes.

## [0.4.0] - 2026-12-20

A developer preview that runs from source (Node.js and Python); there is still no installer, no signed build and no bundled worker (#53, #54, #55). Desktop drawing is on by default on Windows. Gemini Live, memory, desktop actions (`read_screen`, `click_element`, `open_app`, `edit_file`) and the session spend limit are opt-in and have not yet been verified end to end on real Windows hardware. Pointing (`show_annotation`), MCP connectors (`packages/integrations`) and the Ollama/Gemma offline session are not yet wired into the desktop app.

### Security

- Build tooling: `node-gyp` is overridden to 13.2.0, which moves `tar` to 8.1.10 and clears the Dependabot alerts for `tar`. Its releases ask for Node 22.22.2+, 24.15+ or 26+, so older versions print an engine warning on install (#125).

### Added

- BitBot now draws on the real desktop, not only inside its own window. Diagrams from `draw_diagram` appear on the monitor the bar is on, and a new `draw_on_screen` tool lets the model mark what it sees: arrows, circles, boxes, highlights, freehand strokes and text, with coordinates 0 to 1000 across the captured frame. Everything is painted in transparent, click-through, capture-protected overlay windows owned by Electron main, one per monitor that has shapes. Drawing is on by default on Windows (`BITBOT_DESKTOP_DRAW=0` turns it off), a drawing clears on Stop, session end, a monitor change, `clear_annotations`, a 90-second time limit or `Ctrl+Alt+Shift+C`, and the model's shapes are refused when the frame is unknown, older than 15 seconds or the monitors have changed since. New message type `draw_on_screen` in `message.v0.schema.json` (Windows hardware checks still pending).
- Memory (#92). The Gemini conversation is kept across Stop and reconnects while the app runs. With the new **Remember conversations** setting (off by default, confirmed in a dialog from main), Electron main saves short text recaps and preferences in a local SQLite file with FTS5 keyword and sqlite-vec vector search, and **Forget everything** deletes them. The model can call `recall_memory` and `remember_preference`. New contract messages `memory_context`, `memory_forget`, `recall_memory` and `memory_recap`. Memory text is sent to Google for embeddings only while the setting is on. See [docs/memory.md](docs/memory.md).
- End-to-end milestone tests for the desktop app with the fake worker, using Playwright (`npm run e2e -w @bitbot/desktop`): diagram and node move, invalid edge, Stop with a late old result, and a worker that cannot start. They run in CI on Linux and Windows (#16, #113).
- Live mode shows a running cost estimate in the bar, built from the token counts Gemini Live reports. Set a positive `BITBOT_SESSION_LIMIT_USD` to end a session when recorded usage reaches that estimate (invalid values prevent live startup). Missing reports mark the session estimate unavailable. Rates and real-provider token accounting need verification; the limit is not a billing cap (#45).
- Connector plugin host in `packages/integrations` (#47): manifest validation (`validateManifest` in `@bitbot/contracts`), MCP over stdio and Streamable HTTP, enabled-tool filtering, call-time credentials, write approval through Electron main, cancellation and shutdown.
- Retry rules and a scripted offline mock MCP server for rate limits, revoked tokens, timeouts and ambiguous writes (#48).
- Offline fallback session in the worker (#51): `python -m bitbot_worker --session ollama [--model NAME] [--ollama-host URL]` runs Gemma through a local Ollama server (loopback only) with streamed text, screen frames as images, and the same four tool proposals as Gemini Live. It checks that Ollama runs, the model is installed and supports tools (and vision, for images) before opening, and fails with a message that names the fix. `ready.payload.session` accepts `ollama`. Not in this slice: local speech recognition and speech output, the 16 GB benchmark (#52), and a desktop setting to pick this session.
- First-run Gemini API key setup. The key is encrypted with Windows secure storage (Electron `safeStorage`, DPAPI), kept only in Electron main, passed to the worker through its environment and redacted from logs (#17).
- Windows 11 setup guide: prerequisites, virtual environment, API key handling in PowerShell and cmd, running with Gemini Live, permissions and troubleshooting (#27). Not yet verified by hand on Windows.
- AI guide pointer foundation (#30, PR #104 Slice A): display-local coordinate mapping, capture-protected click-through overlay renderer, and synthetic Windows smoke fixture. Not wired to the worker or production app; no native actions.
- First verified click (#78), off by default. With `BITBOT_DESKTOP_ACTIONS=1` on Windows and screen-sharing consent, a `click_element` proposal from the worker is checked in Electron main against the active task, a read at most 10 seconds old and a fresh read of the same window and control, then the real mouse moves to the control and presses it. The answer is `verified` only when the expected control name newly appears. New contract message `click_element` and `tool_result.outcome`. No worker the app starts proposes clicks yet: the Python worker does not offer the tool, so it is exercised by the bridge tests and the Windows smoke (`npm run smoke -w @bitbot/desktop`). Pausing screen sharing stops a read or click already under way; the Gemini tool, takeover (#38) and the richer policy (#36) come later. Windows checks run in CI only on GitHub's runner.
- BitBot agent cursor for the guide pointer: a brand-green arrow with a "BitBot" tag that glides between targets on the same display along a curve at Deliberate, Balanced or Fast speed, pulses once on arrival and respects reduced motion. Drawing only; it never clicks or moves the mouse.
- Bounded write actions (#31): `open_app` and `edit_file` are proposals that only Electron main dispatches, under a separate default-off actions consent asked at the start of Gemini sessions (or with `BITBOT_DESKTOP_ACTIONS=1`). `open_app` opens an allowlisted app by name: plain `.exe` Start Menu shortcut targets, but no shells, terminals, script hosts, admin tools or uninstallers, with only standard Windows variables in its environment and ten launches per session. It reports opened-and-verified or opened-but-unverified, and Stop before the launch opens nothing. `edit_file` edits one relative file inside the user-chosen workspace folder after a native Apply/Discard confirmation that closes as Discard on Stop or after 120 s, with realpath containment, symlink/hardlink refusal (checked again after Apply), strict UTF-8 with the file's BOM preserved, atomic write, and counts-only detail. Cancelling the folder picker grants no actions. Reading the screen and clicking stay with the #78 path. A scripted `open_app` then `edit_file` flow is covered by `tests/fixtures/live/write-actions-flow.json`. Not yet run on Windows hardware.

### Changed

- README: a new "What BitBot can do today" table and a status column in the roadmap, so the docs match what is on `main`. The architecture picture, `DEVELOPMENT.md`, `ROADMAP.md`, `docs/skydive-parity.md` and the desktop README now show desktop drawing, opt-in desktop actions and the MCP host as built, and pointing and connectors as not yet connected.
- Agent instructions: `AGENTS.md` now lists the commands, the architecture, the rules CI enforces and the git rules, for Claude Code, Codex and other coding agents (#120).

## [0.3.0] - 2026-12-20

A developer preview. It runs from source (Node.js and Python); there is no installer, no signed build and no bundled worker yet (#53, #54, #55). The default fake session needs no API key. Gemini Live is opt-in with `BITBOT_SESSION=gemini_live` and your own `GEMINI_API_KEY`, and it has not yet been run against the real service on Windows hardware (#18), so treat it as experimental. Two-monitor capture is checked only with simulated displays (#70). The screen reading and pointing tools are in the worker, but the app refuses those requests until the Windows UI Automation reader (#31) and overlay (#30) land.

### Added

- Read-only Windows UI Automation foundation for Electron main (#31): bounded foreground control snapshots, snapshot-local element references and fresh bounds resolution; no worker wiring or action dispatch yet.
- Contributor onboarding: a "Contribute in 10 minutes" section near the top of the README; and `/claim`, `/release` and `/assign @login` issue comments that assign issues through a GitHub Actions workflow (`.github/workflows/issue-claim.yml`, logic in `.github/scripts/issue-claim.mjs` with tests) (#73).
- An architecture diagram in the README (`assets/architecture.svg`, regenerated by `assets/make_architecture.py`) that marks which parts are built and which are planned (#73).
- Windows whole-desktop capture in Electron main. After the user confirms sharing, BitBot combines the displays into in-memory JPEGs at up to one frame per second, sends matching display metadata to the worker, and shows when sharing is active (#11).
- Open-mic capture at 16 kHz with per-session consent and a Mute button. Audio is sent in 100 ms chunks, and typing works without the mic (#12, #72).
- An editable diagram canvas in the bar, built with React Flow. A checked diagram from the model opens it, laid out left to right; the user can drag boxes (arrows stay attached), move the focused box with the arrow keys and rename a box with a double-click or F2, including Hindi and Hinglish labels. A newer diagram for the same task replaces it, an invalid one leaves it as it was, and the bar grows to fit it. Edits stay on the canvas for now (#15, #76).
- Streamed speech playback in the bar: 24 kHz model audio plays through a 100 ms jitter buffer, and Stop, double Escape, a worker interruption, a new request or the end of the session flushes queued audio at once (#13, #74).
- Continuous live audio and video session support (#80):
  - Contract extensions in `message.v0.schema.json` (`voice_turn`, `media_state`, `media_status`, `timing`, and `request.input.turn_seq`) with matching valid/invalid fixtures checked in Node and Python.
  - Spoken turn authorization: worker emits `voice_turn` proposals, Electron main validates against active session and live mic state before minting `task_id`, and drops unapproved turns on mute, stop, or competing typed requests.
  - Bounded queues and immediate drain across desktop and worker (`MAX_QUEUED_AUDIO_BYTES = 32 KiB`, `MAX_WORKER_AUDIO_CHUNKS = 10`, `MAX_PROVIDER_QUEUE_ITEMS = 8`, `MAX_FRAME_META = 16`): unordered `frame`/`FRAME` merge by `frame_id`, in-flight capture discard after pause/end, `purge_media` on Mute/Pause/Stop/Reconnect, and no replay of pre-mute, pre-pause, or pre-disconnect media.
  - Separate `#screen-status` and `#mic-status` indicators in the bar, `#share` Pause/Resume sharing toggle (`aria-pressed`, leaves mic live and typed input enabled), safe fixed-string `#notice` updates for drops/discontinuities/reconnects, and `playbackFlushed()` acknowledgement from `startPlayback().flush()`.
  - Opt-in monotonic NDJSON timing logger (`BITBOT_TIMING_LOG`, `BITBOT_TIMING_NETWORK`) with strict privacy allowlist and `scripts/timing-summary.mjs` for per-domain `n`/`p50`/`p95`, cadence FPS, and queue drop reporting (incomplete spans omitted rather than counted as `0 ms`). Windows 11 and real Gemini Live hardware verification remain pending.
- Maintainer tooling for a growing contributor base: labels kept as code in `.github/labels.json` (synced by `.github/workflows/labels.yml`) with new `status: …`, `breaking change`, `dependencies`, `security`, `stale` and `pinned` labels; automatic `area: …` labels on pull requests; a welcome comment on first issues and PRs; a stale policy that only touches items waiting on their author; weekly grouped Dependabot updates; a Conventional Commit check on PR titles; and a maintainer guide, `MAINTAINING.md` (#84).
- CodeQL code scanning for the Python worker, the TypeScript app and the GitHub Actions workflows, on every pull request, every push to `main` and once a week; results appear under Security > Code scanning (#85).
- Worker tools for reading the screen and pointing at a control: the Gemini Live agent now has `read_screen`, `show_annotation` and `clear_annotations` beside `draw_diagram`, with matching `read_screen`, `show_annotation` and `clear_annotations` messages and an `invalid_arguments` error code in the contract. Tools come from one registry in the worker, each forwarded to Electron main as a request. Main refuses screen requests with a spoken reason until the Windows UI Automation reader (#31) and overlay (#30) land (#29, #32).

### Changed

- Dependabot updates only the worker's direct Python dependencies (google-adk and jsonschema). The other pins in `requirements-live.txt` come from google-adk, and updating them separately produced pull requests that couldn't install (#91).
- The agent skills moved from `.claude/skills` to `.agents/skills`, where Codex, Gemini CLI, Cursor, GitHub Copilot and OpenCode find them, so every coding agent uses the same 17 skills. `.claude/skills` keeps a link to each one for Claude Code, a repository test keeps the two in step, and `AGENTS.md`, the contributing and development guides and the skills README point to the new place and explain symlinks on Windows.
- The README is shorter: what BitBot is, its status, how it works, quick start, roadmap and docs. The design sections (Skydive baseline, continuous loop, framework decision, architecture, plugins, real-time plan, Windows distribution, build order and implementation handoff) moved unchanged to `docs/design.md`, and links to the handoff now point there (#73).
- The Open Code Review summary check no longer requires the summary for authors GitHub marks as `FIRST_TIME_CONTRIBUTOR` or `FIRST_TIMER` (no commit in the repository yet), or on pull requests labelled `good first issue`, and it re-runs when labels change. The contributing guide, `AGENTS.md` and the PR template say so (#73).
- The release workflow uses the version's changelog section as the release notes when none are written, and runs on current GitHub Actions versions (#69).
- New bug reports and feature requests get `status: needs triage`. `CODEOWNERS` lists the sensitive paths separately, ready for a co-maintainer. The contributing guide explains what happens after a PR is opened, squash-merging with a Conventional Commit title, and the `status: …` labels (#84).

### Fixed

- Late Gemini Live speech and diagram proposals from a stopped or superseded task can no longer carry the next task's ID (#21, #82).

## [0.2.0] - 2026-12-16

The first release with the desktop app. It takes typed requests and, with the default fake session, returns a diagram notice and a reply. There is no screen or microphone capture, speech playback, canvas or installer yet, and the Gemini Live adapter has not been run against a live session.

### Added

- Electron + TypeScript desktop scaffold in `apps/desktop` with Electron Forge packaging with Windows installer (Squirrel) lifecycle handling, sandboxed windows, a strict Content Security Policy, a typed preload bridge, a React bar on a black background built with Vite, Tailwind CSS and shadcn/ui, unit tests and an Electron smoke test in CI; the BitBot icon set in `assets/icons` with its generator script; and the M1 contributor docs in `docs/m1` (architecture, bar and canvas UI spec, media channel guide, test plan, open-source UI stack) (#8, #28, #59).
- Centred README header (`assets/readme-header.svg`) built from the BitBot mascot and the desktop bar's colours, with its generator script `assets/make_readme_header.py`, and centred badges for CI, license, platform, Python and Node versions.
- GitHub social preview image (`assets/social-preview.png`, 1280x640) built from the BitBot mascot and the desktop bar's colours, with its generator script `assets/make_social_preview.py`.
- Pre-commit hooks (whitespace and syntax checks, gitleaks secret scanning, Ruff, Prettier and JSON Schema validation) with a CI job that runs them on every pull request. Existing files were reformatted to match, with no behaviour change.
- Worker bridge in Electron main: starts the Python worker, validates every message against the v0 contract, drops anything not from the active task, answers diagram proposals with `tool_result`, and shuts the worker down cleanly; Start session, Stop and typed requests in the bar (#9, #63).
- Media channel client in Electron main: connects to the worker's loopback socket with the session token, sends mic audio and desktop frames, and passes model speech on only for the active task or the one that just completed, never for a stopped or replaced task; a lost channel ends the session with a recoverable error. Diagram events now carry the frame they were based on (#10).
- Open Code Review for every pull request: a required local review (`npm run review`, native or delegate mode) whose summary goes in the PR template and is checked in CI, an AI review job on NVIDIA's hosted API (Nemotron 3 Ultra) that comments on PRs, BitBot review rules in `.opencodereview/rule.json`, and OCR's two Claude Code skills in `.claude/skills` (Apache-2.0, from alibaba/open-code-review v1.14.14), with setup and run commands for coding agents in `AGENTS.md` (#61).
- The 15 [Superpowers](https://github.com/obra/superpowers) Claude Code skills (brainstorming, planning, test-driven development, systematic debugging, verification and more) in `.claude/skills` (MIT, from obra/superpowers v7.1.0), with an index in `.claude/skills/README.md` and a section in `AGENTS.md` that tells coding agents to use them.

### Fixed

- The AI review job no longer fails when NVIDIA's free API rate-limits it (HTTP 429): reviews run one at a time across all PRs with one request at a time, a review refused by the provider waits 90 seconds and runs once more, and if the provider still refuses, the job passes with a warning instead of failing. Other failures, such as a bad API key, still fail the job.

## [0.1.0] - 2026-12-15

First foundation release. BitBot does not run as an assistant yet: the Electron desktop app is still to come, and the Gemini Live adapter has only been tested against a stand-in, not a live session.

### Added

- Voice-first Windows assistant architecture in the README: Skydive baseline, framework decision (Google ADK with Gemini Live), desktop architecture, plugin design, visible cursor and takeover rules, Windows distribution and build order.
- Skydive-style architecture and seven-phase build plan in `docs/skydive-parity.md`, with dated Gemini Live API facts (models, free tier and data use, pricing, session limits) (#3).
- Continuous live loop design: whole-desktop video and microphone audio streamed into one Gemini Live session, non-blocking tool calls, task epochs for corrections, reconnect and privacy rules (#4).
- v0 streaming message contract (`message.v0.schema.json`) with a JavaScript validator in `@bitbot/contracts`, and draft diagram and connector manifest schemas (#1, #5).
- Python worker (`workers/agent/bitbot_worker`) that runs against a scripted fake Live session, turns `draw_diagram` tool calls into validated proposals and drops late events after Stop (#5).
- Shared Node and Python fixtures and tests, with CI on Ubuntu and Windows (#1, #5).
- Monorepo setup: npm workspaces, worker `pyproject.toml`, `.gitignore` and MIT license (#1).
- Contributor files: `CONTRIBUTING.md`, Contributor Covenant 2.1 `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue forms, PR template and `CODEOWNERS` (#6).
- `AGENTS.md` and `CLAUDE.md` for AI coding agents, and the BitBot mascot.
- This changelog, and version 0.1.0 set in every package manifest with a test that keeps them in step.
- Gemini Live adapter for the worker through Google ADK (`--session gemini_live`), a loopback media channel for frames, mic audio and speech, the `interrupted` message and `ready.media`, and pinned `requirements-live.txt` (#7).
- `ROADMAP.md` with seven milestones and the GitHub issues for each, and contributor guidance on labels and milestones (#57).
- `QUICKSTART.md` and `DEVELOPMENT.md` for contributors, a `.env.example` for the Gemini API key, a quickstart demo input for the fake worker session, and a test that keeps that input valid (#23).
- Release workflow: publishing a GitHub release attaches the worker wheel and source archive and the contracts package to the release, and publishes `@himanshu231204/bitbot-contracts` to GitHub Packages.

[Unreleased]: https://github.com/himanshu231204/bitbot/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/himanshu231204/bitbot/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/himanshu231204/bitbot/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/himanshu231204/bitbot/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/himanshu231204/bitbot/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/himanshu231204/bitbot/releases/tag/v0.1.0
