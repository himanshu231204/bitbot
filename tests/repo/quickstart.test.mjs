// The QUICKSTART demo pipes tests/fixtures/quickstart/hello.ndjson into the
// worker. Keep every line a valid v0 message so the docs never drift.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMessage } from "@bitbot/contracts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("quickstart demo input is valid v0 messages", () => {
  const lines = readFileSync(join(root, "tests/fixtures/quickstart/hello.ndjson"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.deepEqual(validateMessage(JSON.parse(line)), [], line);
});
