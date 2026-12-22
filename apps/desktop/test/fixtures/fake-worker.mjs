// A stand-in for the Python worker, for WorkerBridge unit tests.
//   node fake-worker.mjs <scenario>
// It answers on stdout like the worker, and echoes every desktop message to
// stderr as "recv <json>" so tests can see what the bridge sent.
import { createInterface } from "node:readline";

const scenario = process.argv[2] ?? "flow";
const out = (type, task_id, payload = {}) =>
  process.stdout.write(`${JSON.stringify({ protocol_version: 0, type, task_id, payload })}\n`);
const raw = (line) => process.stdout.write(`${line}\n`);

const clickFor = (snapshotId) => ({
  call_id: "call-click",
  based_on_frame_id: null,
  snapshot_id: snapshotId,
  target: { ref: "e1" },
  expect: { name: "Turn off" },
});

const inputFor = (snapshotId) => ({
  call_id: "call-input",
  based_on_frame_id: "f-1",
  snapshot_id: snapshotId,
  input: { kind: "type_text", text: "hello" },
});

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

if (scenario === "voice-turn") {
  // Emit a voice_turn right after ready once the bridge has transitioned to listening.
  setTimeout(() => out("voice_turn", null, { turn_seq: 1, reason: "speech" }), 30);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  process.stderr.write(`recv ${line}\n`);
  const msg = JSON.parse(line);
  const t = msg.task_id;
  if (msg.type === "shutdown") {
    if (scenario === "voice-turn-stopping") {
      out("voice_turn", null, { turn_seq: 9, reason: "speech" });
      setTimeout(() => process.exit(0), 50);
      return;
    }
    if (scenario !== "hang" && scenario !== "stubborn") process.exit(0);
    return;
  }
  if (msg.type === "cancel") {
    if (t === null && scenario === "words-before-stop") {
      const said = { role: "user", final: true, source: "local" };
      out("transcript", null, { ...said, text: "open notepad" });
      out("cancel_ack", null, { reason: "stop" });
      out("transcript", null, { ...said, text: "open brave" });
      return;
    }
    out("cancel_ack", t, { reason: msg.payload.reason });
    if (t === null) return;
    if (scenario === "voice-turn-on-cancel") {
      out("voice_turn", null, { turn_seq: 4, reason: "speech" });
      return;
    }
    // A late result for the cancelled task: the bridge must drop it.
    if (scenario === "click") out("click_element", t, clickFor("s-late"));
    if (scenario === "native-input") out("desktop_input", t, inputFor("s-late"));
    out("speech", t, { text: "late speech after cancel" });
    out("diagram_proposal", t, { call_id: "late", based_on_frame_id: null, diagram: goodDiagram });
    return;
  }
  if (msg.type === "media_state") {
    if (scenario === "usage") {
      out("usage", null, { input_tokens: 120, output_tokens: 40 });
      out("usage", null, { input_tokens: -1, output_tokens: 0 }); // invalid: dropped
      out("usage", null, { input_tokens: 0, output_tokens: 5 });
    }
    if (scenario === "telemetry") {
      out("media_status", null, { event: "audio_dropped", count: 2, reason: "backpressure" });
      out("media_status", null, { event: "reconnecting", count: 0, reason: "go_away" });
      out("timing", null, {
        stage: "frame_arrived",
        at_ms: 123.45,
        media: "frame",
        frame_id: "f-9",
        queue_depth: 1,
        dropped_frames: 0,
      });
      out("timing", null, {
        stage: "reconnect_done",
        at_ms: 250.5,
      });
    }
    return;
  }
  if (msg.type === "tool_result" && scenario === "native-input") {
    if (msg.payload.call_id === "call-read")
      out("desktop_input", t, inputFor(msg.payload.snapshot_id));
    else out("complete", t);
    return;
  }
  if (msg.type === "tool_result" && (scenario === "click" || scenario === "click-complete")) {
    // Click what the read named, then finish once main answers the click.
    // "click-complete" finishes without waiting for the click's answer.
    if (msg.payload.call_id === "call-read") {
      out("click_element", t, clickFor(msg.payload.snapshot_id ?? "s-missing"));
      if (scenario === "click-complete") out("complete", t);
    } else out("complete", t);
    return;
  }
  if (msg.type === "tool_result" && scenario === "point") {
    if (msg.payload.call_id === "call-read") {
      out("show_annotation", t, {
        call_id: "call-point",
        based_on_frame_id: null,
        snapshot_id: msg.payload.snapshot_id ?? "s-missing",
        target: { ref: "e2" },
        label: "File menu",
      });
    } else out("complete", t);
    return;
  }
  if (msg.type === "tool_result" && scenario === "memory") {
    out("memory_recap", t, { preferences: ["Uses Brave"] });
    out("complete", t);
    // A recap for the task that just finished is still welcome.
    out("memory_recap", t, { summary: "Asked which browser; answered from memory." });
    return;
  }
  if (msg.type !== "request") return;
  switch (scenario) {
    case "script":
      // The request's text is a JSON list of [type, payload, task_id] to send;
      // task_id defaults to this request's task.
      if (!msg.payload.input.text?.startsWith("[")) break;
      for (const [type, payload, task = t] of JSON.parse(msg.payload.input.text))
        out(type, task, payload);
      break;
    case "secret-diagnostic":
      process.stderr.write(
        `credentials: ${process.env.GEMINI_API_KEY} ${process.env.GOOGLE_API_KEY}\n`,
      );
      out("complete", t);
      break;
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
    case "voice-turn":
      if (msg.payload.input.kind === "voice") {
        out("transcript", t, { role: "user", text: "spoken request", final: true });
        out("diagram_proposal", t, {
          call_id: "call-voice",
          based_on_frame_id: null,
          diagram: goodDiagram,
        });
        out("speech", t, { text: "Voice answer." });
        out("complete", t);
      }
      break;
    case "late-barge-in":
    case "completed-barge-in":
      if (t === "t-1") {
        if (scenario === "completed-barge-in") out("complete", t);
        out("voice_turn", null, { turn_seq: 2, reason: "barge_in", interrupted_task_id: t });
      } else {
        out("speech", t, { text: msg.payload.input.text ?? "voice answer" });
        out("complete", t);
      }
      break;
    case "barge-in":
      if (msg.payload.input.kind === "text") {
        out("speech", t, { text: "first answer" });
        // Propose a spoken barge-in while the typed task is still active.
        out("voice_turn", null, { turn_seq: 2, reason: "barge_in", interrupted_task_id: t });
      } else if (msg.payload.input.kind === "voice") {
        // Replay the original interruption while the new voice task is active.
        out("voice_turn", null, { turn_seq: 2, reason: "barge_in", interrupted_task_id: "t-1" });
        out("speech", t, { text: "barge-in answer" });
        out("complete", t);
      }
      break;
    case "voice-turn-speech":
      if (msg.payload.input.kind === "text") {
        out("speech", t, { text: "typed answer" });
        out("voice_turn", null, { turn_seq: 3, reason: "speech" });
      }
      break;
    case "telemetry":
      out("timing", t, { stage: "turn_start", at_ms: 100 });
      out("timing", t, { stage: "first_audio", at_ms: 180, media: "audio" });
      out("speech", t, { text: "CANARY_SECRET_TRANSCRIPT" });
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
    case "wrong-direction":
      out("takeover", t, { source: "mouse" });
      out("resume", t);
      out("review_required", t, {
        call_id: "c-1",
        kind: "click_element",
        summary: "Click",
        countdown_ms: 5000,
      });
      break;
    case "point":
      out("read_screen", t, { call_id: "call-read", based_on_frame_id: null });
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
    case "desktop-tool":
      out("desktop_action", t, {
        call_id: "call-desktop",
        based_on_frame_id: "f-1",
        snapshot_id: "",
        action: { kind: "observe" },
      });
      break;
    case "browser-tool":
      out("browser_navigate", t, { call_id: "call-browser", url: "https://example.com/" });
      break;
    case "open-app":
      // No complete: the task stays active while main answers.
      out("open_app", t, { call_id: "call-open", app: "Notepad" });
      break;
    case "edit-file":
      out("edit_file", t, { call_id: "call-edit", path: "notes.txt", content: "hello\n" });
      break;
    case "edit-file-complete":
      // A non-blocking write: the model's turn ends while the user is still
      // looking at the Apply/Discard dialog.
      out("edit_file", t, { call_id: "call-edit", path: "notes.txt", content: "hello\n" });
      out("complete", t);
      break;
    case "connector-call":
    case "connector-call-complete":
      out("connector_call", t, {
        call_id: "call-c",
        tool: "git__status",
        arguments: { path: "a" },
      });
      if (scenario === "connector-call-complete") out("complete", t);
      break;
    case "native-input":
    case "click":
    case "click-complete":
      out("read_screen", t, { call_id: "call-read", based_on_frame_id: null });
      break;
    case "draw":
      out("draw_on_screen", t, {
        call_id: "call-draw",
        based_on_frame_id: "f-1",
        mode: "replace",
        shapes: [{ kind: "ellipse", at: [100, 100], size: [50, 50], label: "Here" }],
      });
      out("clear_annotations", t, { call_id: "call-clear" });
      out("complete", t);
      break;
    case "memory":
      // The model waits for main's answer (see the tool_result branch above).
      out("recall_memory", t, { call_id: "call-recall", query: "which browser do I use" });
      break;
    case "memory-stale":
      out("memory_recap", "t-old", { summary: "from an old task" });
      out("recall_memory", "t-old", { call_id: "call-old", query: "old" });
      out("memory_recap", t, { summary: "current" });
      break; // no complete: the test stops the task
    case "crash":
      process.exit(3);
  }
});
