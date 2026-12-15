// Print the CHANGELOG.md section for one version, for the GitHub release body.
//   node .github/scripts/release-notes.mjs 0.1.0
// Exits non-zero if the section is missing, so a release can't go out
// without notes.
import { readFileSync } from "node:fs";

const version = process.argv[2];
if (!version) {
  console.error("usage: release-notes.mjs <version>");
  process.exit(2);
}
const lines = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8").split(/\r?\n/);
const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
if (start === -1) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && (l.startsWith("## [") || /^\[[^\]]+\]: /.test(l)));
if (end === -1) end = lines.length;
process.stdout.write(
  lines
    .slice(start + 1, end)
    .join("\n")
    .trim() + "\n",
);
