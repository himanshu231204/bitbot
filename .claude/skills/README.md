# Claude Code skills

| Skill | What it does |
| --- | --- |
| [`open-code-review`](open-code-review/SKILL.md) | Reviews your changes, a commit, a branch or a PR with the `ocr` CLI and its own model provider (for BitBot, Gemini). |
| [`open-code-review-delegate`](open-code-review-delegate/SKILL.md) | Same review flow, but Claude Code does the reviewing with its own model, so no OCR API key is needed. |

Both need the OCR CLI: `npm install -g @alibaba-group/open-code-review@1.14.14`. See [DEVELOPMENT.md](../../DEVELOPMENT.md#ai-code-review-open-code-review) for setup.

## Source and license

Both skill folders are copied unchanged from [alibaba/open-code-review](https://github.com/alibaba/open-code-review) at commit `9cb5ae13aa2a842e0f03e5638e5ac2f00df56931` (release v1.14.14), `skills/` directory. They are licensed under the Apache License 2.0; a copy is in each folder as `LICENSE`. The rest of BitBot stays under its MIT license.

To update them, copy the `skills/` folders from a newer release tag and change the commit above.
