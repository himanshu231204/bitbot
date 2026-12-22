// The bar's connector IPC: main validates the sender and every argument, and
// asks in its own dialog before anything is connected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { connectorHooks, registerConnectorIpc, connectorPrompt } = require(
  join(app, "dist/main/connectors/connector-ipc.js"),
);
const { CHANNELS } = require(join(app, "dist/shared/ipc.js"));
const BAR = { bar: true };
const STATUS = [{ id: "gmail", title: "Gmail", state: "off", account: null }];

function setup({ confirm = async () => true, folder = "/work" } = {}) {
  const handlers = {};
  const calls = [];
  const note =
    (name, value) =>
    async (...args) => (calls.push([name, ...args]), value);
  const service = {
    status: () => STATUS,
    connectGmail: note("gmail", { ok: true }),
    connectBuffer: note("buffer", { ok: true }),
    disconnect: note("disconnect", { ok: true }),
    setGitFolder: (f) => void calls.push(["git", f]),
  };
  const prompts = [];
  registerConnectorIpc({
    ipcMain: { handle: (channel, fn) => (handlers[channel] = fn) },
    fromBar: (event) => event === BAR,
    confirm: async (p) => (prompts.push(p), confirm(p)),
    pickFolder: async () => folder,
    service: async () => service,
  });
  return {
    calls,
    prompts,
    status: (event = BAR) => handlers[CHANNELS.connectorStatus](event),
    connect: (id, input, event = BAR) => handlers[CHANNELS.connectConnector](event, id, input),
    disconnect: (id, event = BAR) => handlers[CHANNELS.disconnectConnector](event, id),
  };
}

test("each connector is confirmed in main's own dialog, then connected", async () => {
  const s = setup();
  assert.deepEqual(await s.status(), STATUS);
  assert.deepEqual(await s.connect("gmail", { clientId: "a", clientSecret: "b" }), { ok: true });
  assert.deepEqual(await s.connect("buffer", { apiKey: "k" }), { ok: true });
  assert.deepEqual(await s.connect("git"), { ok: true });
  assert.deepEqual(await s.disconnect("gmail"), { ok: true });
  assert.deepEqual(await s.disconnect("git"), { ok: true });
  assert.deepEqual(s.calls, [
    ["gmail", { clientId: "a", clientSecret: "b" }],
    ["buffer", { apiKey: "k" }],
    ["git", "/work"],
    ["disconnect", "gmail"],
    ["git", null],
  ]);
  assert.equal(s.prompts.length, 3);
});

test("no confirmation or no folder means no connection", async () => {
  const no = setup({ confirm: async () => false });
  for (const id of ["gmail", "buffer", "git"]) assert.equal((await no.connect(id, {})).ok, false);
  assert.deepEqual(no.calls, []);
  const none = setup({ folder: null });
  assert.equal((await none.connect("git")).ok, false);
  assert.deepEqual(none.calls, []);
});

test("other senders and unknown connectors are refused", async () => {
  const s = setup();
  assert.deepEqual(await s.status({}), []);
  assert.equal((await s.connect("gmail", {}, {})).ok, false);
  assert.equal((await s.disconnect("gmail", {})).ok, false);
  for (const id of ["slack", "__proto__", "constructor", null, 7, ["gmail"]]) {
    assert.equal((await s.connect(id, {})).ok, false);
    await s.disconnect(id);
  }
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.prompts, []);
});

test("only a Gemini Live session is offered connectors or may call them", async () => {
  const signal = new AbortController().signal;
  const called = [];
  const service = {
    tools: () => [{ name: "git__status" }],
    call: async (p) => (called.push(p), { ok: true, detail: "" }),
  };
  for (const [gemini, tools, ok] of [
    [true, 1, true],
    [false, 0, false],
  ]) {
    const hooks = connectorHooks(
      () => service,
      () => gemini,
    );
    assert.equal(hooks.tools().length, tools);
    assert.equal((await hooks.call({ tool: "git__status", arguments: {} }, signal)).ok, ok);
  }
  assert.equal(called.length, 1);
  const early = connectorHooks(
    () => null,
    () => true,
  );
  assert.deepEqual(early.tools(), []);
  assert.equal((await early.call({ tool: "x", arguments: {} }, signal)).ok, false);
});

test("the prompt says what is read, where it goes and that changes are reviewed", () => {
  for (const id of ["gmail", "buffer", "git"]) {
    assert.match(connectorPrompt(id).detail, /sent to Google Gemini/);
    assert.match(connectorPrompt(id).detail, /only in a Gemini Live session/);
  }
  for (const id of ["gmail", "buffer"])
    assert.match(connectorPrompt(id).detail, /shows? you/);
  assert.match(connectorPrompt("buffer").detail, /every organization/);
  assert.match(connectorPrompt("git").detail, /never changes/);
});
