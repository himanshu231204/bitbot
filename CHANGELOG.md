# Changelog

All notable changes to BitBot are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, minor versions may include breaking changes.

## [Unreleased]

### Added

- Contributor onboarding: a "Contribute in 10 minutes" section near the top of the README; `/claim`, `/release` and `/assign @login` issue comments that assign issues through a GitHub Actions workflow (`.github/workflows/issue-claim.yml`, logic in `.github/scripts/issue-claim.mjs` with tests); and a welcome comment on a contributor's first pull request (`.github/workflows/welcome.yml`).
- Windows whole-desktop capture in Electron main. After the user confirms sharing, BitBot combines the displays into in-memory JPEGs at up to one frame per second, sends matching display metadata to the worker, and shows when sharing is active (#11).
- Open-mic capture at 16 kHz with per-session consent and a Mute button. Audio is sent in 100 ms chunks, and typing works without the mic (#12, #72).

### Changed

- The Open Code Review summary check no longer requires the summary on an author's first pull request or on pull requests labelled `good first issue`, and it re-runs when labels change. The contributing guide, `AGENTS.md` and the PR template say so.
- The release workflow uses the version's changelog section as the release notes when none are written, and runs on current GitHub Actions versions (#69).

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

[Unreleased]: https://github.com/himanshu231204/bitbot/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/himanshu231204/bitbot/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/himanshu231204/bitbot/releases/tag/v0.1.0
