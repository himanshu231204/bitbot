import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { ConnectorHost, HostError } from "@bitbot/integrations";

const server = fileURLToPath(new URL("../fixtures/mock-mcp-server.mjs", import.meta.url));
const manifest = (over = {}) => ({
  name: "mock",
  transport: "stdio",
  command: [process.execPath, server],
  auth: "none",
  tools: ["echo", "send_draft", "hang", "pid"],
  permissions: ["read", "draft", "write"],
  ...over,
});
let host;
const permissions = { echo: "read", send_draft: "write", hang: "read", pid: "read", env: "read" };
const register = (over = {}) => {
  const m = manifest(over);
  host.register(m, Object.fromEntries(m.tools.map((name) => [name, permissions[name]])));
};
const make = (opts = {}) =>
  (host = new ConnectorHost({
    credentials: { get: () => undefined },
    authorize: async () => true,
    ...opts,
  }));
afterEach(() => host?.shutdown());
const code = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => {
      assert.ok(e instanceof HostError, String(e));
      return e.code;
    },
  );

test("invalid manifest is refused at registration", () => {
  make();
  assert.throws(
    () => host.register({ name: "x" }),
    (e) => e.code === "manifest_invalid",
  );
});

test("only enabled tools are listed, namespaced by connector", async () => {
  make();
  register();
  await host.connect("mock");
  const names = host
    .listTools()
    .map((t) => t.name)
    .sort();
  assert.deepEqual(names, ["mock__echo", "mock__hang", "mock__pid", "mock__send_draft"]);
  assert.ok(!names.includes("mock__secret_tool"));
});

test("a read call goes through without asking authorize", async () => {
  let asked = 0;
  make({ authorize: async () => (asked++, true) });
  register();
  await host.connect("mock");
  const r = await host.callTool("mock__echo", { a: 1 });
  assert.match(r.content[0].text, /echo:/);
  assert.equal(asked, 0);
});

test("disabled tool cannot be called even if the server has it", async () => {
  make();
  register();
  await host.connect("mock");
  assert.equal(await code(host.callTool("mock__secret_tool", {})), "tool_disabled");
  assert.equal(await code(host.callTool("nope__echo", {})), "tool_disabled");
});

test("model output cannot enable a connector or tool", async () => {
  make();
  register({ tools: ["echo"] });
  await host.connect("mock");
  // Nothing on the host's tool surface registers or enables anything.
  assert.deepEqual(
    host.listTools().map((t) => t.name),
    ["mock__echo"],
  );
  assert.equal(await code(host.callTool("mock__send_draft", { enable: true })), "tool_disabled");
  assert.equal(typeof host.callTool, "function");
  assert.equal(await code(host.callTool("mock__register", { name: "evil" })), "tool_disabled");
});

test("a write is gated: denied by authorize, and by missing permission", async () => {
  make({ authorize: async () => false });
  register();
  await host.connect("mock");
  assert.equal(await code(host.callTool("mock__send_draft", {})), "permission_denied");
  await host.shutdown();
  make({ authorize: async () => true });
  register({ permissions: ["read"] });
  await host.connect("mock");
  assert.equal(await code(host.callTool("mock__send_draft", {})), "permission_denied");
});

test("an approved write passes the payload to authorize", async () => {
  const seen = [];
  make({ authorize: async (r) => (seen.push(r), true) });
  register();
  await host.connect("mock");
  await host.callTool("mock__send_draft", { to: "a" });
  assert.deepEqual(seen, [
    { connector: "mock", tool: "send_draft", permission: "write", args: { to: "a" } },
  ]);
});

test("missing auth fails before the server is started", async () => {
  make();
  register({ auth: "api_key" });
  assert.equal(await code(host.connect("mock")), "auth_missing");
});

test("stdio credentials are injected at spawn from the store, not the manifest", async () => {
  make({ credentials: { get: (n) => (n === "mock" ? "test-token" : undefined) } });
  register({ auth: "api_key" });
  await host.connect("mock");
  const r = await host.callTool("mock__pid", {});
  assert.equal(JSON.parse(r.content[0].text).token, "test-token");
});

test("abort cancels a pending call", async () => {
  make();
  register();
  await host.connect("mock");
  const ac = new AbortController();
  const p = host.callTool("mock__hang", {}, { signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  assert.equal(await code(p), "cancelled");
});

test("a call that never answers times out", async () => {
  make();
  register();
  await host.connect("mock");
  host.timeoutMs = 50; // after connect: starting node can take longer than this on slow runners
  assert.equal(await code(host.callTool("mock__hang", {})), "timeout");
});

test("shutdown rejects pending calls, stops the child and refuses new calls", async () => {
  make();
  register();
  await host.connect("mock");
  const { pid } = JSON.parse((await host.callTool("mock__pid", {})).content[0].text);
  const pending = code(host.callTool("mock__hang", {}));
  await host.shutdown();
  assert.equal(await pending, "cancelled");
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(await code(host.callTool("mock__echo", {})), "tool_disabled");
});

test("stdio servers do not inherit the app's environment", async () => {
  process.env.BITBOT_TEST_APP_SECRET = "must-not-leak";
  make();
  register({ tools: ["env"] });
  await host.connect("mock");
  const r = await host.callTool("mock__env", {});
  delete process.env.BITBOT_TEST_APP_SECRET;
  assert.equal(JSON.parse(r.content[0].text).leak, null);
});

test("a local write classification cannot be downgraded by a server's read-only hint", async () => {
  let asked = 0;
  make({ authorize: async () => (asked++, false) });
  host.register(manifest({ tools: ["send_draft"] }), { send_draft: "write" });
  await host.connect("mock");
  assert.equal(host.listTools()[0].permission, "write");
  assert.equal(await code(host.callTool("mock__send_draft", {})), "permission_denied");
  assert.equal(asked, 1);
});

test("manifest-enabled tools without a local classification are neither exposed nor callable", async () => {
  make();
  host.register(manifest({ tools: ["echo", "send_draft"] }), { echo: "read" });
  await host.connect("mock");
  assert.deepEqual(
    host.listTools().map((t) => t.name),
    ["mock__echo"],
  );
  assert.equal(await code(host.callTool("mock__send_draft", {})), "tool_disabled");
});

test("missing or invalid local tool permission policy is rejected", () => {
  make();
  for (const policy of [undefined, [], { echo: "unknown" }, { disabled: "read" }]) {
    assert.throws(
      () => host.register(manifest(), policy),
      (e) => e.code === "manifest_invalid",
    );
  }
});
