// A stand-in for the Python worker, for WorkerBridge unit tests.
//   node fake-worker.mjs <scenario>
// It answers on stdout like the worker, and echoes every desktop message to
// stderr as "recv <json>" so tests can see what the bridge sent.
import { createInterface } from "node:readline";

const scenario = process.argv[2] ?? "flow";
const out = (type, task_id, payload = {}) =>
  process.stdout.write(`${JSON.stringify({ protocol_version: 0, type, task_id, payload })}\n`);
const raw = (line) => process.stdout.write(`${line}\n`);

const goodDiagram = {
  nodes: [
    { id: "mic", label: "Mic" },
    { id: "model", label: "Model" },
  ],
  edges: [{ from: "mic", to: "model" }],
};

if (scenario === "session-failed") {
  out("error", null, { code: "session_failed", message: "no key", recoverable: false });
  process.exit(1);
}
// "hang" ignores shutdown and stays alive after stdin closes, so the bridge must kill it.
if (scenario === "hang" || scenario === "stubborn") setInterval(() => {}, 1000);
// "stubborn" also ignores SIGTERM (POSIX only; Windows kill() cannot be ignored).
if (scenario === "stubborn") process.on("SIGTERM", () => {});
out("ready", null, {
  session: "fake",
  ...(scenario === "no-media"
    ? {}
    : {
        media: { port: 40000, token: "0123456789abcdef0123456789abcdef" },
      }),
});

createInterface({ input: process.stdin }).on("line", (line) => {
  process.stderr.write(`recv ${line}\n`);
  const msg = JSON.parse(line);
  const t = msg.task_id;
  if (msg.type === "shutdown") {
    if (scenario !== "hang" && scenario !== "stubborn") process.exit(0);
    return;
  }
  if (msg.type === "cancel") {
    out("cancel_ack", t, { reason: msg.payload.reason });
    // A late result for the cancelled task: the bridge must drop it.
    out("speech", t, { text: "late speech after cancel" });
    out("diagram_proposal", t, { call_id: "late", based_on_frame_id: null, diagram: goodDiagram });
    return;
  }
  if (msg.type !== "request") return;
  switch (scenario) {
    case "flow":
    case "hang":
      out("transcript", t, { role: "user", text: msg.payload.input.text, final: true });
      out("transcript", t, { role: "model", text: "Drawing it.", final: true });
      out("diagram_proposal", t, {
        call_id: "call-1",
        based_on_frame_id: null,
        diagram: goodDiagram,
      });
      out("speech", t, { text: "Mic goes to the model." });
      out("complete", t);
      break;
    case "malformed":
      raw("this is not json");
      raw(JSON.stringify({ protocol_version: 0, type: "speech", task_id: t, payload: {} }));
      out("request", t, { input: { kind: "text", text: "a worker may not send requests" } });
      out("speech", t, { text: "still here" });
      out("complete", t);
      break;
    case "stale":
      out("speech", "t-old", { text: "from an old task" });
      out("error", "t-old", { code: "internal", message: "old", recoverable: true });
      out("speech", t, { text: "current" });
      break; // no complete: the test stops the task
    case "bad-diagram":
      out("diagram_proposal", t, {
        call_id: "call-bad",
        based_on_frame_id: null,
        diagram: { nodes: [{ id: "mic", label: "Mic" }], edges: [{ from: "mic", to: "speaker" }] },
      });
      out("complete", t);
      break;
    case "interrupted":
      out("speech", t, { text: "hello" });
      out("interrupted", t);
      out("speech", t, { text: "after barge in" });
      out("complete", t);
      break;
    case "screen":
      out("read_screen", t, { call_id: "call-read", based_on_frame_id: null });
      out("show_annotation", t, {
        call_id: "call-point",
        based_on_frame_id: null,
        snapshot_id: "s-1",
        target: { ref: "e2" },
        label: "File menu",
      });
      out("clear_annotations", t, { call_id: "call-clear" });
      out("error", t, { code: "invalid_arguments", message: "ref 'x' is bad", recoverable: true });
      out("complete", t);
      break;
    case "crash":
      process.exit(3);
  }
});
