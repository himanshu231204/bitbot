// Host behaviour the Gmail and Buffer connectors need: locally reviewed tool
// schemas, provider confirmations, Stop during a review, disconnect.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ConnectorHost } from "@bitbot/integrations";
import { startToolServer } from "../fixtures/mock-tool-server.mjs";

const cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const fail = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => e,
  );
const ask = (over = {}) => ({
  resultType: "input_required",
  requestState: "opaque",
  inputRequests: {
    approval_choice: {
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Send to **a@example.com**?",
        requestedSchema: {
          type: "object",
          required: ["approval_choice"],
          properties: {
            approval_choice: {
              type: "string",
              title: "Allow?",
              enum: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"],
            },
          },
        },
      },
    },
  },
  ...over,
});
const TOOLS = {
  find: {
    description: "Find things.",
    inputSchema: {
      type: "object",
      properties: { q: { type: "string", maxLength: 5 } },
      additionalProperties: false,
    },
  },
  send: {
    description: "Send it.",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string" } },
      required: ["to"],
      additionalProperties: false,
    },
  },
};
async function setup({
  onCall,
  protocol = "2026-07-28",
  pageSize,
  sessions,
  schemas,
  ...deps
} = {}) {
  const mock = await startToolServer({
    tools: ["find", "send", "purge"],
    onCall,
    pageSize,
    sessions,
    schemas,
  });
  cleanup.push(() => mock.stop());
  const host = new ConnectorHost({
    credentials: { get: () => "test-token" },
    authorize: async () => true,
    sleep: async () => {},
    timeoutMs: 300,
    ...deps,
  });
  cleanup.push(() => host.shutdown());
  host.register(
    {
      name: "mock",
      transport: "streamable_http",
      endpoint: mock.url,
      auth: "oauth",
      tools: ["find", "send"],
      permissions: ["read", "write"],
    },
    { find: "read", send: "write" },
    { tools: TOOLS, protocol },
  );
  await host.connect("mock");
  return { host, mock };
}

test("the 2026-07-28 protocol starts without a session and says what the client can do", async () => {
  const { mock } = await setup({ pageSize: 1 });
  assert.deepEqual(
    mock.state.requests.map((r) => r.method),
    ["tools/list", "tools/list", "tools/list"],
  );
  const { headers, params } = mock.state.requests[0];
  assert.equal(headers["mcp-protocol-version"], "2026-07-28");
  assert.deepEqual(params._meta["io.modelcontextprotocol/clientCapabilities"], {
    elicitation: { form: {} },
  });
});

test("2026-07-28 requests repeat the method and tool name in headers; 2025-06-18 ones do not", async () => {
  const sent = async (protocol) => {
    const { host, mock } = await setup({ protocol });
    await host.callTool("mock__find", { q: "a" });
    return mock.state.requests.map((r) => [
      r.method,
      r.headers["mcp-method"],
      r.headers["mcp-name"],
    ]);
  };
  assert.deepEqual(await sent("2026-07-28"), [
    ["tools/list", "tools/list", undefined],
    ["tools/call", "tools/call", "find"],
  ]);
  for (const [, method, name] of await sent("2025-06-18"))
    assert.deepEqual([method, name], [undefined, undefined]);
});

test("parameters the server marks are repeated in headers, encoded when needed", async () => {
  const mark = (name, type = "string") => ({ type, "x-mcp-header": name });
  const { host, mock } = await setup({
    schemas: {
      find: { type: "object", properties: { q: mark("Query"), limit: mark("Limit", "integer") } },
    },
  });
  for (const [q, header] of [
    ["abc", "abc"],
    ["é", "=?base64?w6k=?="],
    [" a ", "=?base64?IGEg?="],
  ]) {
    await host.callTool("mock__find", { q });
    const { headers } = mock.state.requests.at(-1);
    assert.equal(headers["mcp-param-query"], header);
    assert.equal("mcp-param-limit" in headers, false);
  }
});

test("a tool whose header marks break the rules is not offered", async () => {
  for (const properties of [
    { q: { type: "string", "x-mcp-header": "" } },
    { q: { type: "string", "x-mcp-header": "a\r\nX-Evil: 1" } },
    { q: { type: "number", "x-mcp-header": "Q" } },
    { q: { type: "string", "x-mcp-header": "Q" }, r: { type: "string", "x-mcp-header": "q" } },
    { q: { type: "array", items: { type: "string", "x-mcp-header": "Q" } } },
    { q: { anyOf: [{ type: "string", "x-mcp-header": "Q" }] } },
  ]) {
    const { host } = await setup({ schemas: { find: { type: "object", properties } } });
    assert.deepEqual(
      host.listTools().map((t) => t.tool),
      ["send"],
      JSON.stringify(properties),
    );
  }
});

test("a result type this client does not know is not taken as done", async () => {
  const { host } = await setup({ onCall: () => ({ resultType: "task", content: [] }) });
  assert.equal(
    (await fail(host.callToolSafely("mock__send", { to: "a" }))).code,
    "outcome_unknown",
  );
  assert.equal((await fail(host.callTool("mock__find", {}))).code, "transport_error");
});

test("an ended session drops the connection and is never followed by a resend", async () => {
  const { host, mock } = await setup({ protocol: "2025-06-18", sessions: true });
  assert.equal(mock.state.issued, 1);
  mock.expire();
  assert.equal(
    (await fail(host.callToolSafely("mock__send", { to: "a" }))).code,
    "session_expired",
  );
  assert.deepEqual(host.listTools(), []);
  assert.equal(mock.state.deletes, 0, "there is no session left to end");
  await host.connect("mock");
  assert.equal(mock.state.issued, 2);
  assert.equal(mock.calls("send").length, 0);
  await host.callToolSafely("mock__send", { to: "a" });
  assert.equal(mock.calls("send").length, 1);
});

test("ending a session does not follow a redirect with the credential", async () => {
  const seen = [];
  const other = createServer((req, res) => (seen.push(req.headers), res.writeHead(204).end()));
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  const front = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    if (req.method === "DELETE")
      return void res
        .writeHead(307, { location: `http://127.0.0.1:${other.address().port}/` })
        .end();
    const { id, method } = JSON.parse(body);
    if (id === undefined) return void res.writeHead(202).end();
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id, result: method === "tools/list" ? { tools: [] } : {} }),
    );
  });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  cleanup.push(() => {
    for (const s of [other, front]) {
      s.closeAllConnections();
      s.close();
    }
  });
  const host = new ConnectorHost({ credentials: { get: () => "test-token" } });
  host.register(
    {
      name: "mock",
      transport: "streamable_http",
      endpoint: `http://127.0.0.1:${front.address().port}/mcp`,
      auth: "oauth",
      tools: ["find"],
      permissions: ["read"],
    },
    { find: "read" },
  );
  await host.connect("mock");
  await host.shutdown();
  assert.deepEqual(seen, []);
});

test("tool text comes from the local review, never from the server", async () => {
  const { host } = await setup();
  assert.deepEqual(
    host.listTools().map((t) => [t.name, t.description, t.inputSchema]),
    [
      ["mock__find", "Find things.", TOOLS.find.inputSchema],
      ["mock__send", "Send it.", TOOLS.send.inputSchema],
    ],
  );
});

test("arguments outside the reviewed schema are refused before review and dispatch", async () => {
  const reviews = [];
  const { host, mock } = await setup({ authorize: async (r) => reviews.push(r) > 0 });
  for (const args of [{}, { to: 1 }, { to: "a", draftId: "d-1" }, null, "x"]) {
    assert.equal((await fail(host.callToolSafely("mock__send", args))).code, "invalid_arguments");
  }
  assert.equal(reviews.length, 0);
  assert.equal(mock.state.calls.length, 0);
});

test("a tool without a reviewed schema cannot be registered", () => {
  const host = new ConnectorHost({ credentials: { get: () => "x" } });
  assert.throws(
    () =>
      host.register(
        {
          name: "m",
          transport: "streamable_http",
          endpoint: "https://example.com/mcp",
          auth: "none",
          tools: ["find"],
          permissions: ["read"],
        },
        { find: "read" },
        { tools: {} },
      ),
    /reviewed schema/,
  );
});

test("a provider confirmation is shown to the user and answered once", async () => {
  const asked = [];
  const { host, mock } = await setup({
    onCall: (_n, _a, params) =>
      params.requestState ? { content: [{ type: "text", text: "sent" }] } : ask(),
    elicit: async (request) => (asked.push(request), true),
  });
  const result = await host.callToolSafely("mock__send", { to: "a" });
  assert.equal(result.content[0].text, "sent");
  assert.deepEqual(asked, [
    {
      connector: "mock",
      tool: "send",
      permission: "write",
      args: { to: "a" },
      message: "Send to **a@example.com**?",
      title: "Allow?",
    },
  ]);
  const second = mock.state.calls[1].params;
  assert.deepEqual(second.arguments, { to: "a" });
  assert.equal(second.requestState, "opaque");
  assert.deepEqual(second.inputResponses, {
    approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } },
  });
});

test("a declined, unanswerable or unknown provider confirmation sends nothing more", async () => {
  const noOnce = ask();
  noOnce.inputRequests.approval_choice.params.requestedSchema.properties.approval_choice.enum = [
    "ALLOW_TOOL_ALWAYS",
  ];
  for (const [reply, elicit] of [
    [ask(), async () => false],
    [ask(), async () => "yes"],
    [ask(), undefined],
    [noOnce, async () => true],
    [ask({ inputRequests: { other: {} } }), async () => true],
    [ask({ requestState: undefined }), async () => true],
  ]) {
    const { host, mock } = await setup({ onCall: () => reply, elicit });
    assert.equal(
      (await fail(host.callToolSafely("mock__send", { to: "a" }))).code,
      "permission_denied",
    );
    assert.equal(mock.state.calls.length, 1);
  }
});

test("a provider that keeps asking is given up on", async () => {
  const { host, mock } = await setup({ onCall: () => ask(), elicit: async () => true });
  assert.equal(
    (await fail(host.callToolSafely("mock__send", { to: "a" }))).code,
    "permission_denied",
  );
  assert.equal(mock.state.calls.length, 3);
});

test("Stop during a provider confirmation sends nothing more", async () => {
  const stop = new AbortController();
  const { host, mock } = await setup({
    onCall: () => ask(),
    elicit: (_r, signal) => {
      assert.equal(signal.aborted, false);
      setTimeout(() => stop.abort(), 5);
      return new Promise(() => {}); // a dialog that never closes
    },
  });
  const e = await fail(host.callToolSafely("mock__send", { to: "a" }, { signal: stop.signal }));
  assert.equal(e.code, "cancelled");
  assert.equal(mock.state.calls.length, 1);
});

test("Stop during a review rejects at once, and a late approval sends nothing", async () => {
  const stop = new AbortController();
  let approve;
  const { host, mock } = await setup({
    authorize: (_r, signal) => {
      assert.ok(signal instanceof AbortSignal);
      return new Promise((r) => (approve = r));
    },
  });
  const call = fail(host.callToolSafely("mock__send", { to: "a" }, { signal: stop.signal }));
  await new Promise((r) => setTimeout(r, 5));
  stop.abort();
  assert.equal((await call).code, "cancelled");
  approve(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mock.state.calls.length, 0);
});

test("only a literal true approves", async () => {
  const { host, mock } = await setup({ authorize: async () => "ok" });
  assert.equal(
    (await fail(host.callToolSafely("mock__send", { to: "a" }))).code,
    "permission_denied",
  );
  assert.equal(mock.state.calls.length, 0);
});

test("disconnecting during a review sends nothing, and the connector can come back", async () => {
  let approve;
  const { host, mock } = await setup({ authorize: () => new Promise((r) => (approve = r)) });
  const call = fail(host.callToolSafely("mock__send", { to: "a" }));
  await new Promise((r) => setTimeout(r, 5));
  await host.disconnect("mock");
  approve(true);
  assert.equal((await call).code, "tool_disabled");
  assert.equal(mock.state.calls.length, 0);
  assert.deepEqual(host.listTools(), []);
  await host.connect("mock");
  assert.equal(host.listTools().length, 2);
});

test("a long provider back-off is reported instead of waited for", async () => {
  const { host, mock } = await setup({
    onCall: () => ({ status: 429, headers: { "retry-after": "600" } }),
    maxRetryWaitMs: 5000,
  });
  const e = await fail(host.callToolSafely("mock__find", {}));
  assert.equal(e.code, "rate_limited");
  assert.equal(e.retryAfterMs, 600000);
  assert.equal(mock.state.calls.length, 1);
});

test("an oversized reply and a redirect are refused", async () => {
  const { host } = await setup({
    onCall: () => ({ content: [{ type: "text", text: "x".repeat(5000) }] }),
    maxResponseBytes: 4000,
  });
  assert.match((await fail(host.callTool("mock__find", {}))).message, /too large/);

  const seen = [];
  const other = createServer((req, res) => {
    seen.push(req.headers);
    res.end("{}");
  });
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise((r) => other.close(r)));
  const { host: h2 } = await setup({
    onCall: () => ({
      status: 307,
      headers: { location: `http://127.0.0.1:${other.address().port}/` },
    }),
  });
  assert.equal((await fail(h2.callTool("mock__find", {}))).code, "transport_error");
  assert.equal(seen.length, 0);
});
