import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
  diagramOk,
  formatReport,
  routeEnv,
  routeSkipReason,
  runRoute,
  summarizeRoute,
} from "../../scripts/benchmark.mjs";

const python = process.env.BITBOT_PYTHON || (process.platform === "win32" ? "python" : "python3");
const hasPython = spawnSync(python, ["--version"]).status === 0;

test("a diagram counts only with three boxes and arrows between them", () => {
  const node = (id) => ({ id, label: id });
  const good = { nodes: ["a", "b", "c"].map(node), edges: [{ from: "a", to: "b" }] };
  assert.ok(diagramOk(good));
  assert.ok(!diagramOk({ ...good, nodes: good.nodes.slice(0, 2) }));
  assert.ok(!diagramOk({ ...good, edges: [] }));
  assert.ok(!diagramOk({ ...good, edges: [{ from: "a", to: "z" }] }));
});

test("summary counts failures, skips Stops that came too late and never invents a zero", () => {
  const summary = summarizeRoute([
    { kind: "task", ok: true, firstOutputMs: 10, proposalMs: 20, completeMs: 30 },
    { kind: "task", ok: false, problem: "timed out" },
    { kind: "stop", ok: true, stopAckMs: 5, staleAfterStop: 0, inFlight: 1 },
    { kind: "stop", ok: false, stopAckMs: 7, staleAfterStop: 2, inFlight: 0 },
    { kind: "stop", skipped: "finished before Stop" },
  ]);
  assert.deepEqual(summary.tasks, { n: 2, ok: 1 });
  assert.deepEqual(summary.stops, { n: 2, ok: 1, skipped: 1, staleAfterStop: 2, inFlight: 1 });
  assert.deepEqual(summary.proposalMs, { n: 1, p50: 20, p95: 20 });
  assert.deepEqual(summary.stopAckMs, { n: 2, p50: 5, p95: 7 });
  assert.deepEqual(summary.failures, { "timed out": 1 });
  assert.deepEqual(summarizeRoute([]).proposalMs, { n: 0, p50: null, p95: null });
});

test("a billed or unreachable route is not run, with the reason", async () => {
  const env = { GEMINI_API_KEY: "test-canary-key" };
  assert.match(await routeSkipReason("gemini_live", { env, live: false }), /--live/);
  assert.match(await routeSkipReason("gemini_live", { env: {}, live: true }), /no API key/);
  assert.equal(await routeSkipReason("gemini_live", { env, live: true }), null);
  const offline = { env, ollamaModel: "gemma3:4b" };
  assert.match(
    await routeSkipReason("ollama", { ...offline, ollamaHost: "http://127.0.0.1:9" }),
    /not reachable/,
  );
  assert.match(
    await routeSkipReason("ollama", { ...offline, ollamaHost: "http://example.com:11434" }),
    /loopback/,
  );
});

test("only the Gemini route's worker receives a key", () => {
  const env = { GEMINI_API_KEY: "test-canary-key", Google_Api_Key: "test-canary-key", PATH: "/b" };
  for (const route of ["fake", "ollama"]) {
    assert.doesNotMatch(JSON.stringify(routeEnv(route, env)), /canary/);
  }
  assert.equal(routeEnv("gemini_live", env).GEMINI_API_KEY, "test-canary-key");
});

test("the report says what did not run", () => {
  const report = formatReport({
    machine: "test machine",
    network: "none",
    date: "2000-01-01",
    routes: [{ route: "ollama", skipped: "Ollama is not reachable" }],
  });
  assert.match(report, /ollama.*not run: Ollama is not reachable/);
  assert.match(report, /Network: none/);
});

test("the fake route runs through the real worker", { skip: !hasPython }, async () => {
  const route = await runRoute("fake", { runs: 2, env: process.env });
  assert.equal(route.skipped, undefined);
  assert.deepEqual(route.summary.tasks, { n: 8, ok: 8 });
  assert.deepEqual(route.summary.stops, {
    n: 2,
    ok: 2,
    skipped: 0,
    staleAfterStop: 0,
    inFlight: route.summary.stops.inFlight,
  });
  assert.equal(route.summary.proposalMs.n, 8);
  assert.ok(route.summary.proposalMs.p50 > 0);
  assert.equal(route.summary.costPerTaskUsd, 0);
});
