# Claude Code skills

BitBot's agent skills live in [`.agents/skills`](../../.agents/skills/README.md), where Codex, Gemini CLI, Cursor, GitHub Copilot and OpenCode find them. Claude Code reads only this folder, so each entry here is a link to the skill of the same name there. Edit the skills in `.agents/skills`, not here.

To add a skill, put its folder in `.agents/skills/` and add its link from the repository root:

```bash
ln -s ../../.agents/skills/<name> .claude/skills/<name>
```

On Windows, git checks these links out as small text files unless symlinks are on. The [skills README](../../.agents/skills/README.md#where-agents-find-them) says how to turn them on.
