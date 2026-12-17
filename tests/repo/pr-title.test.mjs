import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTitle } from "../../.github/scripts/pr-title.mjs";

test("accepts Conventional Commit titles, with or without a scope", () => {
  for (const title of [
    "fix(worker): isolate stopped Gemini Live replies (#21)",
    "feat(desktop): editable diagram canvas in the bar",
    "docs: link on-screen guidance",
    "chore(deps): bump the npm-minor-and-patch group with 3 updates",
    "ci(deps): bump actions/checkout from 4 to 5",
    "feat(contracts)!: rename the ready message",
    'Revert "feat(desktop): editable diagram canvas in the bar"',
  ]) {
    assert.deepEqual(checkTitle(title), [], title);
  }
});

test("rejects titles without a type", () => {
  const [problem] = checkTitle("Make BitBot easier to contribute to");
  assert.match(problem, /Conventional Commits/);
});

test("rejects unknown types, a full stop and empty titles", () => {
  assert.match(checkTitle("feature: add a canvas")[0], /isn't a known type/);
  assert.match(checkTitle("docs: fix a typo.")[0], /full stop/);
  assert.match(checkTitle("  ")[0], /empty/);
  assert.match(checkTitle(`docs: ${"x".repeat(100)}`)[0], /100 characters/);
});
