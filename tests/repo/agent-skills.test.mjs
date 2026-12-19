// The agent skills live once, in .agents/skills, where Codex, Gemini CLI,
// Cursor, GitHub Copilot and OpenCode look for them. Claude Code only reads
// .claude/skills, so each skill has a link there that points back. Keep the
// two in step, and keep every skill loadable (a SKILL.md with a name that
// matches its folder and a description).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const skillsDir = join(root, ".agents/skills");
const claudeDir = join(root, ".claude/skills");

const skills = readdirSync(skillsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

// A link as git stores it. With core.symlinks=false (the Git for Windows
// default) git checks a symlink out as a small file holding the target path.
const linkTarget = (path) => {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return readlinkSync(path).replaceAll("\\", "/");
  if (stat.isFile() && stat.size < 256) return readFileSync(path, "utf8").trim();
  return null;
};

test("there are skills in .agents/skills", () => {
  assert.ok(skills.length > 0);
});

test("each skill has a SKILL.md with a matching name and a description", () => {
  for (const name of skills) {
    const file = join(skillsDir, name, "SKILL.md");
    assert.ok(existsSync(file), `${name} has no SKILL.md`);
    const front = readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(front, `${name}/SKILL.md has no frontmatter`);
    const field = (key) => front[1].match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1].trim();
    assert.equal(field("name")?.replace(/^["']|["']$/g, ""), name, `${name}/SKILL.md name`);
    // A description may sit on the same line or, after ">" or "|", on indented lines below.
    const desc = front[1].match(/^description:[ \t]*(.*)((?:\r?\n[ \t]+\S.*)*)/m);
    const text = desc && (desc[1].replace(/^[>|][-+]?$/, "") + desc[2]).trim();
    // An empty quoted scalar ("" or '') is no description either.
    assert.ok(
      text?.replace(/^(["'])([\s\S]*)\1$/, "$2").trim(),
      `${name}/SKILL.md has no description`,
    );
  }
});

test("each skill has a link in .claude/skills that points to it", () => {
  for (const name of skills) {
    const link = join(claudeDir, name);
    assert.ok(lstatSync(link, { throwIfNoEntry: false }), `no .claude/skills/${name}`);
    assert.equal(linkTarget(link), `../../.agents/skills/${name}`, `.claude/skills/${name}`);
  }
});

test(".claude/skills holds only links to .agents/skills and its README", () => {
  for (const entry of readdirSync(claudeDir)) {
    if (entry === "README.md") continue;
    assert.ok(skills.includes(entry), `.claude/skills/${entry} has no skill in .agents/skills`);
  }
});
