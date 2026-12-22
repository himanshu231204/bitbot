# Working on BitBot Desktop

Read the [design notes](docs/design.md) for product decisions and the [implementation handoff](docs/design.md#implementation-handoff) for the first change. Use the same milestone and acceptance cases across Claude and Codex sessions.

Keep Electron main responsible for authorization, cancellation and desktop dispatch. Treat worker output as a proposal. Validate it against the active task and target before applying it. Put synthetic inputs in tests and keep private recordings, account data and credentials out of the repository.

In each implementation PR, give the exact setup and test commands, report what ran and on which OS, and identify any remaining hardware checks. Keep measured latency separate from targets. Update the README when an interface or product decision changes.

## Commands

Needs Node 22.16+ and Python 3.11+ (CI uses 3.12, on Ubuntu and Windows). Tests need no API key.

```bash
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

Without `requirements-live.txt`, the Gemini Live adapter tests are skipped, not failed.

| What | Command (from the repo root) |
| --- | --- |
| Contract, integration and repo tests | `npm test` |
| One of those files | `node --test tests/repo/versions.test.mjs` |
| Python contract tests | `python -m unittest discover -s tests/contracts -p "test_*.py"` |
| Desktop type check | `npm run typecheck -w @bitbot/desktop` |
| Desktop build + all unit tests | `npm test -w @bitbot/desktop` |
| One desktop main-process test (tests import `dist/`, so build first) | `npm run build -w @bitbot/desktop && node --test apps/desktop/test/mic.test.mjs` |
| One renderer test (Vitest) | `npm run test:renderer -w @bitbot/desktop -- test/renderer/bar.test.tsx` |
| Launch smoke test / Playwright end-to-end | `npm run smoke -w @bitbot/desktop` / `npm run e2e -w @bitbot/desktop` |
| Run the app (fake session) | `npm start -w @bitbot/desktop` |
| Lint and format (Ruff, Prettier, gitleaks) | `pre-commit run --all-files` |

Worker tests run from `workers/agent`:

```bash
python -m unittest discover -s tests -t .
python -m unittest tests.test_worker -v     # one module; append .Class.test_name for one test
python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json
```

## Architecture

Two processes. Electron main (`apps/desktop/main`) starts the Python worker (`workers/agent/bitbot_worker`) and talks to it over two channels:

- **Control:** one JSON message per line on stdin/stdout. Stdout is protocol only; diagnostics go to stderr.
- **Media:** a token-protected TCP socket on `127.0.0.1` for screen frames, mic audio and model speech ([media-channel.md](docs/m1/media-channel.md)).

**The model only proposes.** A tool call in the worker (draw a diagram, draw on screen, read the screen, annotate, recall memory) becomes a message that main validates against the active task and answers with `tool_result`. `remember_preference` is the exception: the worker replies itself and proposes the text as a `memory_recap`. Main drops anything from a stopped or superseded task before it reaches the renderer or the speaker. The worker separately retires that turn's Live stream, because ADK events carry no BitBot task ID. A change to Stop, task or playback handling has to hold on both sides ([architecture.md](docs/m1/architecture.md)).

- `main/main.ts` wires the services together. `main/session/worker-bridge.ts` owns the worker lifecycle and active task and has no Electron import, so tests drive it with `test/fixtures/fake-worker.mjs`.
- `worker.py` does task bookkeeping against the `LiveSession` interface (`live.py`), implemented by `fake_live.py`, `providers/gemini/live.py` and `ollama_live.py`. The user picks the session in the bar; `BITBOT_SESSION` (`fake`, `gemini_live` or `ollama`) overrides it; other `BITBOT_*` settings are listed in [architecture.md](docs/m1/architecture.md#worker-lifecycle) and `main/`.
- Renderer (React, Vite, Tailwind) is sandboxed with no network access. A new IPC call goes in `shared/ipc.ts`, `preload/preload.ts` (channel string repeated, checked by `test/bridge.test.mjs`) and an `ipcMain.handle` in main that validates every argument.
- `packages/contracts` holds the message and diagram schemas both sides validate. Change the schema and `tests/fixtures/messages` in the same PR as the code that sends a new message.
- `packages/integrations` is the MCP connector host.
- Memory is off by default. Only main opens the SQLite store; the worker proposes recaps and stores nothing ([memory.md](docs/memory.md)).

Every action passes `main/actions/dispatch-gate.ts`, and risky ones the review in the bar. Dry run is on by default. A new action kind needs a rule in the gate and a case in `test/dry-run.test.mjs`.

## Repository rules CI enforces

- PR titles are Conventional Commits (PRs are squash-merged).
- The root, `apps/desktop` and `packages/contracts` `package.json` files and `workers/agent/pyproject.toml` share one version.
- User- or contributor-visible changes get a line under `[Unreleased]` in `CHANGELOG.md`. This is a contributing rule, checked by review.

## Git and pull requests

- Branch from main with a task-based name: `feat/…`, `fix/…`, `test/…`, `docs/…`, `chore/…`.
- Use Conventional Commits: `feat(builder): …`, `fix(api): …`, `docs: …`.
- **No AI attribution anywhere in git.** Commits are authored by the human developer under their own git identity. Do not add `Co-Authored-By: Claude …` (or any AI co-author) trailers, "Generated with Claude Code" / "🤖 Generated by …" footers, or any similar AI credit to commit messages, pull request titles or descriptions, review comments, issue comments, or code comments. Agents must not name themselves as author or co-author.

## Working method: Superpowers skills

Use the [Superpowers](https://github.com/obra/superpowers) skills in [`.agents/skills`](.agents/skills/README.md) for every change. Codex, Gemini CLI, Cursor, GitHub Copilot and OpenCode find them there on their own, and Claude Code finds them through the links in `.claude/skills`. Any other agent should open the skill's `.agents/skills/<name>/SKILL.md` and follow it. Add or change skills only in `.agents/skills`; the [skills README](.agents/skills/README.md#where-agents-find-them) says how.

- Start each session with `using-superpowers`, and check for a skill that fits before you act.
- New feature or behaviour change: `brainstorming` to agree on the design, then `writing-plans`, then `executing-plans` or `subagent-driven-development`.
- Write the code with `test-driven-development`: a failing test first, then the code.
- A bug, failing test or odd behaviour: `systematic-debugging` before proposing a fix.
- Before you say work is done or open a PR: `verification-before-completion`, then `requesting-code-review`. Act on feedback with `receiving-code-review`.

The rules in this file and in [CONTRIBUTING.md](CONTRIBUTING.md) come first where a skill differs, including the Open Code Review step below. The skills refer to each other as `superpowers:<name>`; that means the skill of the same name in `.agents/skills`.

## Code review before every PR

Run [Open Code Review](https://github.com/alibaba/open-code-review) (OCR) on your branch before you open or update a pull request. It is required, and CI fails a PR whose description lacks the summary. The only exceptions are pull requests from an author GitHub marks as `FIRST_TIME_CONTRIBUTOR` or `FIRST_TIMER` (no commit in the repository yet) and pull requests a maintainer labels `good first issue`. Full details are in [CONTRIBUTING.md](CONTRIBUTING.md#code-review-before-you-open-a-pr).

1. Install the CLI once:
   ```bash
   npm install -g @alibaba-group/open-code-review@1.14.14
   ```
2. Set up a provider once. Pick one; each needs a model with tool calling.
   - NVIDIA, the same model the project's CI uses (key from build.nvidia.com). Set the key in your shell first, or the last command saves an empty key:
     ```bash
     export NVIDIA_API_KEY=nvapi-...   # PowerShell: $env:NVIDIA_API_KEY = "nvapi-..."
     ocr config set provider nvidia
     ocr config set custom_providers.nvidia.url https://integrate.api.nvidia.com/v1
     ocr config set custom_providers.nvidia.protocol openai
     ocr config set custom_providers.nvidia.model nvidia/nemotron-3-ultra-550b-a55b
     ocr config set custom_providers.nvidia.extra_body '{"chat_template_kwargs":{"enable_thinking":false}}'
     ocr config set custom_providers.nvidia.api_key "$NVIDIA_API_KEY"
     ```
   - Gemini (key from Google AI Studio):
     ```bash
     export GEMINI_API_KEY=...         # PowerShell: $env:GEMINI_API_KEY = "..."
     ocr config set provider gemini
     ocr config set providers.gemini.api_key "$GEMINI_API_KEY"
     ocr config set model gemini-3.8-flash
     ```
   - No key: use delegation mode in step 3. You review the files OCR lists, with the `open-code-review-delegate` skill in [`.agents/skills`](.agents/skills/README.md).
3. Commit your changes, then review the branch against `main`. Only committed changes are reviewed:
   ```bash
   npm run review                  # with a provider from step 2
   npm run review -- --delegate    # no key: lists files and rules for you to review
   ```
4. Fix each finding, or say in the PR why you left it. Commit the fixes, then run the review again.
5. Paste the block printed between `<!-- ocr-summary:start -->` and `<!-- ocr-summary:end -->` into the **Open Code Review** section of the PR template, fill in every line, and tick the box.

Report findings honestly. In delegation mode, say that you reviewed your own changes. Never put an API key in a file, command history you commit, or the PR description; keep it in your shell environment or OCR's user config.
