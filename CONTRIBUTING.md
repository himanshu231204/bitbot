# Contributing to BitBot

Thanks for helping build BitBot, a voice-first Windows assistant. This guide covers how the repository is laid out, how to set it up, how to run the tests and how to send a pull request.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Where things stand

BitBot is early. [docs/design.md](docs/design.md) holds the product decisions, and [docs/skydive-parity.md](docs/skydive-parity.md) holds the longer architecture plan. What exists: the v0 message contract, and a Python worker that runs either against a scripted fake session or against Gemini Live through Google ADK, with a loopback media channel for frames and audio. The Electron app is a scaffold (see [docs/m1](docs/m1/README.md)), and the Gemini Live path has not been run against the real service.

The [roadmap](ROADMAP.md) lists every planned piece of work as a GitHub issue, grouped into milestones. Pick an issue from the current milestone, comment `/claim` on it to take it, and read the [implementation handoff](docs/design.md#implementation-handoff) for the first milestone's acceptance cases.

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

You need Git, Node.js 22.13 or newer and Python 3.11 or newer. Windows 11 is the target platform, but the contract and worker tests also run on Linux and macOS.

```bash
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

`requirements-live.txt` is only needed for the Gemini Live adapter and its tests; without it those tests are skipped.

A virtual environment for Python is a good idea:

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS/Linux: source .venv/bin/activate
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

No API keys, model weights or GPU are needed for the tests. They use synthetic fixtures, a fake Live session and a stand-in for Google's service.

## Pre-commit hooks

BitBot uses [pre-commit](https://pre-commit.com/) to check every commit before it leaves your machine: whitespace and line endings, valid YAML, JSON and TOML, large files, merge markers, private keys and API keys (gitleaks), Python lint and formatting (Ruff), JavaScript and JSON formatting (Prettier) and valid JSON Schemas in `packages/contracts`. Install it once per clone:

```bash
python -m pip install pre-commit==4.7.0
pre-commit install
```

From then on the hooks run on the files you commit. If a hook fixes a file, `git add` it and commit again. To check everything, run `pre-commit run --all-files`. CI runs the same hooks on every pull request, so skipping them locally only moves the failure to CI. Never commit a real API key, even in a test.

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
python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json
```

## Ground rules for changes

These come from [AGENTS.md](AGENTS.md) and apply to people and AI agents alike.

- **Electron main is in charge.** It owns authorization, cancellation and desktop dispatch. Worker and model output is only a proposal, checked against the active task and target before anything happens.
- **Contracts first.** Change `packages/contracts/schema` in the same PR as any code that sends a new message, and add fixtures that both the Node and Python tests check.
- **No private data.** Use synthetic inputs in tests. Never commit recordings, screenshots of real accounts, API keys, tokens or `.env` files.
- **Targets are not measurements.** Keep measured latency separate from design targets, and say which machine and network produced a number.
- **Keep the docs true.** Update [docs/design.md](docs/design.md), the README or the relevant folder README when an interface or product decision changes.

## Branches and commits

- Branch from `main` and use a short, descriptive name with a type prefix, for example `feat/live-adapter`, `fix/stale-frame-check` or `docs/contributing`.
- Write commit messages in the [Conventional Commits](https://www.conventionalcommits.org/) style: `feat(worker): ...`, `fix(contracts): ...`, `docs: ...`, `test: ...`, `chore: ...`, `ci: ...`.
- Keep each PR to one change that a reviewer can read in one sitting.

## Pull requests

1. Open an issue first for anything bigger than a small fix, so the approach can be agreed before you write code.
2. Make sure all three test commands pass locally.
3. **Run Open Code Review on your branch before you open the PR. This is required**, except until you have a commit in BitBot (usually your first merged pull request), and on pull requests a maintainer labels `good first issue`. See [Code review before you open a PR](#code-review-before-you-open-a-pr).
4. Open the PR against `main` and fill in the template. Every implementation PR must include:
   - the exact setup and test commands,
   - what ran, and on which OS,
   - any hardware checks still needed on Windows (microphone, speaker, cursor, multiple monitors, DPI scaling),
   - measured latency, if any, kept apart from targets.
5. CI must pass on both Ubuntu and Windows, including the **Open Code Review summary** check.
6. Give the PR a [Conventional Commits](https://www.conventionalcommits.org/) title, such as `fix(worker): drop late replies after Stop`. PRs are squash-merged, so the title becomes the commit message on `main`, and the **PR title** check fails until it fits.
7. A maintainer reviews and merges. Please don't merge your own PR.

## Code review before you open a PR

Every pull request needs a local [Open Code Review](https://github.com/alibaba/open-code-review) (OCR) run on its branch. Two kinds are exempt, so a first change doesn't wait on setting up OCR: pull requests from someone with no commit in BitBot yet, which GitHub marks as `FIRST_TIME_CONTRIBUTOR` or `FIRST_TIMER` (for most people that lasts until their first pull request is merged), and any pull request a maintainer labels `good first issue`. The CI check passes for those without the summary, and a maintainer reviews them. OCR reads your diff against `main` and reports likely bugs, security problems and missed edge cases, so the obvious ones get fixed before a maintainer looks.

1. Install the CLI once: `npm install -g @alibaba-group/open-code-review@1.14.14`
2. Pick a mode. Neither one costs money:
   - **Native:** OCR calls a model with your own key, then you run `npm run review`. Two free options:
     - NVIDIA, the same setup the project's CI uses. Get a key at [build.nvidia.com](https://build.nvidia.com) (free for development and testing):
       ```bash
       export NVIDIA_API_KEY=nvapi-...   # PowerShell: $env:NVIDIA_API_KEY = "nvapi-..."
       ocr config set provider nvidia
       ocr config set custom_providers.nvidia.url https://integrate.api.nvidia.com/v1
       ocr config set custom_providers.nvidia.protocol openai
       ocr config set custom_providers.nvidia.model nvidia/nemotron-3-ultra-550b-a55b
       ocr config set custom_providers.nvidia.extra_body '{"chat_template_kwargs":{"enable_thinking":false}}'
       ocr config set custom_providers.nvidia.api_key "$NVIDIA_API_KEY"
       ```
     - Gemini, with a free key from Google AI Studio:
       ```bash
       export GEMINI_API_KEY=...         # PowerShell: $env:GEMINI_API_KEY = "..."
       ocr config set provider gemini
       ocr config set providers.gemini.api_key "$GEMINI_API_KEY"
       ocr config set model gemini-3.8-flash
       ```
   - **Delegate:** your coding agent (Claude Code, Codex and others) does the reviewing with the subscription you already have, using the `open-code-review-delegate` skill in [`.claude/skills`](.claude/skills/README.md). Run `npm run review -- --delegate`, ask your agent to review the listed files with that skill, and fill in the findings line.
3. Fix what it finds, or say why not. OCR reviews committed changes only, so commit your fixes before you run it again.
4. Paste the block that `npm run review` prints into the **Open Code Review** section of the PR description, and tick the box.

The **Open Code Review summary** CI check fails until that section is filled in, unless the pull request is exempt as described above. It checks the summary is there; it can't prove the run happened, so please be honest about it. CI also runs OCR on PRs from branches in this repository once the `NVIDIA_API_KEY` secret is set; it does not run automatically on PRs from forks. Bots such as Dependabot are exempt.

## After you open a pull request

- **Labels** are added from the files you changed (`area: …`, `documentation`).
- **Automated reviews** from Open Code Review, CodeRabbit and Copilot may leave comments. Treat them like a reviewer's notes: fix what's right, and reply where you disagree. A maintainer has the final say.
- **A maintainer replies**, usually within a week. If changes are needed, the PR gets `status: waiting on author`; push to the same branch and say so in a comment.
- **Stale PRs.** A PR labelled `status: waiting on author` with no activity for 3 weeks is marked `stale` and closed a week later. You're welcome to reopen it when you have time. Nothing else is closed automatically.
- **Merging.** A maintainer squash-merges once CI is green and the review is done, and the branch is deleted.

## AI-assisted contributions

BitBot is built with help from coding agents such as Claude Code and Codex, and AI-assisted PRs are welcome on the same terms as any other.

- You are responsible for every line you submit. Read and understand the change before opening the PR.
- Say in the PR description that an AI tool helped, and which one.
- Agents should read [AGENTS.md](AGENTS.md) (Claude Code also loads [CLAUDE.md](CLAUDE.md)) and follow the same rules and PR checklist as people.
- Don't let an agent add dependencies, change CI or touch credentials handling without saying so clearly in the PR.

## Versioning and releases

BitBot follows [Semantic Versioning](https://semver.org/). Until 1.0.0, a minor version (0.x.0) may include breaking changes, and a patch version (0.x.y) is for fixes only.

- **One version everywhere.** The root `package.json`, `apps/desktop/package.json`, `packages/contracts/package.json` and `workers/agent/pyproject.toml` always share the same version. `npm test` fails if they drift.
- **Update the changelog in every PR.** Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the right group (Added, Changed, Deprecated, Removed, Fixed, Security), with the PR number. Skip it only for changes users and contributors won't notice, such as typo fixes. Dependabot's dependency updates skip it too; the maintainer adds a line when an update matters.
- **Message protocol versions are separate.** `protocol_version` in the worker messages changes only when the wire format breaks, not with every release.
- **Releasing** (maintainers): move the Unreleased entries under a new version heading with the date, bump the version in all four manifests, run `npm install --package-lock-only` to update the lockfile and merge. Then create a GitHub release with tag `vX.Y.Z` on `main` and publish it. Leave the notes empty to have the workflow use the changelog section (`node .github/scripts/release-notes.mjs X.Y.Z` prints it); notes you write yourself are kept. Publishing creates the tag and starts the [release workflow](.github/workflows/release.yml), which checks the tag against the version, runs the tests, attaches the worker wheel, source archive and contracts tarball to the release, and publishes `@himanshu231204/bitbot-contracts` to GitHub Packages.

## Good first issues

Look for issues labelled [`good first issue`](https://github.com/himanshu231204/bitbot/labels/good%20first%20issue) (and `help wanted` for larger ones). Good places to start:

- **Fixtures.** Add new English or Hinglish transcripts and diagram cases to `tests/fixtures`, including edge cases such as duplicate nodes or late results.
- **Contract tests.** Add a valid and an invalid example for a message type in `tests/fixtures/messages`.
- **Docs.** Fix unclear setup steps, broken links or out-of-date sections.
- **Worker robustness.** Add a test for a malformed input line or an unknown tool, and the fix if it fails.

If none of the open issues fits, open one describing what you'd like to work on and ask.

## Labels and milestones

- **Milestones** (`M1` to `M7`) follow the [roadmap](ROADMAP.md). Work on the earliest open milestone first; later ones depend on it.
- **`area: …`** says which part of the repository an issue touches: desktop, overlay, worker, contracts, integrations, connectors, ci or tests.
- **`size: S/M/L`** is a rough effort guide: a day, a few days, a week or more.
- **`needs: windows`** means the work must be built or checked on a real Windows 11 machine. **`needs: api key`** means it needs your own Gemini or provider account; never commit or paste the key. **`needs: design`** means the approach should be agreed in the issue before code is written.

**`status: …`** labels say where an issue or PR is waiting: `needs triage` (no maintainer has looked yet), `waiting on author` (the author needs to reply or push), `blocked` (another issue, PR or upstream change comes first). `pinned` keeps an item from going stale. `breaking change`, `security` and `dependencies` mark those kinds of change. All labels are kept in [`.github/labels.json`](.github/labels.json); change a label there, in a PR, not in the GitHub settings.

To take an issue, comment `/claim` on it and it is assigned to you. If you stop, comment `/release` so someone else can pick it up. A maintainer can assign someone else with `/assign @login`. If an issue is already taken, pick another one or ask on the issue.

## Reporting bugs and suggesting features

Use the issue templates. For a bug, include your Windows version, what you did, what you expected and what happened, and logs with any private content removed. Never attach screenshots or recordings that show private accounts, messages or keys.

## License

BitBot is released under the [MIT License](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.
