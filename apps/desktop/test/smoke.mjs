// Launch the built app, read what the bar shows, run one task through the
// Python worker's fake session, and quit.
//   npm run smoke            (Windows, macOS, or Linux with a display)
//   xvfb-run -a npm run smoke   (headless Linux)
// Needs Python with the worker's test requirements. Set
// BITBOT_SMOKE_WORKER=0 to skip the worker round trip.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electron = require("electron");
const app = fileURLToPath(new URL("../", import.meta.url));
const args = [app];
if (process.platform === "linux") args.push("--no-sandbox"); // CI containers lack the setuid sandbox helper
const run = spawnSync(electron, args, {
  env: {
    ...process.env,
    BITBOT_SMOKE_TEST: "1",
    BITBOT_SMOKE_WORKER: process.env.BITBOT_SMOKE_WORKER ?? "1",
    BITBOT_SESSION: "fake",
    BITBOT_CAPTURE_FAKE_SCREEN: "0",
    ELECTRON_ENABLE_LOGGING: "0",
  },
  encoding: "utf8",
  timeout: 60_000,
});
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
if (worker) {
  if (worker.errors.length) problems.push(`worker errors: ${worker.errors.join(", ")}`);
  if (!worker.sent) problems.push("the request was not accepted");
  if (worker.diagramNodes !== 3)
    problems.push(`expected the 3-box M1 diagram, got ${worker.diagramNodes}`);
  if (worker.states.join(" ") !== "starting listening working listening idle") {
    problems.push(`unexpected states: ${worker.states.join(" ")}`);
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
