// Contract tests for the TypeScript side. The Python worker tests check the
// same fixtures against the same schemas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMessage, diagramProblems } from "@bitbot/contracts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const schemaDir = join(root, "packages/contracts/schema");
const fixtures = join(root, "tests/fixtures");
const load = (p) => JSON.parse(readFileSync(p, "utf8"));

test("every schema file is valid JSON with a title", () => {
  const files = readdirSync(schemaDir).filter((f) => f.endsWith(".schema.json"));
  assert.ok(files.length >= 3);
  for (const f of files) assert.ok(load(join(schemaDir, f)).title, f);
});

test("valid diagram fixture has no problems", () => {
  assert.deepEqual(diagramProblems(load(join(fixtures, "diagram-basic.json"))), []);
});

test("invalid diagram fixture is caught", () => {
  assert.equal(diagramProblems(load(join(fixtures, "diagram-invalid-edge.json"))).length, 1);
});

test("duplicate node ids are caught", () => {
  const d = {
    nodes: [
      { id: "a", label: "A" },
      { id: "a", label: "B" },
    ],
    edges: [],
  };
  assert.deepEqual(diagramProblems(d), ['node id "a" is used more than once']);
});

test("valid message fixtures pass the schema", () => {
  for (const message of load(join(fixtures, "messages/valid.json"))) {
    assert.deepEqual(validateMessage(message), [], JSON.stringify(message));
  }
});

test("invalid message fixtures fail the schema", () => {
  for (const { why, message } of load(join(fixtures, "messages/invalid.json"))) {
    assert.notDeepEqual(validateMessage(message), [], why);
  }
});

test("diagrams in the fake Live script satisfy the diagram rules except the broken one", () => {
  const script = load(join(fixtures, "live/diagram-flow.json"));
  const diagrams = script.turns.flatMap((t) =>
    t.events.filter((e) => e.name === "draw_diagram").map((e) => [e.call_id, e.args.diagram]),
  );
  const broken = diagrams.filter(([, d]) => diagramProblems(d).length > 0).map(([id]) => id);
  assert.deepEqual(broken, ["call-broken"]);
});

test("every message type has a valid and an invalid fixture", () => {
  const schema = load(join(schemaDir, "message.v0.schema.json"));
  const valid = new Set(load(join(fixtures, "messages/valid.json")).map((m) => m.type));
  const invalid = new Set(
    load(join(fixtures, "messages/invalid.json")).map(({ message }) => message.type),
  );
  for (const type of schema.properties.type.enum) {
    assert.ok(valid.has(type), `no valid fixture for ${type}`);
    assert.ok(invalid.has(type), `no invalid fixture for ${type}`);
  }
});
