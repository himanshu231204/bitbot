// Which session runs: the saved choice, BITBOT_SESSION, and what follows from it.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const {
  SessionSettings,
  DEFAULT_OLLAMA_MODEL,
  isOllamaModelName,
  sessionDestination,
  screenTarget,
  sessionFailureHint,
  geminiOnlyEmbedder,
} = require(join(app, "dist/main/session/session-settings.js"));
const { workerCommand, workerEnv } = require(join(app, "dist/main/session/worker-config.js"));
const { consentPrompt } = require(join(app, "dist/main/consent.js"));

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function file(content) {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-session-"));
  dirs.push(dir);
  const path = join(dir, "session.json");
  if (content !== undefined) writeFileSync(path, content);
  return path;
}

test("the demo is the default, and the choice persists", () => {
  const path = file();
  const settings = new SessionSettings({ file: path, env: {} });
  assert.deepEqual(settings.status(), {
    selected: "fake",
    ollamaModel: DEFAULT_OLLAMA_MODEL,
    locked: false,
  });
  assert.equal(settings.choose("ollama", "qwen3:4b").ok, true);
  assert.deepEqual(new SessionSettings({ file: path, env: {} }).status(), {
    selected: "ollama",
    ollamaModel: "qwen3:4b",
    locked: false,
  });
  // Choosing another session keeps the model name for next time.
  settings.choose("gemini_live");
  assert.equal(settings.status().ollamaModel, "qwen3:4b");
});

test("a damaged or unknown saved choice falls back to the demo", () => {
  for (const content of [
    "{",
    "null",
    "[]",
    '{"session":"evil"}',
    '{"session":"ollama","ollamaModel":"--ollama-host"}',
  ]) {
    const status = new SessionSettings({ file: file(content), env: {} }).status();
    assert.equal(status.selected, content.includes('"ollama"') ? "ollama" : "fake", content);
    assert.equal(status.ollamaModel, DEFAULT_OLLAMA_MODEL, content);
  }
});

test("BITBOT_SESSION wins over the saved choice and cannot be changed", () => {
  const path = file('{"session":"fake"}');
  for (const [value, expected] of [
    ["gemini_live", "gemini_live"],
    ["ollama", "ollama"],
    ["fake", "fake"],
    ["nonsense", "fake"],
  ]) {
    const settings = new SessionSettings({ file: path, env: { BITBOT_SESSION: value } });
    assert.equal(settings.status().selected, expected);
    assert.equal(settings.status().locked, true);
    for (const kind of ["fake", "gemini_live", "ollama"]) {
      const result = settings.choose(kind);
      assert.equal(result.ok, kind === expected);
      if (!result.ok) assert.match(result.reason, /BITBOT_SESSION/);
      assert.equal(settings.status().selected, expected);
    }
  }
  assert.equal(readFileSync(path, "utf8"), '{"session":"fake"}');
});

test("choose refuses anything that is not a session and a model name", () => {
  const settings = new SessionSettings({ file: file(), env: {} });
  for (const [kind, model] of [
    ["paid", undefined],
    [null, undefined],
    [{}, undefined],
    ["ollama", "--script"],
    ["ollama", "a b"],
    ["ollama", "gpt-oss:120b-cloud"],
    ["ollama", 7],
    ["ollama", "x".repeat(200)],
  ]) {
    assert.equal(settings.choose(kind, model).ok, false, `${String(kind)} ${String(model)}`);
  }
  assert.equal(settings.status().selected, "fake");
});

test("model names", () => {
  for (const ok of ["gemma3:4b", "llama3.2", "hf.co/org/model:Q4_K_M", "library/phi-4"]) {
    assert.ok(isOllamaModelName(ok), ok);
  }
  for (const bad of ["", "-x", "a/", "a::b", "a\nb", "qwen3:cloud", "kimi-cloud:latest"]) {
    assert.ok(!isOllamaModelName(bad), JSON.stringify(bad));
  }
});

test("a change while a session runs applies to the next one", () => {
  const settings = new SessionSettings({ file: file(), env: {} });
  assert.equal(settings.lastStarted, null);
  const run = settings.begin();
  assert.equal(run.kind, "fake");
  settings.choose("gemini_live");
  assert.equal(settings.live.kind, "fake", "the running session keeps what it started with");
  assert.equal(settings.status().selected, "gemini_live");
  settings.end();
  assert.equal(settings.live.kind, "gemini_live");
  assert.equal(settings.lastStarted.kind, "fake");
});

test("begin takes the choice the user consented to, not a later one", () => {
  const settings = new SessionSettings({ file: file(), env: {} });
  const asked = settings.selected;
  settings.choose("gemini_live");
  assert.equal(settings.begin(asked).kind, "fake");
});

test("where mic and screen go, per session", () => {
  assert.equal(sessionDestination("gemini_live"), "gemini");
  assert.equal(sessionDestination("ollama"), "ollama");
  assert.equal(sessionDestination("fake"), "local");
  const win = { platform: "win32", release: "10.0.22631", fakeScreen: false };
  assert.equal(screenTarget("gemini_live", win), "gemini");
  assert.equal(screenTarget("ollama", win), "ollama");
  assert.equal(screenTarget("fake", win), null);
  assert.equal(screenTarget("fake", { ...win, fakeScreen: true }), "local");
  for (const kind of ["gemini_live", "ollama", "fake"]) {
    assert.equal(screenTarget(kind, { ...win, platform: "linux" }), null);
    assert.equal(screenTarget(kind, { ...win, release: "10.0.17763" }), null);
  }
});

test("the worker command follows the chosen session", () => {
  const ollama = workerCommand("/repo", {}, "linux", undefined, {
    kind: "ollama",
    model: "qwen3:4b",
  });
  assert.deepEqual(ollama.args, [
    "-m",
    "bitbot_worker",
    "--session",
    "ollama",
    "--model",
    "qwen3:4b",
  ]);
  const installed = workerCommand("/repo", {}, "win32", "C:\\res", {
    kind: "gemini_live",
    model: "qwen3:4b",
  });
  assert.deepEqual(installed.args, ["--session", "gemini_live"]);
});

test("only a Gemini session's worker receives a key, whatever the environment says", () => {
  const parent = { GEMINI_API_KEY: "shell", GOOGLE_API_KEY: "shell", PATH: "/bin" };
  assert.equal(workerEnv(parent, "saved", "gemini_live").GEMINI_API_KEY, "saved");
  for (const kind of ["ollama", "fake"]) {
    const env = workerEnv(parent, "saved", kind);
    assert.equal(env.GEMINI_API_KEY, undefined, kind);
    assert.equal(env.GOOGLE_API_KEY, undefined, kind);
  }
});

test("the offline consent text says it stays local", () => {
  const withScreen = consentPrompt("ollama", false, { offline: true });
  assert.match(withScreen.detail, /this computer/);
  assert.match(withScreen.detail, /[Nn]othing is sent to the internet/);
  assert.doesNotMatch(withScreen.detail, /Google/);
  assert.deepEqual(withScreen.choices, [
    null,
    { screen: false, mic: false },
    { screen: true, mic: false },
  ]);
  const without = consentPrompt(null, false, { offline: true });
  assert.match(without.detail, /[Nn]othing is sent to the internet/);
  assert.deepEqual(without.choices, [null, { screen: false, mic: false }]);
});

test("a Gemini session with memory on says saved notes go to Google", () => {
  for (const screen of ["gemini", null]) {
    assert.match(consentPrompt(screen, true, { memory: true }).detail, /memory notes/);
    assert.doesNotMatch(consentPrompt(screen, true).detail, /memory notes/);
  }
});

test("notes are embedded by Google only for a Gemini session", async () => {
  let gemini = false;
  const sent = [];
  const embedder = geminiOnlyEmbedder(
    { model: "m", dims: 1, embed: async (text) => (sent.push(text), new Float32Array(1)) },
    () => gemini,
  );
  assert.equal(embedder.model, "m");
  await assert.rejects(embedder.embed("note", "query"), /off in this session/);
  assert.deepEqual(sent, []);
  gemini = true;
  await embedder.embed("note", "query");
  assert.deepEqual(sent, ["note"]);
});

test("each session says how to fix a failed start", () => {
  assert.match(sessionFailureHint({ kind: "gemini_live", model: "" }), /API key/);
  assert.match(sessionFailureHint({ kind: "ollama", model: "qwen3:4b" }), /ollama pull qwen3:4b/);
  assert.equal(sessionFailureHint({ kind: "fake", model: "" }), undefined);
});
