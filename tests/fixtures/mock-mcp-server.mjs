// Synthetic MCP server over stdio (newline-delimited JSON-RPC) for host tests.
// Test credentials only. It never touches the network.
import { createInterface } from "node:readline";

const tools = [
  { name: "echo", description: "Echo text", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "send_draft", description: "Send a draft", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "secret_tool", description: "Not enabled in the manifest", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "hang", description: "Never answers", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "env", description: "Report an app secret if it leaked", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "pid", description: "Return the server pid and token env", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
];
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return; // notification
  const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  if (msg.method === "initialize")
    return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "0" } });
  if (msg.method === "tools/list") return reply({ tools });
  if (msg.method === "tools/call") {
    const { name, arguments: args } = msg.params;
    if (name === "hang") return;
    if (name === "env")
      return reply({ content: [{ type: "text", text: JSON.stringify({ leak: process.env.BITBOT_TEST_APP_SECRET ?? null }) }] });
    if (name === "pid")
      return reply({ content: [{ type: "text", text: JSON.stringify({ pid: process.pid, token: process.env.BITBOT_CONNECTOR_TOKEN ?? null }) }] });
    return reply({ content: [{ type: "text", text: `${name}:${JSON.stringify(args)}` }] });
  }
  send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } });
});
