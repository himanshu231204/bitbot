import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBody, formatSummary, summarizeResult } from "../../scripts/ocr-summary.mjs";

const filled = (block) =>
  `## Open Code Review\n\n- [x] I ran Open Code Review on this branch\n\n${block}`;

test("a filled native summary passes", () => {
  const counts = summarizeResult({
    comments: [
      { path: "a.py", start_line: 3, severity: "high", content: "x" },
      { path: "b.ts", start_line: 1, severity: "low", content: "y" },
    ],
  }).counts;
  assert.deepEqual(counts, { critical: 0, high: 1, medium: 0, low: 1 });
  const block = formatSummary({
    mode: "native",
    ocrVersion: "1.14.14",
    base: "origin/main",
    head: "abc",
    dirty: false,
    counts,
  }).replace("<fixed, or why not>", "Fixed the high one.");
  assert.deepEqual(checkBody(filled(block)), []);
});

test("an empty template fails", () => {
  const block = formatSummary({
    mode: "delegate",
    ocrVersion: "1.14.14",
    base: "main",
    head: "abc",
    dirty: true,
    counts: null,
  });
  const problems = checkBody(block);
  assert.ok(problems.some((p) => p.includes("Tick the box")));
  assert.ok(problems.some((p) => p.includes('"Findings"')));
  assert.ok(problems.some((p) => p.includes('"What I did about them"')));
});

test("a missing block or unticked box fails", () => {
  assert.equal(checkBody("").length, 2);
  assert.equal(checkBody(null).length, 2);
  assert.ok(checkBody("- [ ] I ran Open Code Review on this branch").length >= 1);
});

test("Windows line endings are accepted", () => {
  const block = formatSummary({
    mode: "native",
    ocrVersion: "1.14.14",
    base: "main",
    head: "abc",
    dirty: false,
    counts: { critical: 0, high: 0, medium: 0, low: 0 },
  }).replace("<fixed, or why not>", "Nothing to fix.");
  assert.deepEqual(checkBody(filled(block).replace(/\n/g, "\r\n")), []);
});
