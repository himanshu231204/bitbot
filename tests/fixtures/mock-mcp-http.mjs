// Scripted local MCP server over Streamable HTTP for connector host tests.
// Offline, deterministic, test credentials only. No real timers are needed:
// the script says what each tools/call does, in order, per tool.
import { createServer } from "node:http";

/**
 * script: { [tool]: Array<"ok" | "401" | "429" | "hang" | "apply_then_hang" | "apply_then_drop" | "drop" | "429_no_header"> }
 * The last entry repeats. "apply_then_drop" records the write, then cuts the
 * connection so the client cannot tell whether it happened.
 */
export async function startMock(script = {}) {
  const state = { requests: [], calls: {}, applied: [], hung: [] };
  const step = (tool) => {
    const list = script[tool] ?? ["ok"];
    const n = state.calls[tool] ?? 0;
    state.calls[tool] = n + 1;
    return list[Math.min(n, list.length - 1)];
  };
  const tools = [
    { name: "list_items", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "create_draft", inputSchema: { type: "object" } },
    { name: "publish_post", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "find_post", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  ];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    if (req.method === "DELETE") return void res.writeHead(204).end();
    const msg = JSON.parse(body);
    state.requests.push(msg.method);
    const json = (result) => {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "mock" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    };
    if (msg.id === undefined) return void res.writeHead(202).end();
    if (msg.method === "initialize") return json({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "mock", version: "0" } });
    if (msg.method === "tools/list") return json({ tools });
    const { name, arguments: args } = msg.params;
    const action = step(name);
    if (action === "401") return void res.writeHead(401).end();
    if (action === "429") return void res.writeHead(429, { "retry-after": "2" }).end();
    if (action === "429_no_header") return void res.writeHead(429).end();
    if (action === "apply_then_hang") {
      state.applied.push({ name, args });
      return void state.hung.push(res);
    }
    if (action === "hang") return void state.hung.push(res);
    if (action === "drop") return void req.socket.destroy();
    if (action === "apply_then_drop") {
      state.applied.push({ name, args });
      return void req.socket.destroy();
    }
    if (name === "publish_post" || name === "create_draft") state.applied.push({ name, args });
    if (name === "find_post") {
      const hit = state.applied.find((a) => a.args?.key === args?.key);
      return json({ content: [{ type: "text", text: JSON.stringify({ found: !!hit }) }] });
    }
    json({ content: [{ type: "text", text: "ok" }] });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    state,
    count: (tool) => state.calls[tool] ?? 0,
    async stop() {
      for (const r of state.hung) r.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

export const manifestFor = (url, over = {}) => ({
  name: "mock",
  transport: "streamable_http",
  endpoint: url,
  auth: "api_key",
  tools: ["list_items", "create_draft", "publish_post", "find_post"],
  permissions: ["read", "draft", "publish"],
  ...over,
});
