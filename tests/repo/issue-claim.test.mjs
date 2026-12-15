import assert from "node:assert/strict";
import { test } from "node:test";
import { planCommand } from "../../.github/scripts/issue-claim.mjs";

const base = {
  commenter: "newcomer",
  commenterType: "User",
  isPullRequest: false,
  state: "open",
  assignees: [],
  isMaintainer: false,
};

test("/claim assigns an open, unassigned issue to the commenter", () => {
  const plan = planCommand({ ...base, body: "/claim" });
  assert.deepEqual(plan.assign, ["newcomer"]);
  assert.deepEqual(plan.unassign, []);
  assert.match(plan.comment, /@newcomer/);
});

test("/claim on an issue someone holds assigns nobody", () => {
  const plan = planCommand({ ...base, body: "/claim", assignees: ["someone"] });
  assert.deepEqual(plan.assign, []);
  assert.match(plan.comment, /@someone/);
});

test("/claim by the current assignee says so and changes nothing", () => {
  const plan = planCommand({ ...base, body: "/claim", assignees: ["newcomer"] });
  assert.deepEqual(plan.assign, []);
  assert.match(plan.comment, /already/);
});

test("/release lets only the assignee hand the issue back", () => {
  const mine = planCommand({ ...base, body: "/release", assignees: ["newcomer"] });
  assert.deepEqual(mine.unassign, ["newcomer"]);
  const theirs = planCommand({ ...base, body: "/release", assignees: ["someone"] });
  assert.deepEqual(theirs.unassign, []);
  assert.match(theirs.comment, /Only/);
});

test("/assign works only for maintainers", () => {
  const denied = planCommand({ ...base, body: "/assign @friend" });
  assert.deepEqual(denied.assign, []);
  assert.match(denied.comment, /maintainer/);
  const allowed = planCommand({ ...base, body: "/assign @friend", isMaintainer: true });
  assert.deepEqual(allowed.assign, ["friend"]);
  const missing = planCommand({ ...base, body: "/assign", isMaintainer: true });
  assert.deepEqual(missing.assign, []);
  assert.match(missing.comment, /Usage/);
});

test("/assign rejects a name that is not a GitHub login", () => {
  const plan = planCommand({ ...base, body: "/assign @bad/name", isMaintainer: true });
  assert.deepEqual(plan.assign, []);
});

test("pull requests, closed issues, bots and ordinary comments are ignored", () => {
  assert.equal(planCommand({ ...base, body: "/claim", isPullRequest: true }), null);
  assert.equal(planCommand({ ...base, body: "/claim", state: "closed" }), null);
  assert.equal(planCommand({ ...base, body: "/claim", commenterType: "Bot" }), null);
  assert.equal(planCommand({ ...base, body: "I'd like to work on this" }), null);
  assert.equal(planCommand({ ...base, body: "/claimed it" }), null);
  assert.equal(planCommand({ ...base, body: "" }), null);
});

test("the command is read from the first word only, in any case", () => {
  const plan = planCommand({ ...base, body: "  /Claim\nI'll start tonight." });
  assert.deepEqual(plan.assign, ["newcomer"]);
});

test("/release by one of several assignees keeps the others and says so", () => {
  const plan = planCommand({ ...base, body: "/release", assignees: ["newcomer", "helper"] });
  assert.deepEqual(plan.unassign, ["newcomer"]);
  assert.match(plan.comment, /@helper/);
  assert.doesNotMatch(plan.comment, /open for someone else/);
});

test("/assign takes exactly one login", () => {
  const plan = planCommand({ ...base, body: "/assign @one @two", isMaintainer: true });
  assert.deepEqual(plan.assign, []);
  assert.match(plan.comment, /one person/);
});
