# Contributing to BitBot

Thanks for helping build BitBot, a voice-first Windows assistant. This guide covers how the repository is laid out, how to set it up, how to run the tests and how to send a pull request.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Where things stand

BitBot is early. The [README](README.md) holds the product decisions, and [docs/skydive-parity.md](docs/skydive-parity.md) holds the longer architecture plan. The first code is the v0 message contract and a Python worker that runs against a fake Gemini Live session. The Electron app and the real Gemini Live connection are not written yet.

Start with the [implementation handoff](README.md#implementation-handoff) to see what the next change should be.

## Repository layout

| Path | What lives there |
| --- | --- |
| `apps/desktop` | Electron and TypeScript app: main, preload, renderer and overlay |
| `workers/agent` | Python worker for Google ADK and the Gemini Live session |
| `packages/contracts` | Versioned JSON Schemas and the JavaScript validator shared by both sides |
| `packages/integrations` | Windows, browser and connector adapters, as milestones reach them |
| `tests` | Shared fixtures and cross-component tests |
| `docs` | Longer design documents |

## Set up

The fastest path is [QUICKSTART.md](QUICKSTART.md). [DEVELOPMENT.md](DEVELOPMENT.md) covers the architecture, Windows notes, API keys, debugging and common problems. The short version:

You need Git, Node.js 22 or newer and Python 3.11 or newer. Windows 11 is the target platform, but the contract and worker tests also run on Linux and macOS.

```bash
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
npm ci
python -m pip install -r workers/agent/requirements-dev.txt
```

A virtual environment for Python is a good idea:

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS/Linux: source .venv/bin/activate
python -m pip install -r workers/agent/requirements-dev.txt
```

No API keys, model weights or GPU are needed for the tests. They use synthetic fixtures and a fake Live session.

## Run the tests

These are the same checks CI runs on Ubuntu and Windows:

```bash
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
cd workers/agent && python -m unittest discover -s tests -t .
```

To watch the worker run a scripted session:

```bash
cd workers/agent
python -m bitbot_worker --script ../../tests/fixtures/live/diagram-flow.json
```

## Ground rules for changes

These come from [AGENTS.md](AGENTS.md) and apply to people and AI agents alike.

- **Electron main is in charge.** It owns authorization, cancellation and desktop dispatch. Worker and model output is only a proposal, checked against the active task and target before anything happens.
- **Contracts first.** Change `packages/contracts/schema` in the same PR as any code that sends a new message, and add fixtures that both the Node and Python tests check.
- **No private data.** Use synthetic inputs in tests. Never commit recordings, screenshots of real accounts, API keys, tokens or `.env` files.
- **Targets are not measurements.** Keep measured latency separate from design targets, and say which machine and network produced a number.
- **Keep the docs true.** Update the README, or the relevant folder README, when an interface or product decision changes.

## Branches and commits

- Branch from `main` and use a short, descriptive name with a type prefix, for example `feat/live-adapter`, `fix/stale-frame-check` or `docs/contributing`.
- Write commit messages in the [Conventional Commits](https://www.conventionalcommits.org/) style: `feat(worker): ...`, `fix(contracts): ...`, `docs: ...`, `test: ...`, `chore: ...`, `ci: ...`.
- Keep each PR to one change that a reviewer can read in one sitting.

## Pull requests

1. Open an issue first for anything bigger than a small fix, so the approach can be agreed before you write code.
2. Make sure all three test commands pass locally.
3. Open the PR against `main` and fill in the template. Every implementation PR must include:
   - the exact setup and test commands,
   - what ran, and on which OS,
   - any hardware checks still needed on Windows (microphone, speaker, cursor, multiple monitors, DPI scaling),
   - measured latency, if any, kept apart from targets.
4. CI must pass on both Ubuntu and Windows.
5. A maintainer reviews and merges. Please don't merge your own PR.

## AI-assisted contributions

BitBot is built with help from coding agents such as Claude Code and Codex, and AI-assisted PRs are welcome on the same terms as any other.

- You are responsible for every line you submit. Read and understand the change before opening the PR.
- Say in the PR description that an AI tool helped, and which one.
- Agents should read [AGENTS.md](AGENTS.md) (Claude Code also loads [CLAUDE.md](CLAUDE.md)) and follow the same rules and PR checklist as people.
- Don't let an agent add dependencies, change CI or touch credentials handling without saying so clearly in the PR.

## Versioning and releases

BitBot follows [Semantic Versioning](https://semver.org/). Until 1.0.0, a minor version (0.x.0) may include breaking changes, and a patch version (0.x.y) is for fixes only.

- **One version everywhere.** The root `package.json`, `apps/desktop/package.json`, `packages/contracts/package.json` and `workers/agent/pyproject.toml` always share the same version. `npm test` fails if they drift.
- **Update the changelog in every PR.** Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the right group (Added, Changed, Deprecated, Removed, Fixed, Security), with the PR number. Skip it only for changes users and contributors won't notice, such as typo fixes.
- **Message protocol versions are separate.** `protocol_version` in the worker messages changes only when the wire format breaks, not with every release.
- **Releasing** (maintainers): move the Unreleased entries under a new version heading with the date, bump the version in all four manifests, run `npm install --package-lock-only` to update the lockfile and merge. Then create a GitHub release with tag `vX.Y.Z` on `main` and the changelog section as notes (`node .github/scripts/release-notes.mjs X.Y.Z` prints it), and publish it. Publishing creates the tag and starts the [release workflow](.github/workflows/release.yml), which checks the tag against the version, runs the tests, attaches the worker wheel, source archive and contracts tarball to the release, and publishes `@himanshu231204/bitbot-contracts` to GitHub Packages.

## Good first issues

Look for issues labelled `good first issue` (and `help wanted` for larger ones). Good places to start:

- **Fixtures.** Add new English or Hinglish transcripts and diagram cases to `tests/fixtures`, including edge cases such as duplicate nodes or late results.
- **Contract tests.** Add a valid and an invalid example for a message type in `tests/fixtures/messages`.
- **Docs.** Fix unclear setup steps, broken links or out-of-date sections.
- **Worker robustness.** Add a test for a malformed input line or an unknown tool, and the fix if it fails.

If nothing is labelled yet, open an issue describing what you'd like to work on and ask.

## Reporting bugs and suggesting features

Use the issue templates. For a bug, include your Windows version, what you did, what you expected and what happened, and logs with any private content removed. Never attach screenshots or recordings that show private accounts, messages or keys.

## License

BitBot is released under the [MIT License](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.
