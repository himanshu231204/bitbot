// Keeps the project version the same in every package manifest, so a
// release bump can't miss one. CHANGELOG.md must have an entry for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");
const version = JSON.parse(read("package.json")).version;

test("root version is valid SemVer", () => {
  assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
});

test("all package manifests share the root version", () => {
  const packages = ["packages/contracts", "packages/integrations"];
  for (const p of ["apps/desktop", ...packages]) {
    assert.equal(JSON.parse(read(`${p}/package.json`)).version, version, p);
  }
  // The packaged app stages production dependencies, so it must name both.
  const lock = JSON.parse(read("package-lock.json")).packages["apps/desktop"].dependencies;
  const { dependencies } = JSON.parse(read("apps/desktop/package.json"));
  for (const p of packages) {
    const { name } = JSON.parse(read(`${p}/package.json`));
    assert.equal(dependencies[name], version, name);
    assert.equal(lock[name], version, `${name} in package-lock.json`);
  }
  const py = read("workers/agent/pyproject.toml").match(/^version\s*=\s*"([^"]+)"/m);
  assert.ok(py, "workers/agent/pyproject.toml has no version");
  assert.equal(py[1], version, "workers/agent/pyproject.toml");
});

test("CHANGELOG has an Unreleased section and an entry for the current version", () => {
  const log = read("CHANGELOG.md");
  assert.match(log, /^## \[Unreleased\]/m);
  assert.ok(log.includes(`## [${version}]`), `CHANGELOG.md has no [${version}] entry`);
});
