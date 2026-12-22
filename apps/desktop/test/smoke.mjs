// Launch the built app, read what the bar shows, run one task through the
// Python worker's fake session, and quit.
//   npm run smoke            (Windows, macOS, or Linux with a display)
//   xvfb-run -a npm run smoke   (headless Linux)
// Needs Python with the worker's test requirements. Set
// BITBOT_SMOKE_WORKER=0 to skip the worker round trip.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Ten seconds of a 1 kHz tone at 48 kHz, so capture has to resample it. */
function toneWav() {
  const rate = 48000;
  const data = Buffer.alloc(rate * 10 * 2);
  for (let i = 0; i < data.length / 2; i++)
    data.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * 1000 * i) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const require = createRequire(import.meta.url);
const packaged = process.argv[2];
const electron = packaged || require("electron");
const app = fileURLToPath(new URL("../", import.meta.url));
const args = packaged ? [] : [app];
if (process.platform === "linux") args.push("--no-sandbox"); // CI containers lack the setuid sandbox helper
const tmp = mkdtempSync(join(tmpdir(), "bitbot-smoke-"));
if (packaged) args.push(`--user-data-dir=${tmp}`);
const wav = join(tmp, "tone.wav");
writeFileSync(wav, toneWav());
args.push(
  "--use-fake-device-for-media-stream",
  `--use-file-for-fake-audio-capture=${wav}`,
  "--disable-features=AudioServiceSandbox", // so the fake device can read the file
);
// Keep developer runtimes and module search paths out of the installed app.
const env = { ...process.env };
if (packaged) {
  for (const key of Object.keys(env)) {
    if (/^(path|pythonpath|pythonhome|node_path|virtual_env)$/i.test(key)) delete env[key];
  }
  env.Path = join(process.env.SystemRoot, "System32");
  env.BITBOT_PYTHON = "missing-python.exe";
  env.BITBOT_WORKER_DIR = join(tmp, "missing-worker");
  env.BITBOT_FAKE_SCRIPT = join(tmp, "missing-script");
}
const run = spawnSync(electron, args, {
  cwd: packaged ? tmp : app,
  env: {
    ...env,
    ELECTRON_RUN_AS_NODE: undefined,
    BITBOT_SMOKE_TEST: "1",
    BITBOT_SMOKE_WORKER: packaged ? "1" : (process.env.BITBOT_SMOKE_WORKER ?? "1"),
    BITBOT_SESSION: "fake",
    BITBOT_CAPTURE_FAKE_SCREEN: "0",
    BITBOT_SMOKE_MIC: "1",
    ELECTRON_ENABLE_LOGGING: "0",
  },
  encoding: "utf8",
  timeout: 60_000,
});
rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
const line = (run.stdout ?? "").split("\n").find((l) => l.startsWith("BITBOT_SMOKE "));
if (run.status !== 0 || !line) {
  console.error(run.stdout, run.stderr, run.error ?? "");
  console.error(`smoke test failed (exit ${run.status})`);
  process.exit(1);
}
const shown = JSON.parse(line.slice("BITBOT_SMOKE ".length));
const problems = [];
if (!/^BitBot \d+\.\d+\.\d+ · Electron /.test(shown.about ?? ""))
  problems.push(`bridge did not answer: ${shown.about}`);
if (shown.nodeVisible) problems.push("Node is visible in the renderer");
if (shown.background !== "rgb(0, 0, 0)")
  problems.push(`stylesheet not applied (body background ${shown.background})`);
for (const v of shown.cspViolations ?? []) problems.push(`CSP violation: ${v}`);
const worker = shown.worker;
if (packaged && !worker) problems.push("packaged worker did not run");
if (packaged) {
  // The installed app must load its native modules and hold every script in the source.
  const natives = shown.natives ?? { problems: ["native parts were not checked"], scripts: [] };
  problems.push(...natives.problems);
  for (const script of readdirSync(join(app, "main", "actions"))) {
    if (script.endsWith(".ps1") && !natives.scripts.includes(script))
      problems.push(`${script} is not in the package`);
  }
}
if (worker) {
  if (worker.errors.length) problems.push(`worker errors: ${worker.errors.join(", ")}`);
  if (!worker.sent) problems.push("the request was not accepted");
  if (!worker.secondSent) problems.push("the speech request was not accepted");
  if (worker.diagramNodes !== 3)
    problems.push(`expected the 3-box M1 diagram, got ${worker.diagramNodes}`);
  if (worker.states.join(" ") !== "starting listening working listening working listening idle") {
    problems.push(`unexpected states: ${worker.states.join(" ")}`);
  }
  const audioChunks = worker.audio.filter((e) => e[0] === "chunk");
  if (audioChunks.length < 2)
    problems.push(`expected two speech chunks, got ${JSON.stringify(worker.audio)}`);
  if (audioChunks.some((e) => e[1] !== 4800))
    problems.push(`unexpected speech chunk sizes: ${JSON.stringify(audioChunks)}`);
  if (!(worker.flushesBeforeEscape >= worker.flushesBeforeSpeech + 2)) {
    problems.push(
      `worker interrupted did not flush speech (${worker.flushesBeforeSpeech} -> ${worker.flushesBeforeEscape})`,
    );
  }
  if (worker.flushesAfterSingleEscape !== worker.flushesBeforeEscape) {
    problems.push(
      `single Escape flushed speech (${worker.flushesBeforeEscape} -> ${worker.flushesAfterSingleEscape})`,
    );
  }
  if (!(worker.flushesAfterEscape > worker.flushesBeforeEscape)) {
    problems.push(
      `double Escape did not flush speech (${worker.flushesBeforeEscape} -> ${worker.flushesAfterEscape})`,
    );
  }
}
if (worker) {
  const mic = shown.mic;
  if (!mic || mic.chunks < 10)
    problems.push(`no mic audio (access ${shown.micAccess}): ${JSON.stringify(mic)}`);
  else {
    if (mic.badSize) problems.push(`${mic.badSize} chunks were not 3200 bytes`);
    if (!(Math.abs(mic.hz - 1000) <= 30)) problems.push(`tone read as ${mic.hz} Hz at 16 kHz`);
    if (mic.afterMute !== 0) problems.push(`${mic.afterMute} chunks were sent while muted`);
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
const round = worker
  ? ` / worker: ${worker.states.join(" → ")}, ${worker.transcripts} transcript lines, ${worker.diagramNodes}-box diagram`
  : "";
console.log(`smoke ok: ${shown.about} / ${shown.status}${round}`);

// Slice A: run the isolated synthetic paint harness on Windows only. The
// normal app is intentionally not wired to pointer rendering yet.
if (!packaged && process.platform === "win32") {
  const pointerFixture = fileURLToPath(new URL("./fixtures/pointer-smoke/", import.meta.url));
  const probe = spawnSync(electron, [pointerFixture], {
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: "0" },
    encoding: "utf8",
    timeout: 15_000,
  });
  if (probe.status !== 0 || !(probe.stdout ?? "").includes("BITBOT_POINTER_SMOKE ok")) {
    console.error(probe.stdout, probe.stderr, probe.error ?? "");
    console.error("Windows pointer smoke failed");
    process.exit(1);
  }
  console.log("pointer smoke ok: protected non-focused overlay, paint acknowledgment and clear");

  // #78: a scripted click on a native test window, through the real reader,
  // gate and driver. Plain Node: the reader skips web page content on purpose.
  const clickRunner = fileURLToPath(new URL("./fixtures/click-smoke/run.mjs", import.meta.url));
  const click = spawnSync(process.execPath, [clickRunner], {
    encoding: "utf8",
    timeout: 120_000,
  });
  const clickLine = (click.stdout ?? "")
    .split(/\r?\n/)
    .find((l) => l.startsWith("BITBOT_CLICK_SMOKE ok"));
  if (click.status !== 0 || !clickLine) {
    console.error(click.stdout, click.stderr, click.error ?? "");
    console.error("Windows click smoke failed");
    process.exit(1);
  }
  console.log(`click smoke ok: ${clickLine.slice("BITBOT_CLICK_SMOKE ok ".length)}`);
}
