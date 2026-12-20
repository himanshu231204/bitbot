import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserTools, browserUrl, localRequestUrl } from "../dist/main/actions/browser-tools.js";

const live = () => new AbortController().signal;
function setup(options = {}) {
  let allowed = true;
  const calls = [];
  const page = {
    navigate: async (url) => {
      calls.push(url);
      return options.navigate ? options.navigate() : "Example";
    },
    read: async () => "example page",
    close: async () => calls.push("close"),
  };
  const tools = new BrowserTools({
    allowed: () => allowed,
    launch: async () => {
      calls.push("launch");
      return page;
    },
  });
  return { tools, calls, deny: () => (allowed = false) };
}

test("browser navigation and read reuse only the owned browser", async () => {
  const { tools, calls } = setup();
  assert.equal((await tools.read(live())).ok, false);
  assert.deepEqual(calls, []);
  assert.equal((await tools.navigate("https://example.com/", live())).ok, true);
  assert.match((await tools.read(live())).detail, /example page/);
  assert.deepEqual(calls, ["launch", "https://example.com/"]);
  await tools.close();
  assert.equal(calls.at(-1), "close");
});

test("invalid URL, revoked grant and already stopped request cannot launch", async () => {
  const { tools, calls, deny } = setup();
  for (const url of [
    "file:///x",
    "javascript:alert(1)",
    "https://u:p@example.com",
    "https://example.com/\n",
  ]) {
    assert.equal((await tools.navigate(url, live())).ok, false);
  }
  const controller = new AbortController();
  controller.abort();
  assert.equal((await tools.navigate("https://example.com", controller.signal)).ok, false);
  deny();
  assert.equal((await tools.navigate("https://example.com", live())).ok, false);
  assert.deepEqual(calls, []);
});

test("Stop closes the owned browser and rejects late results", async () => {
  let resolve;
  const { tools, calls } = setup({ navigate: () => new Promise((r) => (resolve = r)) });
  const c = new AbortController();
  const result = tools.navigate("https://example.com/", c.signal);
  while (!resolve) await new Promise((r) => setImmediate(r));
  assert.equal((await tools.read(live())).ok, false);
  c.abort();
  resolve("Late title");
  assert.equal((await result).ok, false);
  assert.ok(calls.includes("close"));
});

test("closing during launch disposes of the late browser without navigation", async () => {
  let release;
  const calls = [];
  const tools = new BrowserTools({
    allowed: () => true,
    launch: () => new Promise((r) => (release = r)),
  });
  const pending = tools.navigate("https://example.com/", live());
  await tools.close();
  release({ navigate: async () => calls.push("navigate"), close: async () => calls.push("close") });
  assert.equal((await pending).ok, false);
  assert.deepEqual(calls, ["close"]);
});

test("browser action requires matching fresh snapshot and confirmation", async () => {
  const calls = [];
  let allowed = false;
  const tools = new BrowserTools({
    allowed: () => true,
    launch: async () => ({
      navigate: async () => "loaded",
      read: async () => "e1: Button",
      action: async (a) => {
        calls.push(a);
        return "dispatched";
      },
      close: async () => calls.push("closed"),
    }),
    confirm: async () => allowed,
  });
  const signal = live();
  const command = { kind: "click", ref: "e1" };
  await tools.navigate("https://example.com", signal);
  assert.equal((await tools.action(command, signal, "old")).ok, false);
  const old = await tools.read(signal);
  const fresh = await tools.read(signal);
  assert.equal((await tools.action(command, signal, old.snapshot_id)).ok, false);
  assert.equal((await tools.action(command, live(), fresh.snapshot_id)).ok, false);
  assert.equal((await tools.action(command, signal, fresh.snapshot_id)).ok, false);
  assert.deepEqual(calls, []);
  allowed = true;
  const next = await tools.read(signal);
  assert.equal((await tools.action(command, signal, next.snapshot_id)).ok, true);
  assert.equal((await tools.action(command, signal, next.snapshot_id)).ok, false);
  assert.deepEqual(calls, [command]);
  await tools.close();
});

test("a page that fails to load is refused without closing the browser", async () => {
  let fail = false;
  const { tools, calls } = setup({
    navigate: () => {
      if (fail) throw new Error("Navigation failed");
      return "Example";
    },
  });
  assert.equal((await tools.navigate("https://example.com/", live())).ok, true);
  fail = true;
  assert.equal((await tools.navigate("https://example.com/missing", live())).ok, false);
  assert.equal(calls.includes("close"), false);
  fail = false;
  assert.equal((await tools.navigate("https://example.com/", live())).ok, true);
  assert.equal(calls.filter((c) => c === "launch").length, 1);
});

test("local and private network addresses are refused", async () => {
  const { tools, calls } = setup();
  for (const url of [
    "http://localhost:3000/",
    "http://app.localhost/",
    "http://printer.local/",
    "http://127.0.0.1/",
    "http://127.8.9.10/",
    "http://0.0.0.0/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/",
    "http://[::1]/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:192.168.1.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::127.0.0.1]/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://router/",
  ]) {
    assert.equal(browserUrl(url), null, url);
    assert.equal(localRequestUrl(url), true, url);
    assert.equal((await tools.navigate(url, live())).ok, false, url);
  }
  assert.deepEqual(calls, []);
  for (const url of [
    "https://example.com/",
    "http://172.32.0.1/",
    "https://8.8.8.8/",
    "http://[2001:db8::1]/",
  ]) {
    assert.notEqual(browserUrl(url), null, url);
    assert.equal(localRequestUrl(url), false, url);
  }
});
