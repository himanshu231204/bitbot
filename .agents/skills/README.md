# Agent skills

These are BitBot's shared agent skills. Each one is a folder with a `SKILL.md` (a `name`, a `description` and instructions), in the open [Agent Skills](https://agentskills.io) format, so every coding agent that works on BitBot uses the same set.

## Where agents find them

| Agent | Reads | Notes |
| --- | --- | --- |
| Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Amp and others | `.agents/skills/` (this folder) | Found on their own. |
| Claude Code | `.claude/skills/` | Each entry there is a link back to the folder here, so Claude Code loads the same files. |
| An agent that reads neither | | Open `.agents/skills/<name>/SKILL.md` and follow it, as [AGENTS.md](../../AGENTS.md) says. |

The skills live only here. `.claude/skills/` holds nothing but the links and a short README, so there is one copy to update.

**Add a skill:** put its folder in `.agents/skills/`, then add the Claude Code link from the repository root:

```bash
ln -s ../../.agents/skills/<name> .claude/skills/<name>
```

`npm test` checks that every skill has a `SKILL.md` whose `name` matches its folder and a `description`, and that every skill has its link in `.claude/skills/`.

**Windows:** the links are git symlinks. Git for Windows checks them out as small text files unless symlinks are on, and then Claude Code can't see the skills (other agents are not affected). To use the skills from Claude Code on Windows, turn on Developer Mode (Settings → System → For developers), then in your clone run `git config core.symlinks true` and `git checkout -- .claude/skills`. Clone new copies with `git clone -c core.symlinks=true`.

## Code review

| Skill | What it does |
| --- | --- |
| [`open-code-review`](open-code-review/SKILL.md) | Reviews your changes, a commit, a branch or a PR with the `ocr` CLI and its own model provider (for BitBot, Gemini). |
| [`open-code-review-delegate`](open-code-review-delegate/SKILL.md) | Same review flow, but Claude Code does the reviewing with its own model, so no OCR API key is needed. |

Both need the OCR CLI: `npm install -g @alibaba-group/open-code-review@1.14.14`. See [DEVELOPMENT.md](../../DEVELOPMENT.md#ai-code-review-open-code-review) for setup.

## Superpowers

The [Superpowers](https://github.com/obra/superpowers) skills give a coding agent a working method: agree on a design, write a plan, build it test-first, debug systematically and verify before calling work done.

| Skill | Use it when |
| --- | --- |
| [`using-superpowers`](using-superpowers/SKILL.md) | Starting any conversation. Explains how to find and use the other skills. |
| [`brainstorming`](brainstorming/SKILL.md) | Before building or changing anything, to agree on a design first. |
| [`writing-plans`](writing-plans/SKILL.md) | You have a spec and need a step-by-step implementation plan. |
| [`executing-plans`](executing-plans/SKILL.md) | Carrying out a plan yourself in the current session. |
| [`subagent-driven-development`](subagent-driven-development/SKILL.md) | Carrying out a plan's independent tasks with subagents. |
| [`dispatching-parallel-agents`](dispatching-parallel-agents/SKILL.md) | Two or more independent tasks can run in parallel. |
| [`test-driven-development`](test-driven-development/SKILL.md) | Implementing a feature or a bug fix, before writing the code. |
| [`systematic-debugging`](systematic-debugging/SKILL.md) | A bug, a failing test or unexpected behaviour, before proposing a fix. |
| [`verification-before-completion`](verification-before-completion/SKILL.md) | About to say work is done, fixed or passing. |
| [`requesting-code-review`](requesting-code-review/SKILL.md) | Finishing a task or feature, before merging. |
| [`receiving-code-review`](receiving-code-review/SKILL.md) | Acting on review feedback. |
| [`using-git-worktrees`](using-git-worktrees/SKILL.md) | Starting feature work that needs its own workspace. |
| [`finishing-a-development-branch`](finishing-a-development-branch/SKILL.md) | Implementation is complete and tests pass, to decide how to integrate it. |
| [`writing-skills`](writing-skills/SKILL.md) | Creating or editing a skill. |
| [`diagnosing-superpowers`](diagnosing-superpowers/SKILL.md) | A Superpowers session went wrong and you want to know why. |

These are project skills, so Claude Code and the other agents list them by their plain names. The skills refer to each other with the plugin prefix (for example `superpowers:writing-plans`), which means the skill of the same name in this folder. If you also have the Superpowers plugin installed, you will see both copies. The plugin's session-start hook is not included, so `using-superpowers` loads only when Claude picks it.

The brainstorming visual companion keeps its mockups and session key in `.superpowers/`, which git ignores here. Its page loads the Superpowers logo from primeradiant.com, which upstream counts as telemetry; set `SUPERPOWERS_DISABLE_TELEMETRY=1` (or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`) to stop that request. `systematic-debugging/find-polluter.sh` assumes `npm test <file>` runs one file, which BitBot's root `npm test` does not, so run a single test directly instead.

BitBot's own rules come first: [AGENTS.md](../../AGENTS.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md) still apply, including the Open Code Review step before every PR.

## Source and license

The two Open Code Review folders are copied unchanged from [alibaba/open-code-review](https://github.com/alibaba/open-code-review) at commit `9cb5ae13aa2a842e0f03e5638e5ac2f00df56931` (release v1.14.14), `skills/` directory. They are licensed under the Apache License 2.0; a copy is in each folder as `LICENSE`.

The fifteen Superpowers folders are copied from [obra/superpowers](https://github.com/obra/superpowers) at commit `522986dabe61efd8bee711a6ffe30df679cf6195` (release v7.1.0), `skills/` directory. They are licensed under the MIT License, Copyright (c) 2025 Jesse Vincent; a copy is in each folder as `LICENSE`. The only change is a final newline added to `writing-skills/references/graphviz-conventions.dot`, which the repository's end-of-file hook requires. [`.gitattributes`](.gitattributes) keeps their scripts on LF line endings, as upstream does, so they still run from Git Bash on Windows.

The rest of BitBot stays under its MIT license.

To update either set, copy the `skills/` folders from a newer release tag into `.agents/skills/`, add each folder's `LICENSE`, add a `.claude/skills/` link for any new skill, and change the commit above.
