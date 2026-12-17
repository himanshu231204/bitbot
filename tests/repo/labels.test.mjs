// .github/labels.json is the source of truth for labels. Every label a config
// or workflow adds must be in it, or the automation would invent labels.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkLabels, planLabelSync } from "../../.github/scripts/sync-labels.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const labels = JSON.parse(read(".github/labels.json"));
const names = new Set(labels.map((l) => l.name.toLowerCase()));

function assertKnown(list, where) {
  for (const name of list)
    assert.ok(names.has(name.toLowerCase()), `${where} uses "${name}", which isn't in labels.json`);
}

test("labels.json is valid", () => {
  assert.deepEqual(checkLabels(labels), []);
});

test("every label the PR labeler adds is in labels.json", () => {
  // Top-level keys: "quoted: label": or bare_label:
  const keys = [
    ...read(".github/labeler.yml").matchAll(/^(?:"([^"]+)"|([A-Za-z][^:\s]*)):\s*$/gm),
  ].map((m) => m[1] ?? m[2]);
  assert.ok(keys.length >= 5, "labeler.yml should define labels");
  assertKnown(keys, "labeler.yml");
});

test("every label Dependabot adds is in labels.json", () => {
  const lists = [...read(".github/dependabot.yml").matchAll(/^\s*labels:\s*\[(.*)\]\s*$/gm)];
  assert.ok(lists.length > 0);
  for (const [, list] of lists) {
    assertKnown(
      list.split(",").map((s) => s.trim().replace(/^"|"$/g, "")),
      "dependabot.yml",
    );
  }
});

test("every label the stale workflow uses is in labels.json", () => {
  const stale = read(".github/workflows/stale.yml");
  const keys = [
    "only-labels",
    "stale-issue-label",
    "stale-pr-label",
    "exempt-issue-labels",
    "exempt-pr-labels",
    "labels-to-remove-when-unstale",
    "labels-to-add-when-unstale",
  ];
  for (const k of keys) {
    const m = new RegExp(`^\\s*${k}:\\s*"?([^"\\n]+)"?\\s*$`, "m").exec(stale);
    assert.ok(m, `stale.yml sets ${k}`);
    assertKnown(
      m[1].split(",").map((s) => s.trim()),
      `stale.yml ${k}`,
    );
  }
});

test("every label an issue form adds is in labels.json", () => {
  const dir = ".github/ISSUE_TEMPLATE";
  for (const file of readdirSync(join(root, dir)).filter(
    (f) => f.endsWith(".yml") && f !== "config.yml",
  )) {
    const m = /^labels:\s*\[(.*)\]\s*$/m.exec(read(`${dir}/${file}`));
    if (m)
      assertKnown(
        m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")),
        file,
      );
  }
});

test("checkLabels finds bad colors, missing descriptions and duplicates", () => {
  const problems = checkLabels([
    { name: "bug", color: "#d73a4a", description: "Broken" },
    { name: "docs", color: "0075ca", description: "" },
    { name: "Docs", color: "0075ca", description: "Docs again" },
  ]);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /hex color/);
  assert.match(problems[1], /no description/);
  assert.match(problems[2], /listed twice/);
});

test("planLabelSync creates, updates and reports, matching names case-insensitively", () => {
  const existing = [
    { name: "bug", color: "d73a4a", description: "Something isn't working" },
    { name: "Size: S", color: "000000", description: "About a day of work" },
    { name: "wontfix", color: "ffffff", description: "This will not be worked on" },
    { name: "old label", color: "cccccc", description: "Unused" },
  ];
  const wanted = [
    { name: "bug", color: "D73A4A", description: "Something isn't working" },
    { name: "size: S", color: "c2e0c6", description: "About a day of work" },
    { name: "wontfix", color: "ffffff", description: "This will not be worked on" },
    { name: "pinned", color: "0e8a16", description: "Never marked stale" },
  ];
  const plan = planLabelSync(existing, wanted);
  assert.deepEqual(plan.create, [
    { name: "pinned", color: "0e8a16", description: "Never marked stale" },
  ]);
  assert.deepEqual(plan.update, [
    {
      current_name: "Size: S",
      new_name: "size: S",
      color: "c2e0c6",
      description: "About a day of work",
    },
  ]);
  assert.deepEqual(plan.unlisted, ["old label"]);
});
