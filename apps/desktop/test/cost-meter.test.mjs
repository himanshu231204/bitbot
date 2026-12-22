// Running cost estimate and per-session spend limit (#45), with no provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { CostMeter, parseSpendLimit, formatUsd } = require(
  join(app, "dist/main/session/cost-meter.js"),
);
const { PRICING } = require(join(app, "dist/shared/pricing.js"));

// $3 per million input tokens and $12 per million output tokens: easy to check by hand.
const RATES = {
  checkedOn: "2026-01-01",
  note: "test rates",
  inputUsdPerMillion: 3,
  outputUsdPerMillion: 12,
};

function meter(limitUsd = null) {
  const changes = [];
  const limits = [];
  const m = new CostMeter({
    pricing: RATES,
    limitUsd,
    onChange: (s) => changes.push(s),
    onLimit: (s) => limits.push(s),
  });
  return { m, changes, limits };
}

test("the shipped rates carry the date they were checked", () => {
  assert.match(PRICING.checkedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(PRICING.inputUsdPerMillion > 0 && PRICING.outputUsdPerMillion > 0);
  assert.ok(PRICING.note.length > 0);
});

test("usage updates add up and are priced from the token totals", () => {
  const { m, changes } = meter();
  assert.equal(m.status.tracking, "waiting");
  assert.equal(m.status.estimatedUsd, 0);
  m.addUsage(1_000_000, 0);
  m.addUsage(0, 500_000);
  assert.equal(m.status.inputTokens, 1_000_000);
  assert.equal(m.status.outputTokens, 500_000);
  assert.equal(m.status.tracking, "tracking");
  assert.equal(m.status.estimatedUsd, 9);
  assert.equal(m.status.ratesCheckedOn, "2026-01-01");
  assert.equal(changes.length, 2);
});

test("bad usage numbers are ignored, not added", () => {
  const { m } = meter();
  m.addUsage(-5, 10);
  m.addUsage(1.5, 2);
  m.addUsage(Number.NaN, 2);
  assert.equal(m.status.inputTokens, 0);
  assert.equal(m.status.outputTokens, 0);
});

test("rounding never resets spend: many tiny updates equal one big one", () => {
  const { m } = meter();
  for (let i = 0; i < 100_000; i++) m.addUsage(1, 1);
  assert.equal(m.status.inputTokens, 100_000);
  assert.equal(m.status.outputTokens, 100_000);
  assert.ok(Math.abs(m.status.estimatedUsd - 1.5) < 1e-9);
  // A cent display would show $0.00 for one token; the stored spend is still exact.
  const { m: one } = meter();
  one.addUsage(1, 0);
  assert.ok(one.status.estimatedUsd > 0);
  assert.equal(formatUsd(one.status.estimatedUsd), "<$0.01");
});

test("the limit fires once when spend reaches it, even after rounding says $0.00", () => {
  const { m, limits } = meter(0.01);
  m.addUsage(3_000, 0); // $0.009
  assert.equal(limits.length, 0);
  assert.equal(m.status.limitReached, false);
  m.addUsage(334, 0); // just over $0.01
  assert.equal(limits.length, 1);
  assert.equal(m.status.limitReached, true);
  m.addUsage(1_000_000, 0);
  assert.equal(limits.length, 1, "crossing is reported once");
});

test("spend exactly at the limit counts as reached", () => {
  const { m, limits } = meter(3);
  m.addUsage(1_000_000, 0);
  assert.equal(limits.length, 1);
});

test("no limit means no enforcement", () => {
  const { m, limits } = meter(null);
  m.addUsage(100_000_000, 100_000_000);
  assert.equal(limits.length, 0);
  assert.equal(m.status.limitUsd, null);
});

test("a task that finishes with no usage marks the session estimate unavailable until reset", () => {
  const { m } = meter();
  m.taskCompleted();
  assert.equal(m.status.tracking, "unavailable");
  assert.equal(m.status.estimatedUsd, null);
  m.addUsage(10, 10);
  assert.equal(m.status.inputTokens, 10, "later usage still counts");
  assert.equal(m.status.tracking, "unavailable", "later usage cannot establish complete coverage");
  assert.equal(m.status.estimatedUsd, null);
  m.reset();
  m.addUsage(10, 10);
  assert.equal(m.status.tracking, "tracking");
  assert.ok(m.status.estimatedUsd > 0);
});

test("a task that finishes after usage keeps tracking", () => {
  const { m } = meter();
  m.addUsage(10, 10);
  m.taskCompleted();
  assert.equal(m.status.tracking, "tracking");
});

test("a later task that completes without new usage invalidates a previously tracked session estimate", () => {
  const { m, changes } = meter();
  m.addUsage(10, 10);
  m.taskCompleted();
  m.addUsage(5, 5);
  m.taskCompleted();
  assert.equal(m.status.tracking, "tracking");
  m.taskCompleted();
  assert.equal(m.status.tracking, "unavailable");
  assert.equal(m.status.estimatedUsd, null);
  assert.equal(m.status.inputTokens, 15);
  assert.equal(changes.at(-1).tracking, "unavailable");
});

test("the estimate limit still fires on known tokens when usage was missing", () => {
  const { m, limits } = meter(3);
  m.taskCompleted();
  m.addUsage(1_000_000, 0);
  assert.equal(m.status.tracking, "unavailable");
  assert.equal(m.status.limitReached, true);
  assert.equal(limits.length, 1);
});

test("reset starts a new session at zero and re-arms the limit", () => {
  const { m, limits } = meter(1);
  m.addUsage(1_000_000, 0);
  assert.equal(limits.length, 1);
  m.reset();
  assert.equal(m.status.estimatedUsd, 0);
  assert.equal(m.status.limitReached, false);
  assert.equal(m.status.tracking, "waiting");
  m.addUsage(1_000_000, 0);
  assert.equal(limits.length, 2);
});

test("usage after the limit is reached still counts", () => {
  const { m } = meter(1);
  m.addUsage(1_000_000, 0);
  m.addUsage(1_000_000, 0);
  assert.equal(m.status.estimatedUsd, 6);
});

test("only an unset spend limit means no limit in live mode", () => {
  assert.equal(parseSpendLimit(undefined), null);
  assert.equal(parseSpendLimit("2.5"), 2.5);
  assert.equal(parseSpendLimit(" 10 "), 10);
  for (const bad of ["", " ", "0", "-1", "abc", "NaN", "Infinity", "1e999", "0x10", "0b10"]) {
    assert.throws(() => parseSpendLimit(bad), /BITBOT_SESSION_LIMIT_USD/, String(bad));
  }
});

test("fake sessions do not apply a provider spend limit", () => {
  assert.equal(parseSpendLimit("2.5", false), null);
  assert.equal(parseSpendLimit("invalid", false), null);
});

test("formatUsd shows cents, and says so when the spend is below a cent", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(0.01), "$0.01");
  assert.equal(formatUsd(1.234), "$1.23");
});

test("a new session can bring a new limit", () => {
  let fired = 0;
  const m = new CostMeter({ pricing: PRICING, limitUsd: null, onLimit: () => fired++ });
  m.reset(0.000001);
  assert.equal(m.status.limitUsd, 0.000001);
  m.addUsage(1000, 1000);
  assert.equal(fired, 1);
  m.reset(null);
  assert.equal(m.status.limitUsd, null);
});
