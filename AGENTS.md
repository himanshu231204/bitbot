# Working on BitBot Desktop

Read the [design notes](docs/design.md) for product decisions and the [implementation handoff](docs/design.md#implementation-handoff) for the first change. Use the same milestone and acceptance cases across Claude and Codex sessions.

Keep Electron main responsible for authorization, cancellation and desktop dispatch. Treat worker output as a proposal. Validate it against the active task and target before applying it. Put synthetic inputs in tests and keep private recordings, account data and credentials out of the repository.

In each implementation PR, give the exact setup and test commands, report what ran and on which OS, and identify any remaining hardware checks. Keep measured latency separate from targets. Update the README when an interface or product decision changes.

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
