// The review the user answers in the bar before a consequential action (#39).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_REVIEW_CHARS,
  MIN_APPROVE_MS,
  REVIEW_LIMIT_MS,
  ReviewDesk,
  countdownFor,
} from "../dist/main/actions/review.js";

const send = (overrides = {}) => ({
  taskId: "t-1",
  callId: "c-1",
  kind: "connector_tool",
  destination: "Gmail · me@example.test",
  summary: "Send an email",
  content: [
    { label: "To", value: "asha@example.test" },
    { label: "Body", value: "Synthetic body" },
  ],
  risk: "send",
  ...overrides,
});

/** A desk with a fake clock; `shown` is what the bar would display. */
function desk(options = {}) {
  const clock = { now: 1000 };
  const timers = new Set();
  const shown = [];
  const notified = [];
  const reviews = new ReviewDesk({
    show: (view) => shown.push(view),
    notify: (taskId, review) => {
      notified.push([taskId, review]);
      return options.mayAct ?? true;
    },
    now: () => clock.now,
    setTimer: (fn, ms) => {
      const timer = { fn, at: clock.now + ms };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => timers.delete(timer),
  });
  const pass = (ms) => {
    clock.now += ms;
    for (const t of [...timers])
      if (t.at <= clock.now) {
        timers.delete(t);
        t.fn();
      }
  };
  const stop = new AbortController();
  return { reviews, clock, pass, shown, notified, stop, view: () => shown.at(-1) };
}
const approve = (h, view = h.view()) => h.reviews.answer(view.id, view.digest, true);

test("the bar gets the exact destination and content, the worker only a short notice", async () => {
  const h = desk();
  const body = "line\n".repeat(4000);
  const request = send({ content: [{ label: "Body", value: body }], target: "window 22" });
  const result = h.reviews.request(request, h.stop.signal);
  const view = h.view();
  assert.equal(view.destination, "Gmail · me@example.test");
  assert.deepEqual(view.content, [{ label: "Body", value: body }]);
  assert.equal(view.risk, "send");
  assert.equal(JSON.stringify(view).includes("window 22"), false, "native identity stays in main");
  assert.deepEqual(h.notified, [
    [
      "t-1",
      {
        callId: "c-1",
        kind: "connector_tool",
        summary: "Send an email",
        countdownMs: REVIEW_LIMIT_MS,
      },
    ],
  ]);
  h.pass(MIN_APPROVE_MS);
  assert.equal(approve(h), true);
  assert.equal(await result, "approved");
  assert.equal(h.view(), null, "the bar is cleared");
});

test("Cancel works at once and declines", async () => {
  const h = desk();
  const result = h.reviews.request(send(), h.stop.signal);
  assert.equal(h.reviews.answer(h.view().id, h.view().digest, false), true);
  assert.equal(await result, "declined");
});

test("the countdown running out never approves, whatever the risk", async () => {
  for (const risk of ["none", "unknown", "send", "delete"]) {
    const h = desk();
    const result = h.reviews.request(send({ risk }), h.stop.signal);
    const view = h.view();
    assert.equal(view.closesInMs, 3000);
    h.pass(2999);
    assert.equal(h.view(), view);
    h.pass(1);
    assert.equal(await result, "expired");
    assert.equal(h.reviews.answer(view.id, view.digest, true), false, "too late");
  }
});

test("an Approve after the deadline is refused even if the timer is late", async () => {
  const h = desk();
  const result = h.reviews.request(send(), h.stop.signal);
  h.clock.now += 3000;
  assert.equal(approve(h), false);
  assert.equal(await result, "expired");
});

test("a longer text gets a longer countdown, and reading holds it up to a hard limit", async () => {
  assert.equal(countdownFor("x".repeat(40)), 3000);
  assert.ok(countdownFor("x".repeat(1000)) > 3000);
  assert.ok(countdownFor("x".repeat(100_000)) <= 30_000);
  const h = desk();
  const result = h.reviews.request(send(), h.stop.signal);
  h.pass(1000);
  assert.equal(h.reviews.hold("nope"), false);
  assert.equal(h.reviews.hold(h.view().id), true);
  assert.equal(h.view().held, true);
  assert.equal(h.view().closesInMs, REVIEW_LIMIT_MS - 1000);
  assert.equal(h.reviews.hold(h.view().id), false, "a second hold cannot extend it again");
  h.pass(REVIEW_LIMIT_MS - 1001);
  assert.ok(h.view());
  h.pass(1);
  assert.equal(await result, "expired");
});

test("Approve in the first half second is a mis-click: ignored, and the review stays", async () => {
  const h = desk();
  const result = h.reviews.request(send(), h.stop.signal);
  h.pass(MIN_APPROVE_MS - 1);
  assert.equal(approve(h), false);
  assert.ok(h.view(), "still open");
  h.pass(1);
  assert.equal(approve(h), true);
  assert.equal(await result, "approved");
});

test("an answer needs the open review's own ID and digest, once", async () => {
  const h = desk();
  const first = h.reviews.request(send(), h.stop.signal);
  const old = h.view();
  h.pass(MIN_APPROVE_MS);
  for (const [id, digest, yes] of [
    ["other", old.digest, true],
    [old.id, "other", true],
    [undefined, undefined, true],
    [old.id, old.digest, "yes"],
    [old.id, old.digest, 1],
    [[old.id], old.digest, true],
  ])
    assert.equal(h.reviews.answer(id, digest, yes), false);
  assert.equal(approve(h, old), true);
  assert.equal(approve(h, old), false, "single use");
  assert.equal(await first, "approved");

  const second = h.reviews.request(
    send({ content: [{ label: "To", value: "else@example.test" }] }),
    h.stop.signal,
  );
  assert.notEqual(h.view().id, old.id);
  assert.notEqual(h.view().digest, old.digest);
  h.pass(MIN_APPROVE_MS);
  assert.equal(approve(h, old), false, "an old approval cannot be replayed");
  h.reviews.invalidate();
  assert.equal(await second, "invalidated");
});

test("the digest covers everything the approval stands for, the exact target included", () => {
  const digests = [
    {},
    { taskId: "t-2" },
    { callId: "c-2" },
    { kind: "click_element" },
    { destination: "Gmail · other@example.test" },
    { target: "window 22, control 7.1" },
    { target: "window 22, control 7.2" },
    { summary: "Reply" },
    { content: [{ label: "To", value: "asha@example.test" }] },
    { risk: "publish" },
    { warning: "May be a duplicate" },
  ].map((change) => {
    const h = desk();
    void h.reviews.request(send(change), h.stop.signal);
    const { digest } = h.view();
    h.reviews.invalidate();
    return digest;
  });
  assert.equal(new Set(digests).size, digests.length);
});

test("Stop, takeover and a payload changed after it was shown close the review", async () => {
  const stopped = desk();
  const one = stopped.reviews.request(send(), stopped.stop.signal);
  stopped.stop.abort();
  assert.equal(await one, "invalidated");
  assert.equal(stopped.view(), null);

  const taken = desk();
  const two = taken.reviews.request(send(), taken.stop.signal);
  taken.reviews.invalidate();
  assert.equal(await two, "invalidated");

  const changed = desk();
  const request = send();
  const three = changed.reviews.request(request, changed.stop.signal);
  request.content[0].value = "mallory@example.test";
  assert.equal(changed.view().content[0].value, "asha@example.test");
  changed.pass(MIN_APPROVE_MS);
  assert.equal(approve(changed), true);
  assert.equal(await three, "invalidated");

  // Stop lands in the same turn as the click on Approve.
  const race = desk();
  const four = race.reviews.request(send(), race.stop.signal);
  race.pass(MIN_APPROVE_MS);
  approve(race);
  race.stop.abort();
  assert.equal(await four, "invalidated");
});

test("nothing is shown for a stopped or old task, a second review, or content that cannot be shown whole", async () => {
  const dead = desk();
  dead.stop.abort();
  assert.equal(await dead.reviews.request(send(), dead.stop.signal), "invalidated");
  const old = desk({ mayAct: false });
  assert.equal(await old.reviews.request(send(), old.stop.signal), "invalidated");
  const long = desk();
  const huge = [{ label: "Body", value: "x".repeat(MAX_REVIEW_CHARS + 1) }];
  assert.equal(
    await long.reviews.request(send({ content: huge }), long.stop.signal),
    "invalidated",
  );
  const empty = desk();
  assert.equal(
    await empty.reviews.request(send({ content: [] }), empty.stop.signal),
    "invalidated",
  );
  for (const h of [dead, old, long, empty]) assert.deepEqual(h.shown, []);

  const busy = desk();
  const first = busy.reviews.request(send(), busy.stop.signal);
  assert.equal(
    await busy.reviews.request(send({ callId: "c-2" }), busy.stop.signal),
    "invalidated",
  );
  assert.equal(busy.shown.length, 1, "the first review is untouched");
  busy.pass(3000);
  assert.equal(await first, "expired");
});

test("hidden and direction-changing characters are spelled out, not silently shown or dropped", () => {
  const h = desk();
  const value = "pay\u202Eexe.txt\u200B \u0007 नमस्\u200Dते\nline two\ttab";
  void h.reviews.request(
    send({ destination: "A\u2066B", content: [{ label: "Body", value }] }),
    h.stop.signal,
  );
  assert.equal(h.view().destination, "A[U+2066]B");
  assert.equal(
    h.view().content[0].value,
    "pay[U+202E]exe.txt[U+200B] [U+0007] नमस्\u200Dते\nline two\ttab",
  );
  h.reviews.invalidate();
});

test("a long summary is cut for the worker only, and a review without a call tells no worker", () => {
  const h = desk();
  const summary = "x".repeat(400);
  void h.reviews.request(send({ summary }), h.stop.signal);
  assert.equal(h.view().summary, summary);
  assert.equal(h.notified[0][1].summary.length, 300);
  h.reviews.invalidate();
  const own = desk();
  void own.reviews.request(send({ callId: null }), own.stop.signal);
  assert.ok(own.view());
  assert.deepEqual(own.notified, []);
  own.reviews.invalidate();
});

test("a caller whose worker waits longer may allow more reading time; the notice stays in range", async () => {
  const h = desk();
  const result = h.reviews.request(send({ limitMs: 180_000 }), h.stop.signal);
  assert.equal(h.notified[0][1].countdownMs, 60_000);
  h.reviews.hold(h.view().id);
  assert.equal(h.view().closesInMs, 180_000);
  h.pass(180_000);
  assert.equal(await result, "expired");
});

test("a bar that cannot be told closes the review", async () => {
  const reviews = new ReviewDesk({
    show: () => {
      throw new Error("window is gone");
    },
    notify: () => true,
  });
  assert.equal(await reviews.request(send(), new AbortController().signal), "invalidated");
  assert.equal(reviews.open, false);
});
