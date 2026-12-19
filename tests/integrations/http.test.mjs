import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ConnectorHost, HostError } from "@bitbot/integrations";

let srv, host;
afterEach(async () => {
  await host?.shutdown();
  await new Promise((r) => (srv ? srv.close(r) : r()));
  srv = undefined;
});
const code = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => {
      assert.ok(e instanceof HostError, String(e));
      return e.code;
    },
  );

async function start(handler) {
  const seen = [];
  srv = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    if (req.method === "DELETE") return void res.writeHead(204).end();
    const msg = JSON.parse(body);
    seen.push({
      auth: req.headers.authorization,
      session: req.headers["mcp-session-id"],
      method: msg.method,
    });
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const out = handler(msg, req, res);
    if (out) {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: out }));
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}/mcp`, seen };
}
const ok = (msg) =>
  msg.method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "m", version: "0" } }
    : msg.method === "tools/list"
      ? {
          tools: [
            { name: "echo", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
          ],
        }
      : { content: [{ type: "text", text: "hi" }] };
const manifest = (endpoint) => ({
  name: "web",
  transport: "streamable_http",
  endpoint,
  auth: "api_key",
  tools: ["echo"],
  permissions: ["read"],
});

test("http connector sends the credential per request and keeps the session id", async () => {
  const { url, seen } = await start(ok);
  let token = "t1";
  host = new ConnectorHost({ credentials: { get: () => token }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  await host.callTool("web__echo", {});
  token = "t2"; // rotated in the store; the next call uses it
  await host.callTool("web__echo", {});
  const calls = seen.filter((s) => s.method === "tools/call");
  assert.deepEqual(
    calls.map((c) => c.auth),
    ["Bearer t1", "Bearer t2"],
  );
  assert.equal(calls[0].session, "s1");
});

test("http missing auth fails without any request", async () => {
  const { url, seen } = await start(ok);
  host = new ConnectorHost({ credentials: { get: () => undefined }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  assert.equal(await code(host.connect("web")), "auth_missing");
  assert.equal(seen.length, 0);
});

test("401 maps to auth_revoked and 429 to rate_limited with retry-after", async () => {
  let mode = "ok";
  const { url } = await start((msg, req, res) => {
    if (msg.method === "tools/call" && mode === "401") {
      res.writeHead(401).end();
      return;
    }
    if (msg.method === "tools/call" && mode === "429") {
      res.writeHead(429, { "retry-after": "7" }).end();
      return;
    }
    return ok(msg);
  });
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  mode = "401";
  assert.equal(await code(host.callTool("web__echo", {})), "auth_revoked");
  mode = "429";
  const e = await host.callTool("web__echo", {}).catch((x) => x);
  assert.equal(e.code, "rate_limited");
  assert.equal(e.retryAfterMs, 7000);
});

test("http abort and shutdown reject pending calls", async () => {
  const { url } = await start((msg, req, res) =>
    msg.method === "tools/call" ? undefined : ok(msg),
  );
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  const ac = new AbortController();
  const p = host.callTool("web__echo", {}, { signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  assert.equal(await code(p), "cancelled");
  const p2 = host.callTool("web__echo", {});
  setTimeout(() => host.shutdown(), 20);
  assert.equal(await code(p2), "cancelled");
});

test("an SSE reply is read", async () => {
  const { url } = await start((msg, req, res) => {
    if (msg.method !== "tools/call") return ok(msg);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "sse" }] } })}\n\n`,
    );
  });
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  assert.equal((await host.callTool("web__echo", {})).content[0].text, "sse");
});

// Send headers and a partial body immediately, then finish later so the tests
// fail rather than hang if the client stops enforcing deadlines at the headers.
async function startSlowBody(onBody = () => {}) {
  return start((msg, req, res) => {
    if (msg.method !== "tools/call") return ok(msg);
    res.writeHead(200, { "content-type": "application/json" });
    const text = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: ok(msg) });
    res.write(text.slice(0, 12));
    onBody();
    const timer = setTimeout(() => res.end(text.slice(12)), 350);
    res.once("close", () => clearTimeout(timer));
  });
}

test("HTTP timeout includes a slow response body after headers", async () => {
  const { url } = await startSlowBody();
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  host.timeoutMs = 100;
  assert.equal(await code(host.callTool("web__echo", {})), "timeout");
});

test("HTTP abort cancels a response body after headers", async () => {
  const ac = new AbortController();
  const { url } = await startSlowBody(() => setTimeout(() => ac.abort(), 75));
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  assert.equal(await code(host.callTool("web__echo", {}, { signal: ac.signal })), "cancelled");
});

test("HTTP shutdown cancels a response body after headers", async () => {
  const { url } = await startSlowBody(() => setTimeout(() => host.shutdown(), 75));
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  assert.equal(await code(host.callTool("web__echo", {})), "cancelled");
});

test("SSE completes when the matching response arrives on a still-open stream", async () => {
  let closeStream;
  let ended = false;
  const { url } = await start((msg, req, res) => {
    if (msg.method !== "tools/call") return ok(msg);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      "event: message\r\ndata: " +
        JSON.stringify({ jsonrpc: "2.0", id: 999, result: { ignored: true } }) +
        "\r\n\r\n",
    );
    const data = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: ok(msg) });
    res.write("data: " + data.slice(0, 12));
    res.write(data.slice(12) + "\r\n\r\n");
    closeStream = setTimeout(() => {
      ended = true;
      res.end();
    }, 350);
    res.once("close", () => clearTimeout(closeStream));
  });
  host = new ConnectorHost({ credentials: { get: () => "t" }, authorize: async () => true });
  host.register(manifest(url), { echo: "read" });
  await host.connect("web");
  host.timeoutMs = 150;
  assert.equal((await host.callTool("web__echo", {})).content[0].text, "hi");
  assert.equal(ended, false, "client should not wait for the SSE connection to close");
});
