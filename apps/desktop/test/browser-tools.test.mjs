import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserTools, browserUrl, localRequestUrl } from "../dist/main/actions/browser-tools.js";
import { DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { openGate } from "./fixtures/gate.mjs";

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
    gate: openGate(),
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
    gate: openGate(),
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
    gate: openGate(),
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

// --- The dispatch gate (#36) and the action log (#99) ---

function gatedBrowser(options = {}) {
  const logged = [];
  const calls = [];
  const world = { active: "t-1" };
  const gate = new DispatchGate({
    isActive: (taskId) => taskId === world.active,
    log: { record: (e) => logged.push(e) },
  });
  const stop = new AbortController();
  const asked = [];
  const tools = new BrowserTools({
    gate,
    allowed: () => true,
    launch: async () => {
      options.onLaunch?.({ gate, stop, world });
      return {
        navigate: async () => (calls.push("navigate"), "Page loaded"),
        read: async () => "e1: Button",
        describe: async (action) =>
          `https://example.com/mail?q=private-query: ${action.kind} on ${JSON.stringify(options.label ?? "Next")}\nTarget: {"tag":"${options.tag ?? "BUTTON"}"}`,
        action: async () => (calls.push("action"), "Done"),
        close: async () => {},
      };
    },
    confirm: async (action) => {
      asked.push(action);
      return options.answer ? options.answer({ gate, stop, world }) : true;
    },
  });
  const act = async (action) => {
    await tools.navigate("https://example.com/mail?q=private-query", stop.signal, "t-1");
    const read = await tools.read(stop.signal);
    return tools.action(action, stop.signal, read.snapshot_id, "t-1");
  };
  return { tools, act, calls, logged, asked, stop, gate };
}
const press = { kind: "click", ref: "e1" };

test("an approved browser action runs once; the log has the site, not the address or typed text", async () => {
  const h = gatedBrowser({ label: "Send" });
  assert.equal((await h.act(press)).ok, true);
  assert.deepEqual(h.calls, ["navigate", "action"]);
  assert.deepEqual(h.logged, [
    { taskId: "t-1", kind: "browser_navigate", app: "https://example.com", outcome: "verified" },
    {
      taskId: "t-1",
      kind: "browser_action",
      operation: "click",
      app: "https://example.com",
      element: "Send",
      outcome: "not_verified",
    },
  ]);
  const typed = gatedBrowser({ tag: "INPUT", label: "Private placeholder" });
  await typed.act({ kind: "type", ref: "e1", text: "private words" });
  assert.equal(typed.logged[1].textLength, 13);
  assert.equal(/private/iu.test(JSON.stringify(typed.logged)), false);
});

test("a bulk delete button in a page is refused before the user is asked", async () => {
  const h = gatedBrowser({ label: "Delete all messages" });
  const result = await h.act(press);
  assert.deepEqual([result.ok, result.outcome], [false, "blocked"]);
  assert.match(result.detail, /many things at once/);
  assert.equal(h.asked.length, 0);
  assert.deepEqual(h.calls, ["navigate"]);
});

test("declining a browser action is told to the model as declined", async () => {
  const h = gatedBrowser({ answer: () => false });
  assert.equal((await h.act(press)).outcome, "declined");
  assert.deepEqual(h.calls, ["navigate"]);
  assert.equal(h.logged[1].outcome, "declined");
});

for (const [what, interrupt, outcome] of [
  ["Stop", ({ stop }) => stop.abort(), "cancelled"],
  ["a takeover", ({ gate }) => gate.pause(), "paused"],
  ["a newer task", ({ world }) => (world.active = "t-2"), "cancelled"],
])
  test(`${what} during the browser's launch or its dialog: zero dispatches`, async () => {
    const launching = gatedBrowser({ onLaunch: interrupt });
    const opened = await launching.tools.navigate(
      "https://example.com/",
      launching.stop.signal,
      "t-1",
    );
    assert.deepEqual([opened.ok, opened.outcome], [false, outcome]);
    assert.deepEqual(launching.calls, []);
    const asking = gatedBrowser({ answer: (h) => (interrupt(h), true) });
    const result = await asking.act(press);
    assert.deepEqual([result.ok, result.outcome], [false, outcome]);
    assert.deepEqual(asking.calls, ["navigate"]);
    assert.equal(asking.logged.at(-1).outcome, outcome);
  });
