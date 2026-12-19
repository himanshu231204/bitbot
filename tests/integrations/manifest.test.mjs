import { test } from "node:test";
import assert from "node:assert/strict";
import { validateManifest } from "@bitbot/contracts";

const stdio = {
  name: "mock",
  transport: "stdio",
  command: ["node", "server.mjs"],
  auth: "none",
  tools: ["echo"],
  permissions: ["read"],
};

test("a valid stdio manifest has no problems", () => {
  assert.deepEqual(validateManifest(stdio), []);
});

test("a missing required field is reported", () => {
  const { tools, ...rest } = stdio;
  assert.ok(validateManifest(rest).length > 0);
});

test("stdio needs a command and http needs an endpoint", () => {
  const { command, ...noCmd } = stdio;
  assert.ok(validateManifest(noCmd).length > 0);
  assert.ok(validateManifest({ ...noCmd, transport: "streamable_http" }).length > 0);
});

test("unknown fields such as a token are rejected", () => {
  assert.ok(validateManifest({ ...stdio, token: "abc" }).length > 0);
});

test("empty command, duplicate tools and plain http endpoints are rejected", () => {
  assert.ok(validateManifest({ ...stdio, command: [] }).length > 0);
  assert.ok(validateManifest({ ...stdio, tools: ["a", "a"] }).length > 0);
  const http = { ...stdio, transport: "streamable_http", endpoint: "http://example.com/mcp" };
  delete http.command;
  assert.ok(validateManifest(http).length > 0);
  assert.deepEqual(validateManifest({ ...http, endpoint: "https://example.com/mcp" }), []);
  assert.deepEqual(validateManifest({ ...http, endpoint: "http://127.0.0.1:8080/mcp" }), []);
});

test("credentials in the endpoint are rejected", () => {
  const http = { ...stdio, transport: "streamable_http" };
  delete http.command;
  assert.ok(validateManifest({ ...http, endpoint: "https://user:pw@example.com/mcp" }).length > 0);
  assert.ok(
    validateManifest({ ...http, endpoint: "https://example.com/mcp?api_key=abc" }).length > 0,
  );
});
