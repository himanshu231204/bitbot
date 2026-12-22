// Connector changes pass the dispatch gate and the bar's review (#36, #39, #49, #50).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { ReviewDesk } from "../dist/main/actions/review.js";
import { CONNECTOR_REVIEW_MS, connectorReview } from "../dist/main/connectors/connector-review.js";

const REQUEST = {
  connector: "gmail",
  tool: "send_message",
  action: "send",
  title: "Send this mail",
  fields: [
    { label: "To", value: "asha@example.com" },
    { label: "Body", value: "नमस्ते" },
  ],
};

function setup({ answer = "approved", active = true, dryRun = false } = {}) {
  const asked = [];
  const logged = [];
  const state = { account: "me@example.com", active, during: () => {} };
  const gate = new DispatchGate({
    isActive: () => state.active,
    dryRun: () => dryRun,
    log: { record: (entry) => logged.push(entry) },
  });
  const review = connectorReview({
    gate,
    request: async (request) => (asked.push(request), state.during(), answer),
    account: () => ({ title: "Gmail", account: state.account }),
  });
  const ask = (request = REQUEST, origin = { taskId: "t-1", callId: "c-1" }) =>
    review(request, new AbortController().signal, origin);
  return { asked, logged, state, gate, ask };
}

test("an approved change showed its account, every field and its risk", async () => {
  const s = setup();
  assert.equal(await s.ask({ ...REQUEST, warning: "Sent before." }), true);
  const [shown] = s.asked;
  assert.equal(shown.destination, "Gmail (me@example.com)");
  assert.deepEqual(shown.content, REQUEST.fields);
  assert.equal(shown.risk, "send");
  assert.equal(shown.warning, "Sent before.");
  assert.deepEqual([shown.taskId, shown.callId], ["t-1", "c-1"]);
  assert.equal(shown.limitMs, CONNECTOR_REVIEW_MS);
});

test("every kind of change is reviewed, a draft too", async () => {
  for (const action of ["draft", "send", "schedule", "publish", "provider_confirmation"]) {
    const s = setup();
    assert.equal(await s.ask({ ...REQUEST, action }), true, action);
    assert.equal(s.asked.length, 1, action);
  }
});

test("only an approval counts, and the log says how it ended without the content", async () => {
  for (const answer of ["declined", "expired", "invalidated"]) {
    const s = setup({ answer });
    assert.notEqual(await s.ask(), true, answer);
    assert.equal(s.logged.length, 1);
    assert.doesNotMatch(JSON.stringify(s.logged), /asha|नमस्ते|me@example/);
  }
});

test("a stopped task, a pause or a missing task never reaches the user", async () => {
  const stopped = setup({ active: false });
  assert.notEqual(await stopped.ask(), true);
  const paused = setup();
  paused.gate.pause();
  assert.match(await paused.ask(), /user has control/);
  const none = setup();
  assert.equal(await none.ask(REQUEST, {}), false);
  assert.equal(stopped.asked.length + paused.asked.length + none.asked.length, 0);
});

test("what changed while the user was reading ends the approval", async () => {
  for (const change of [
    (s) => s.gate.pause(),
    (s) => (s.state.active = false),
    (s) => (s.state.account = "other@example.com"),
    (s) => (s.state.account = null),
  ]) {
    const s = setup();
    s.state.during = () => change(s);
    assert.notEqual(await s.ask(), true);
  }
});

test("with the real desk, the bar's answer decides", async () => {
  let view;
  const clock = { now: 0 };
  const desk = new ReviewDesk({
    show: (v) => (view = v),
    notify: () => true,
    now: () => clock.now,
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const review = connectorReview({
    gate: new DispatchGate({ isActive: () => true }),
    request: desk.request,
    account: () => ({ title: "Gmail", account: "me@example.com" }),
  });
  const answer = review(REQUEST, new AbortController().signal, { taskId: "t-1", callId: "c-1" });
  assert.equal(view.content[1].value, "नमस्ते");
  clock.now = 1000;
  assert.equal(desk.answer(view.id, view.digest, true), true);
  assert.equal(await answer, true);
});

test("a dry run asks nothing and says so, not that the user declined", async () => {
  const s = setup({ dryRun: true });
  assert.match(await s.ask(), /^Dry run is on/);
  assert.equal(s.asked.length, 0);
  assert.equal(s.logged[0].reason, "dry_run");
});
