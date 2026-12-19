// Scripted failure cases against the mock MCP server (#48).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { ConnectorHost } from "@bitbot/integrations";
import { startMock, manifestFor } from "../fixtures/mock-mcp-http.mjs";

let mock, host;
afterEach(async () => {
  await host?.shutdown();
  await mock?.stop();
  mock = host = undefined;
});

const sleeps = [];
async function setup(script, opts = {}) {
  mock = await startMock(script);
  sleeps.length = 0;
  host = new ConnectorHost({
    credentials: { get: () => "test-token" },
    authorize: async () => true,
    sleep: async (ms) => void sleeps.push(ms), // deterministic time: no real waiting
    timeoutMs: 200,
    ...opts,
  });
  host.register(manifestFor(mock.url));
  await host.connect("mock");
}
const fail = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => e,
  );

test("read succeeds on the first try with one request", async () => {
  await setup();
  await host.callToolSafely("mock__list_items", {});
  assert.equal(mock.count("list_items"), 1);
});

test("draft is created once and needs approval", async () => {
  await setup();
  await host.callToolSafely("mock__create_draft", { key: "d1" });
  assert.deepEqual(
    mock.state.applied.map((a) => a.name),
    ["create_draft"],
  );
});

test("revoked token fails with auth_revoked and is never retried", async () => {
  await setup({ list_items: ["401"] });
  const e = await fail(host.callToolSafely("mock__list_items", {}));
  assert.equal(e.code, "auth_revoked");
  assert.equal(mock.count("list_items"), 1);
});

test("429 on a read waits retry-after, then retries and succeeds", async () => {
  await setup({ list_items: ["429", "ok"] });
  await host.callToolSafely("mock__list_items", {});
  assert.deepEqual(sleeps, [2000]);
  assert.equal(mock.count("list_items"), 2);
});

test("429 on a write is safe to retry because the provider refused it", async () => {
  await setup({ publish_post: ["429", "ok"] });
  await host.callToolSafely("mock__publish_post", { key: "p1" });
  assert.equal(mock.count("publish_post"), 2);
  assert.equal(mock.state.applied.length, 1);
});

test("429 forever stops after max attempts and reports rate_limited", async () => {
  await setup({ list_items: ["429"] });
  const e = await fail(host.callToolSafely("mock__list_items", {}, { maxAttempts: 3 }));
  assert.equal(e.code, "rate_limited");
  assert.equal(mock.count("list_items"), 3);
});

test("a read that times out is retried", async () => {
  await setup({ list_items: ["hang", "ok"] });
  await host.callToolSafely("mock__list_items", {});
  assert.equal(mock.count("list_items"), 2);
});

test("ambiguous write without a reconcile hook is never retried", async () => {
  await setup({ publish_post: ["apply_then_drop", "ok"] });
  const e = await fail(host.callToolSafely("mock__publish_post", { key: "p2" }));
  assert.equal(e.code, "outcome_unknown");
  assert.equal(mock.count("publish_post"), 1);
  assert.equal(mock.state.applied.length, 1);
});

test("ambiguous write that did apply is reconciled, not resent", async () => {
  await setup({ publish_post: ["apply_then_drop", "ok"] });
  const reconcile = async ({ args }) => {
    const r = await host.callTool("mock__find_post", { key: args.key });
    return JSON.parse(r.content[0].text).found ? { status: "done" } : { status: "not_done" };
  };
  const r = await host.callToolSafely("mock__publish_post", { key: "p3" }, { reconcile });
  assert.equal(r.reconciled, true);
  assert.equal(mock.count("publish_post"), 1, "no second publish");
  assert.equal(mock.count("find_post"), 1, "reconciled before deciding");
  assert.equal(mock.state.applied.length, 1);
});

test("ambiguous write that did not apply is retried exactly once after reconcile", async () => {
  await setup({ publish_post: ["drop", "ok"] });
  const order = [];
  const reconcile = async ({ args }) => {
    order.push(`reconcile:${mock.count("publish_post")}`);
    const r = await host.callTool("mock__find_post", { key: args.key });
    return JSON.parse(r.content[0].text).found ? { status: "done" } : { status: "not_done" };
  };
  await host.callToolSafely("mock__publish_post", { key: "p4" }, { reconcile });
  assert.deepEqual(order, ["reconcile:1"]);
  assert.equal(mock.count("publish_post"), 2);
  assert.equal(mock.state.applied.length, 1);
});

test("write timeout is treated as uncertain, and an unknown reconcile stops the retry", async () => {
  await setup({ publish_post: ["hang", "ok"] });
  const e = await fail(
    host.callToolSafely(
      "mock__publish_post",
      { key: "p5" },
      { reconcile: async () => ({ status: "unknown" }) },
    ),
  );
  assert.equal(e.code, "outcome_unknown");
  assert.equal(mock.count("publish_post"), 1);
});

test("a denied write never reaches the provider", async () => {
  await setup({}, { authorize: async () => false });
  const e = await fail(host.callToolSafely("mock__publish_post", { key: "p6" }));
  assert.equal(e.code, "permission_denied");
  assert.equal(mock.count("publish_post"), 0);
});

test("a retry does not ask for approval again", async () => {
  let asked = 0;
  await setup({ publish_post: ["429", "ok"] }, { authorize: async () => (asked++, true) });
  await host.callToolSafely("mock__publish_post", { key: "p7" });
  assert.equal(asked, 1);
});
