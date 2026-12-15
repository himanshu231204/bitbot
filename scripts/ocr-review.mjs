#!/usr/bin/env node
// Run Open Code Review (OCR) on this branch and print the summary block that
// the pull request template asks for.
//
//   npm run review                 # native mode: OCR reviews with your own provider
//   npm run review -- --delegate   # delegation mode: your coding agent reviews
//   npm run review -- --base upstream/main --provider gemini
//
// Native mode needs a configured provider with a model that supports tool
// calls, for example NVIDIA's free API (same as CI) or a free Gemini key.
// CONTRIBUTING.md has the setup. Results go to .ocr/ (git ignores it).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { formatSummary, summarizeResult } from "./ocr-summary.mjs";

const args = process.argv.slice(2);
const take = (flag) => {
  const i = args.indexOf(flag);
  if (i === -1) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};
const delegate = args.includes("--delegate");
if (delegate) args.splice(args.indexOf("--delegate"), 1);

// The summary always describes base..HEAD, so refuse flags that review another range.
const rangeFlag = args.find((a) => /^(--from|--to|--commit|-c)(=|$)/.test(a));
if (rangeFlag) {
  console.error(`${rangeFlag} is not supported here; use --base to change the base. The review always ends at HEAD.`);
  process.exit(2);
}

const run = (cmd, cmdArgs, opts = {}) =>
  spawnSync(cmd, cmdArgs, { encoding: "utf8", shell: process.platform === "win32", ...opts });
const git = (...a) => run("git", a).stdout.trim();

const version = run("ocr", ["version"]);
if (version.status !== 0) {
  console.error(
    "The ocr command was not found. Install it with:\n  npm install -g @alibaba-group/open-code-review@1.14.14",
  );
  process.exit(1);
}
const ocrVersion = (version.stdout.match(/v(\d+\.\d+\.\d+)/) || [])[1] || "unknown";

let base = take("--base");
if (!base) {
  base = run("git", ["rev-parse", "--verify", "--quiet", "origin/main"]).status === 0 ? "origin/main" : "main";
}
const head = git("rev-parse", "--short=12", "HEAD");
const dirty = git("status", "--porcelain") !== "";
mkdirSync(".ocr", { recursive: true });
rmSync(".ocr/summary.md", { force: true });
if (dirty) {
  console.error("Note: only committed changes are reviewed. Commit your work and run this again to include it.\n");
}

let summary;
if (delegate) {
  const preview = run("ocr", ["delegate", "preview", "--from", base, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  if (preview.status !== 0) process.exit(preview.status ?? 1);
  console.log(preview.stdout);
  console.error(
    "\nAsk your coding agent to review these files with the open-code-review-delegate skill,\n" +
      "then fill in the findings line of the block below from its report.\n",
  );
  summary = formatSummary({ mode: "delegate", ocrVersion, base, head, dirty, counts: null });
} else {
  const out = ".ocr/review.json";
  rmSync(out, { force: true }); // never read a previous run's results
  const review = run(
    "ocr",
    ["review", "--from", base, "--format", "json", "--audience", "agent", "--output", out, ...args],
    { stdio: "inherit" },
  );
  let result;
  try {
    result = JSON.parse(readFileSync(out, "utf8"));
  } catch {
    console.error(`OCR did not write ${out} (exit code ${review.status}).`);
    console.error("If no provider is set up, see CONTRIBUTING.md, or use: npm run review -- --delegate");
    process.exit(review.status || 1);
  }
  const s = summarizeResult(result);
  for (const c of s.top) console.error(`${c.severity.toUpperCase()} ${c.path}:${c.line} ${c.text}`);
  summary = formatSummary({ mode: "native", ocrVersion, base, head, dirty, counts: s.counts });
  if (review.status !== 0) console.error(`\nOCR exited with code ${review.status}; the review may be partial.`);
}

writeFileSync(".ocr/summary.md", summary);
console.log("\nPaste this block into the Open Code Review section of your pull request:\n");
console.log(summary);
