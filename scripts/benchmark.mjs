#!/usr/bin/env node
// Run the same synthetic tasks on each route through the real worker protocol
// (#52) and print a table: success, messages after Stop, p50/p95, cost.
//
//   node scripts/benchmark.mjs [--runs 20] [--routes fake,ollama,gemini_live]
//        [--network wifi] [--ollama-model gemma3:4b] [--ollama-host URL] [--live]
//
// Routes that cannot run are reported as "not run". Gemini Live is billed, so
// it needs --live and GEMINI_API_KEY. Times are measured by this script, from
// writing a request to reading the worker's reply; no desktop, mic or screen.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { percentile } from "./timing-summary.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WORKER_DIR = join(ROOT, "workers", "agent");
const SCRIPT = join(ROOT, "tests", "fixtures", "live", "diagram-flow.json");
export const ROUTES = ["fake", "ollama", "gemini_live"];
const DEFAULT_OLLAMA_MODEL = "gemma3:4b";
const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";

/** Synthetic requests. The fake session's script matches the quoted words. */
const TASKS = [
  "Draw a diagram of this: mic se model tak ka flow draw karo.",
  "Draw a diagram of this: login se dashboard tak.",
  "Draw a diagram of how a pull request gets merged.",
  "Draw a diagram of a six step release pipeline.",
];
const STOP_TASK = "Give a slow explanation of how mic audio reaches a model, then draw it.";

export function diagramOk(diagram) {
  const ids = new Set((diagram?.nodes ?? []).map((n) => n.id));
  const edges = diagram?.edges ?? [];
  return ids.size >= 3 && edges.length > 0 && edges.every((e) => ids.has(e.from) && ids.has(e.to));
}

const round = (ms) => Math.round(ms * 100) / 100;

function stats(values) {
  const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  return { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95) };
}

export function summarizeRoute(results) {
  const tasks = results.filter((r) => r.kind === "task");
  const stops = results.filter((r) => r.kind === "stop" && !r.skipped);
  const sum = (list, key) => list.reduce((total, r) => total + (r[key] ?? 0), 0);
  const failures = {};
  for (const r of results) {
    if (r.problem) failures[r.problem] = (failures[r.problem] ?? 0) + 1;
  }
  return {
    tasks: { n: tasks.length, ok: tasks.filter((r) => r.ok).length },
    stops: {
      n: stops.length,
      ok: stops.filter((r) => r.ok).length,
      skipped: results.filter((r) => r.kind === "stop" && r.skipped).length,
      staleAfterStop: sum(stops, "staleAfterStop"),
      inFlight: sum(stops, "inFlight"),
    },
    firstOutputMs: stats(tasks.map((r) => r.firstOutputMs)),
    proposalMs: stats(tasks.map((r) => r.proposalMs)),
    completeMs: stats(tasks.map((r) => r.completeMs)),
    stopAckMs: stats(stops.map((r) => r.stopAckMs)),
    failures,
  };
}

const isKey = (name) => ["GEMINI_API_KEY", "GOOGLE_API_KEY"].includes(name.toUpperCase());

/** Only a Gemini worker receives an API key. */
export function routeEnv(route, env) {
  const out = { ...env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" };
  if (route !== "gemini_live") {
    for (const name of Object.keys(out)) if (isKey(name)) delete out[name];
  }
  return out;
}

/** Why a route cannot run here, or null when it can. */
export async function routeSkipReason(route, options) {
  if (route === "fake") return null;
  if (route === "gemini_live") {
    if (!options.live) return "billed; pass --live to run it";
    const hasKey = Object.entries(options.env).some(([name, value]) => isKey(name) && value);
    return hasKey ? null : "no API key in GEMINI_API_KEY or GOOGLE_API_KEY";
  }
  const host = new URL(options.ollamaHost);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host.hostname)) {
    return "the Ollama host must be a loopback address";
  }
  let models;
  try {
    const reply = await fetch(new URL("/api/tags", host), { signal: AbortSignal.timeout(3000) });
    models = ((await reply.json()).models ?? []).map((m) => m.name);
  } catch {
    return `Ollama is not reachable at ${host.origin}`;
  }
  const wanted = options.ollamaModel;
  return models.includes(wanted) || models.includes(`${wanted}:latest`)
    ? null
    : `model ${wanted} is not downloaded (ollama pull ${wanted})`;
}

function workerArgs(route, options) {
  const args = ["-m", "bitbot_worker", "--session", route];
  if (route === "fake") args.push("--script", SCRIPT);
  if (route === "ollama") {
    args.push("--model", options.ollamaModel, "--ollama-host", options.ollamaHost);
  }
  return args;
}

/** One worker process, spoken to as Electron main would. */
async function startWorker(route, options) {
  const env = routeEnv(route, options.env);
  const python = env.BITBOT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const child = spawn(python, workerArgs(route, options), {
    cwd: WORKER_DIR,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let listener = () => {};
  const send = (type, taskId, payload) => {
    if (child.stdin.writable) {
      child.stdin.write(
        `${JSON.stringify({ protocol_version: 0, type, task_id: taskId, payload })}\n`,
      );
    }
  };
  child.stdin.on("error", () => {});
  const ready = new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("the worker did not get ready")), 30_000);
    const settle = (end, value) => {
      clearTimeout(timer);
      end(value);
    };
    child.once("error", () => settle(fail, new Error("the worker could not start")));
    child.once("close", () => {
      settle(fail, new Error("the worker stopped during startup"));
      listener({ type: "closed" });
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.type === "ready") settle(done);
      else if (message.type === "error" && message.task_id === null) {
        settle(fail, new Error(message.payload.message));
      }
      listener(message);
    });
  });
  const stop = () =>
    new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const timer = setTimeout(() => child.kill(), 3000);
      child.once("close", () => {
        clearTimeout(timer);
        done();
      });
      send("shutdown", null, {});
      child.stdin.end();
    });
  try {
    await ready;
  } catch (err) {
    await stop();
    throw err;
  }
  return { send, stop, listen: (next) => (listener = next) };
}

/** Desktop-only tools are refused; a diagram is accepted when it is valid. */
function answer(worker, message) {
  const callId = message.payload.call_id;
  if (!callId) return;
  const ok = message.type === "diagram_proposal" && diagramOk(message.payload.diagram);
  worker.send("tool_result", message.task_id, {
    call_id: callId,
    ok,
    ...(ok ? {} : { detail: "not available in the benchmark" }),
  });
}

const isModelOutput = (m) =>
  ["diagram_proposal", "speech"].includes(m.type) ||
  (m.type === "transcript" && m.payload.role === "model");

function runTask(worker, taskId, text, usage, timeoutMs) {
  return new Promise((done) => {
    const result = { kind: "task", ok: false };
    let diagram = false;
    const started = performance.now();
    const elapsed = () => round(performance.now() - started);
    const finish = (problem) => {
      clearTimeout(timer);
      worker.listen(() => {});
      result.ok = !problem;
      if (problem) result.problem = problem;
      done(result);
    };
    const timer = setTimeout(() => {
      worker.send("cancel", taskId, { reason: "stop" });
      finish("timed out");
    }, timeoutMs);
    worker.listen((m) => {
      if (m.type === "closed") return finish("the worker stopped");
      if (m.type === "usage") return usage.add(m.payload);
      if (m.type === "error" && m.payload.code === "session_failed") return finish("session failed");
      if (m.task_id !== taskId) return;
      if (isModelOutput(m)) result.firstOutputMs ??= elapsed();
      if (m.type === "diagram_proposal") {
        result.proposalMs ??= elapsed();
        diagram ||= diagramOk(m.payload.diagram);
      }
      answer(worker, m);
      if (m.type === "complete") {
        result.completeMs = elapsed();
        finish(diagram ? undefined : "no valid diagram");
      }
    });
    worker.send("request", taskId, { input: { kind: "text", text } });
  });
}

/** Stop at the first output (or after a while), then listen for anything that still arrives. */
function runStop(worker, taskId, usage, timeoutMs) {
  return new Promise((done) => {
    const result = { kind: "stop", ok: false, staleAfterStop: 0, inFlight: 0 };
    let cancelled = null;
    let acked = false;
    let settle;
    const finish = (extra) => {
      clearTimeout(timer);
      clearTimeout(early);
      clearTimeout(settle);
      worker.listen(() => {});
      done({ ...result, ...extra });
    };
    const cancel = () => {
      if (cancelled !== null) return;
      cancelled = performance.now();
      worker.send("cancel", taskId, { reason: "stop" });
    };
    const timer = setTimeout(() => finish({ problem: "no cancel_ack" }), timeoutMs);
    const early = setTimeout(cancel, 2000);
    worker.listen((m) => {
      if (m.type === "closed") return finish({ problem: "the worker stopped" });
      if (m.type === "usage") return usage.add(m.payload);
      if (m.task_id !== taskId || m.type === "timing") return;
      if (cancelled === null) {
        if (m.type === "complete") return finish({ skipped: "finished before Stop" });
        answer(worker, m);
        if (isModelOutput(m)) cancel();
      } else if (m.type === "cancel_ack") {
        acked = true;
        result.stopAckMs = round(performance.now() - cancelled);
        // Long enough for the fake session's deliberately late tool call.
        settle = setTimeout(() => {
          const ok = result.staleAfterStop === 0;
          finish({ ok, ...(ok ? {} : { problem: "messages after Stop" }) });
        }, 500);
      } else if (acked) result.staleAfterStop++;
      else result.inFlight++;
    });
    worker.send("request", taskId, { input: { kind: "text", text: STOP_TASK } });
  });
}

/** Dollars per task from reported tokens; null when the rates or the usage are unknown. */
function costPerTask(route, usage, tasks) {
  if (route !== "gemini_live") return 0;
  const built = join(ROOT, "apps", "desktop", "dist", "shared", "pricing.js");
  if (!existsSync(built) || usage.reports === 0 || tasks === 0) return null;
  const { PRICING } = createRequire(import.meta.url)(built);
  const usd =
    (usage.input * PRICING.inputUsdPerMillion + usage.output * PRICING.outputUsdPerMillion) / 1e6;
  return usd / tasks;
}

export async function runRoute(route, options) {
  const settings = {
    runs: 20,
    timeoutMs: route === "fake" ? 10_000 : 180_000,
    env: process.env,
    ollamaModel: DEFAULT_OLLAMA_MODEL,
    ollamaHost: DEFAULT_OLLAMA_HOST,
    ...options,
  };
  const skipped = await routeSkipReason(route, settings);
  if (skipped) return { route, skipped };
  const usage = {
    input: 0,
    output: 0,
    reports: 0,
    add({ input_tokens: input, output_tokens: output }) {
      this.input += input;
      this.output += output;
      this.reports++;
    },
  };
  const results = [];
  let next = 1;
  for (let run = 0; run < settings.runs; run++) {
    // A fresh worker per round, so model history does not grow across rounds.
    let worker;
    try {
      worker = await startWorker(route, settings);
    } catch (err) {
      if (run === 0) return { route, skipped: err.message };
      results.push({ kind: "task", ok: false, problem: "the worker could not restart" });
      continue;
    }
    try {
      for (const text of TASKS) {
        results.push(await runTask(worker, `t-${next++}`, text, usage, settings.timeoutMs));
      }
      results.push(await runStop(worker, `t-${next++}`, usage, settings.timeoutMs));
    } finally {
      await worker.stop();
    }
  }
  const summary = summarizeRoute(results);
  summary.costPerTaskUsd = costPerTask(route, usage, summary.tasks.n + summary.stops.n);
  const model = route === "ollama" ? settings.ollamaModel : null;
  return { route, ...(model ? { model } : {}), summary };
}

const ms = (s) => (s.n === 0 ? "n/a" : `${s.p50} / ${s.p95} (n=${s.n})`);

export function formatReport({ machine, network, date, routes }) {
  const lines = [
    `Date: ${date}`,
    `Machine: ${machine}`,
    `Network: ${network}`,
    "",
    "| Route | Tasks passed | Stops clean | Messages after Stop | First output p50 / p95 ms | Proposal p50 / p95 ms | Complete p50 / p95 ms | Stop ack p50 / p95 ms | Cost per task (estimate) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const notes = [];
  for (const { route, model, skipped, summary: s } of routes) {
    if (skipped) {
      lines.push(`| ${route} | not run: ${skipped} | | | | | | | |`);
      continue;
    }
    const cost =
      s.costPerTaskUsd === null
        ? "unknown"
        : route === "gemini_live"
          ? `$${s.costPerTaskUsd.toFixed(5)}`
          : "$0 (no API charge)";
    lines.push(
      `| ${route}${model ? ` (${model})` : ""} | ${s.tasks.ok}/${s.tasks.n} | ${s.stops.ok}/${s.stops.n} | ${s.stops.staleAfterStop} | ${ms(s.firstOutputMs)} | ${ms(s.proposalMs)} | ${ms(s.completeMs)} | ${ms(s.stopAckMs)} | ${cost} |`,
    );
    const failures = Object.entries(s.failures).map(([why, n]) => `${why} x${n}`);
    if (failures.length) notes.push(`${route} failures: ${failures.join(", ")}`);
    if (s.stops.skipped)
      notes.push(`${route}: ${s.stops.skipped} Stop runs finished before Stop could be sent`);
    if (s.stops.inFlight)
      notes.push(`${route}: ${s.stops.inFlight} messages were already in flight before cancel_ack`);
  }
  return [...lines, ...(notes.length ? ["", ...notes] : [])].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: "string", default: "20" },
      routes: { type: "string", default: ROUTES.join(",") },
      network: { type: "string", default: "not stated" },
      "ollama-model": { type: "string", default: DEFAULT_OLLAMA_MODEL },
      "ollama-host": { type: "string", default: DEFAULT_OLLAMA_HOST },
      live: { type: "boolean", default: false },
    },
  });
  const runs = Number(values.runs);
  const wanted = values.routes.split(",");
  if (!Number.isInteger(runs) || runs < 1 || !wanted.every((r) => ROUTES.includes(r))) {
    console.error(`Usage: --runs is a whole number; --routes is from ${ROUTES.join(",")}`);
    process.exit(2);
  }
  const routes = [];
  for (const route of ROUTES) {
    if (!wanted.includes(route)) {
      routes.push({ route, skipped: "not selected" });
      continue;
    }
    routes.push(
      await runRoute(route, {
        runs,
        live: values.live,
        ollamaModel: values["ollama-model"],
        ollamaHost: values["ollama-host"],
      }),
    );
  }
  const python = process.env.BITBOT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const version = spawnSync(python, ["--version"], { encoding: "utf8" }).stdout?.trim();
  const machine = `${process.platform} ${release()} ${process.arch}, ${cpus().length} x ${cpus()[0]?.model ?? "unknown CPU"}, ${Math.round(totalmem() / 2 ** 30)} GiB RAM, Node ${process.versions.node}, ${version}`;
  const date = new Date().toISOString().slice(0, 10);
  console.log(formatReport({ machine, network: values.network, date, routes }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
