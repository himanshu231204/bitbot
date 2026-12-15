// Contract smoke tests for the TypeScript side. Uses only Node built-ins so CI
// needs no install. Full JSON Schema validation arrives with the first PR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const schemaDir = join(root, "packages/contracts/schema");
const fixtures = join(root, "tests/fixtures");
const load = (p) => JSON.parse(readFileSync(p, "utf8"));

function danglingEdges(diagram) {
  const ids = new Set(diagram.nodes.map((n) => n.id));
  return diagram.edges.filter((e) => !ids.has(e.from) || !ids.has(e.to));
}

test("every schema file is valid JSON with a title", () => {
  const files = readdirSync(schemaDir).filter((f) => f.endsWith(".schema.json"));
  assert.ok(files.length >= 3);
  for (const f of files) assert.ok(load(join(schemaDir, f)).title, f);
});

test("valid diagram fixture has no dangling edges", () => {
  assert.deepEqual(danglingEdges(load(join(fixtures, "diagram-basic.json"))), []);
});

test("invalid diagram fixture is caught", () => {
  assert.equal(danglingEdges(load(join(fixtures, "diagram-invalid-edge.json"))).length, 1);
});
