/**
 * The bridge between Electron main and the Python worker (#9).
 *
 * Main starts the worker, owns the active task and treats everything the
 * worker sends as a proposal: each line is parsed, checked against the v0
 * message contract, and dropped unless it belongs to the active task. Only
 * messages that pass reach the callbacks, and from there the renderer.
 *
 * This file does not import Electron, so node:test can drive it with a fake
 * worker process.
 */

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createInterface } from "node:readline";

import { redactSecrets } from "./key-store";
import { workerApiKeys } from "./worker-config";
import type { FrameMetadata } from "../capture/desktop-capture";
import type {
  ClickOutcome,
  ClickProposal,
  InputProposal,
  PointProposal,
} from "../actions/screen-actions";
import type { ScreenToolResult } from "../actions/screen-tools";
import type { TimingLog, TimingRecordInput, TimingStage } from "../timing-log";
import {
  MAX_TEXT_LENGTH,
  type BridgeError,
  type BridgeState,
  type DiagramEvent,
  type MediaNotice,
  type MicState,
  type ScreenState,
  type TextEvent,
  type TranscriptEvent,
} from "../../shared/ipc";

export { MAX_TEXT_LENGTH };

export const PROTOCOL_VERSION = 0;

/** How long shutdown waits for the worker to exit, and again after each kill. */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2000;

/** Validators from @bitbot/contracts. */
export interface Contracts {
  validateMessage(message: unknown): string[];
  diagramProblems(diagram: Diagram): string[];
}

export interface Diagram {
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string; label?: string }[];
}

export interface DrawRequest {
  taskId: string;
  callId: string;
  basedOnFrameId: string;
  mode: "replace" | "add";
  /** Already validated against the message schema. */
  shapes: unknown[];
}

export interface MediaInfo {
  port: number;
  token: string;
}

/**
 * Long-term memory, answered by main (issue #92). The bridge only asks; the
 * service decides what is saved and found. Absent means memory is off.
 */
export interface MemoryHooks {
  /** What the worker is told when a session starts. */
  context(): MemoryContext;
  recall(query: string): Promise<{ ok: boolean; detail: string }>;
  /** The worker's proposal after a task. Resolves once main has decided. */
  saveRecap(proposal: { summary?: string; preferences?: string[] }): Promise<unknown>;
}

/**
 * Connector tools (#41, #49, #50), answered by main's ConnectorService. The
 * bridge lists them for the worker, forwards proposals of the active task and
 * aborts them on Stop, a new task, shutdown and failure.
 */
export interface ConnectorHooks {
  /** What the model may be offered now; empty when nothing is connected. */
  tools(): { name: string; description: string; input_schema: Record<string, unknown> }[];
  call(
    proposal: { tool: string; arguments: unknown; taskId?: string; callId?: string },
    signal: AbortSignal,
  ): Promise<{ ok: boolean; detail: string }>;
}

/**
 * Reading and clicking the screen, answered by main's ScreenActions (#78).
 * The bridge only forwards proposals for the active task and aborts them on
 * Stop or a new task. Absent means the screen tools are not available.
 */
export interface ScreenHooks {
  read(
    taskId: string,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; detail: string; snapshot_id?: string; windowId?: string }>;
  click(
    taskId: string,
    proposal: ClickProposal,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; outcome: ClickOutcome; detail: string }>;
  input?(
    taskId: string,
    proposal: InputProposal,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; outcome: ClickOutcome; detail: string }>;
  /** Point at a control from a read_screen snapshot without clicking. */
  point?(
    taskId: string,
    proposal: PointProposal,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; detail: string }>;
  /**
   * Forget every screen read, so no earlier proposal can run. keepPointer is
   * set at the end of a turn, when a pointer shown during it may stay up.
   */
  cancel(options?: { keepPointer?: boolean }): void;
}

export interface MemoryContext {
  enabled: boolean;
  items: { kind: "recap" | "preference"; text: string }[];
}

/** The user's spoken words, recognised by the provider or on this machine (#97). */
export interface HeardSpeech {
  /** The task they belong to, or null when no task has taken them. */
  taskId: string | null;
  /** The whole utterance so far. */
  text: string;
  final: boolean;
  source: "provider" | "local";
}

/** Why the current task changed; "ended" is the end of the session. */
export type TaskChange = "text" | "voice" | "stop" | "ended";

export interface BridgeEvents {
  state(state: BridgeState): void;
  /** Spoken words of the current task, before the renderer sees them. */
  heard(speech: HeardSpeech): void;
  /** Called once the old task is invalid, with the task that replaced it. */
  taskChanged(change: TaskChange, taskId: string | null): void;
  transcript(event: TranscriptEvent): void;
  speech(event: TextEvent): void;
  diagram(event: DiagramEvent): void;
  /**
   * The model proposes shapes to draw on the desktop. Main checks them against
   * the frame and the monitors and answers; the result goes back to the model.
   */
  draw(request: DrawRequest): { ok: boolean; detail: string };
  /** Remove everything drawn on the desktop (Stop, session end, failure, clear_annotations). */
  clearDrawing(): void;
  error(error: BridgeError): void;
  /** Loopback media channel for the media client (#10). Never sent to the renderer. */
  media(info: MediaInfo): void;
  /** Fixed-enum worker diagnostic notices about media drops, discontinuities or reconnects. */
  mediaStatus(notice: MediaNotice): void;
  /** New provider tokens since the last usage message (already schema-checked). */
  usage(usage: { inputTokens: number; outputTokens: number }): void;
  /** Speech playback must drop queued audio now (Stop, new request, interrupted, failure). */
  flush(): void;
  completed(): void;
  ending(): void;
  /** Diagnostic lines: no message text, media or keys. */
  log(line: string): void;
}

/** A screen-tool proposal from the worker, validated against the active task. */
export interface ScreenToolRequest {
  taskId: string;
  type:
    | "open_app"
    | "edit_file"
    | "browser_navigate"
    | "browser_read_page"
    | "browser_action"
    | "desktop_action";
  payload: Record<string, unknown>;
  signal: AbortSignal;
  /** True while this request's task is still the bridge's active task. */
  isCurrentTask: () => boolean;
}

export type { ScreenToolResult };

/** What the user is being asked to review (#35). The contract checks every field. */
export interface ReviewRequest {
  callId: string;
  /** An action kind from the message schema, such as click_element. */
  kind: string;
  /** What will happen and where, at most 300 characters. */
  summary: string;
  /** How long the user has to answer: 1 to 60 seconds. */
  countdownMs: number;
}

/** Main's screen-tools handler. Absent, the bridge refuses fail-closed as before. */
export type ScreenToolsHandler = (req: ScreenToolRequest) => Promise<ScreenToolResult>;

export interface BridgeOptions {
  command: string;
  args: string[];
  cwd?: string;
  /** The worker's environment, or a function read each time a worker starts. */
  env?: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv);
  /** Added to the session_failed message, e.g. how to fix a rejected API key. */
  failureHint?: string;
  /** Shown when the worker process cannot start at all. */
  startFailureMessage?: string;
  contracts: Contracts;
  events: Partial<BridgeEvents>;
  requireMedia?: boolean;
  /** Fail-closed gate for worker-proposed voice_turn messages. */
  canAcceptVoiceTurn?: () => boolean;
  /** Long-term memory. Without it the bridge tells the worker that memory is off. */
  memory?: MemoryHooks;
  /** Screen reading and clicking. Without it both are refused as not available. */
  screen?: ScreenHooks;
  /** Opening apps and editing files (actions consent). Absent = both refused. */
  screenTools?: ScreenToolsHandler;
  /** Gmail, Buffer and Git status. Absent = every connector call is refused. */
  connectors?: ConnectorHooks;
  /** Opt-in NDJSON timing logger for desktop and worker stages. */
  timing?: TimingLog;
  /** Monotonic millisecond clock override for tests. */
  now?: () => number;
  /** Defaults to DEFAULT_SHUTDOWN_TIMEOUT_MS. */
  shutdownTimeoutMs?: number;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

interface Message {
  protocol_version: 0;
  type: string;
  task_id: string | null;
  payload: Record<string, unknown>;
}

/** Message types the worker may send; anything else from it is dropped. */
const FROM_WORKER = new Set([
  "ready",
  "cancel_ack",
  "transcript",
  "speech",
  "diagram_proposal",
  "read_screen",
  "show_annotation",
  "clear_annotations",
  "open_app",
  "edit_file",
  "click_element",
  "desktop_input",
  "browser_navigate",
  "browser_read_page",
  "browser_action",
  "desktop_action",
  "draw_on_screen",
  "recall_memory",
  "memory_recap",
  "connector_call",
  "complete",
  "interrupted",
  "error",
  "voice_turn",
  "media_status",
  "timing",
  "usage",
]);

export class WorkerBridge {
  private child: ChildProcess | null = null;
  private workerSecrets: (string | undefined)[] = [];
  private stateValue: BridgeState = "idle";
  private active: string | null = null;
  /** The task that last completed, whose speech may still be arriving; cleared by Stop or a new task. */
  private finished: string | null = null;
  /** The task that Stop most recently cancelled, until playbackFlushed() records its silence. */
  private lastStoppedTask: string | null = null;
  /** The task whose reply a local barge-in silenced: it still runs, but is not heard. */
  private silenced: string | null = null;
  /** Stops sent with no task that the worker has not answered yet. */
  private idleStops = 0;
  /** The latest typed request; the worker echoes its text as a user transcript. */
  private typed: { taskId: string; text: string } | null = null;
  private nextTask = 1;
  private stopping = false;
  private exited: Promise<void> = Promise.resolve();
  private pendingShutdown: Promise<void> | null = null;
  /** Aborts the active task's screen read or click; replaced per task. */
  private screenAbort: { taskId: string; controller: AbortController } | null = null;
  /**
   * Write actions (open_app, edit_file) are non-blocking for the model: its turn
   * often ends while the user is still answering the confirmation. They are
   * cancelled by Stop, a newer request, voice takeover, shutdown and failure,
   * but not by the turn completing.
   */
  private writeAbort: { taskId: string; controller: AbortController } | null = null;
  /** The worker was told about connector tools in this session. */
  private connectorsOffered = false;
  /** Messages dropped in the current session because they failed validation or were stale. */
  readonly dropped = { malformed: 0, invalid: 0, stale: 0 };

  constructor(private readonly options: BridgeOptions) {}

  get state(): BridgeState {
    return this.stateValue;
  }

  get activeTask(): string | null {
    return this.active;
  }

  /**
   * Whether speech tagged with this task may play now: the active task, or the
   * task that just completed until Stop, a newer request or the end of the
   * session. A completed task's last speech can arrive on the media channel
   * after its `complete` arrives on stdout, because they travel on different
   * pipes; a stopped or replaced task never plays.
   */
  canPlay(taskId: string): boolean {
    return taskId !== this.silenced && this.ownsSpeech(taskId);
  }

  /** As canPlay, but also true for a reply that a local barge-in has silenced. */
  private ownsSpeech(taskId: string): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    return taskId !== "" && (taskId === this.active || taskId === this.finished);
  }

  /**
   * The media channel closed while the session was running. The worker takes
   * no new media connection after that, so end the session with a recoverable
   * error. Does nothing while shutting down or once the session has ended.
   */
  mediaLost(): void {
    if (!this.child || this.stopping || this.stateValue === "error") return;
    this.log("media channel lost; ending the session");
    this.fail(
      "session_failed",
      "BitBot lost its audio and screen link to the worker. Start a new session to continue.",
    );
  }

  captureFailed(): void {
    if (!this.child || this.stopping || this.stateValue === "error") return;
    this.log("desktop capture failed; ending the session");
    this.fail(
      "session_failed",
      "BitBot could not capture every display. Check your display setup and start a new session.",
    );
  }

  /** Start the worker. Does nothing if a session is already starting or running. */
  start(): void {
    if (this.child) return;
    this.stopping = false;
    this.abortScreen();
    this.active = null;
    this.finished = null;
    this.lastStoppedTask = null;
    Object.assign(this.dropped, { malformed: 0, invalid: 0, stale: 0 });
    this.setState("starting");
    const spawn = this.options.spawn ?? nodeSpawn;
    const env = typeof this.options.env === "function" ? this.options.env() : this.options.env;
    // The key may be replaced or removed in Settings while this worker is still running.
    // Keep its exact spawn-time values for diagnostics (including late stderr).
    const secrets = workerApiKeys(env ?? process.env);
    this.workerSecrets = secrets;
    const logWorker = (line: string) => this.options.events.log?.(redactSecrets(line, secrets));
    const child = spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));

    // A worker that shutdown gave up on must not speak for a newer session.
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (this.child === child) this.onLine(line);
    });
    createInterface({ input: child.stderr! }).on("line", (line) => logWorker(`worker: ${line}`));
    child.stdin!.on("error", () => {
      // The worker is gone; the close handler reports it.
    });
    child.once("error", (err) => {
      logWorker(`worker could not start: ${err.message}`);
      this.fail(
        "session_failed",
        this.options.startFailureMessage ??
          "The worker could not start. Check the Python setup, then start a new session.",
      );
    });
    child.once("close", (code, signal) => {
      if (this.child !== child) return; // Shutdown gave up on it; a newer session may be running.
      this.child = null;
      this.workerSecrets = [];
      if (this.stopping) {
        // Expected exit (shutdown, or fail() ending the worker). A failed session
        // stays in "error" until the user starts again; otherwise go idle.
        if (this.stateValue !== "error") this.setState("idle");
        return;
      }
      // Unexpected exit: end the session, unless an error already ended it.
      if (this.stateValue !== "error") {
        this.log(`worker exited unexpectedly (code ${code}, signal ${signal})`);
        this.fail("session_failed", "The worker stopped. Start a new session to continue.");
      }
    });
  }

  /** Start a task for typed text. Returns its task ID, or null if no session is ready. */
  sendText(text: string): string | null {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > MAX_TEXT_LENGTH) return null;
    if (this.stateValue !== "listening" && this.stateValue !== "working") return null;
    if (this.stopping) return null; // Shutdown has started; the worker will not read it.
    // A new request silences the active or just-completed task's speech at once.
    this.options.events.flush?.();
    this.abortScreen();
    if (this.active) this.write("cancel", this.active, { reason: "superseded" });
    // A new request also silences the last completed task's speech that is still arriving.
    this.finished = null;
    this.lastStoppedTask = null;
    const taskId = `t-${this.nextTask++}`;
    this.active = taskId;
    this.typed = { taskId, text: trimmed };
    this.options.events.taskChanged?.("text", taskId);
    this.setState("working");
    const tsMs = this.now();
    if (this.write("request", taskId, { input: { kind: "text", text: trimmed } })) {
      this.recordTiming({ domain: "desktop", tsMs, stage: "request_sent", taskId, media: "text" });
      this.recordTiming({ domain: "desktop", tsMs, stage: "speech_end", taskId, media: "text" });
    }
    return taskId;
  }

  /** Send main's authoritative consent/mute/pause state and opt-in timing flag to the worker. */
  sendMediaState(state: { mic: MicState; screen: ScreenState; timing?: boolean }): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    const payload: Record<string, unknown> = { mic: state.mic, screen: state.screen };
    if (typeof state.timing === "boolean") payload.timing = state.timing;
    return this.write("media_state", null, payload);
  }

  /** Send metadata only when the matching image was accepted by the media client. */
  sendFrame(frame: FrameMetadata, sendImage: () => boolean): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    const sent = this.write("frame", null, { ...frame }, sendImage);
    if (sent) {
      this.recordTiming({
        domain: "desktop",
        tsMs: this.now(),
        stage: "frame_sent",
        frameId: frame.frame_id,
        media: "frame",
      });
    }
    return sent;
  }

  /**
   * Whether this task may act now: the active task, or for open_app,
   * edit_file and connector_tool a task whose turn ended while that write was still waiting.
   */
  mayAct(taskId: string, kind: string): boolean {
    if (this.stopping || taskId === "") return false;
    if (taskId === this.active) return true;
    const write = this.writeAbort;
    return (
      (kind === "open_app" || kind === "edit_file" || kind === "connector_tool") &&
      write?.taskId === taskId &&
      !write.controller.signal.aborted
    );
  }

  /**
   * Tell the model that the user's own input paused the active task. This is
   * only the notice: the caller pauses the dispatch gate first. False if no
   * task is active.
   */
  sendTakeover(source: "mouse" | "keyboard"): boolean {
    if (this.stopping || !this.active) return false;
    return this.write("takeover", this.active, { source });
  }

  /** Tell the model that the user gave control back, so it must read the screen again. */
  sendResume(): boolean {
    if (this.stopping || !this.active) return false;
    return this.write("resume", this.active, {});
  }

  /** Tell the model that one of this task's proposals waits for the user's review. */
  sendReviewRequired(taskId: string, review: ReviewRequest): boolean {
    if (!this.mayAct(taskId, review.kind)) return false;
    return this.write("review_required", taskId, {
      call_id: review.callId,
      kind: review.kind,
      summary: review.summary,
      countdown_ms: review.countdownMs,
    });
  }

  /**
   * The user started talking over a reply: silence it now, including speech
   * still on its way, and leave the task running. What the user says decides
   * what happens to it. Returns the silenced task, or null if none can speak.
   */
  silenceSpeech(): string | null {
    const taskId = this.active ?? this.finished;
    if (!taskId || !this.canPlay(taskId)) return null;
    this.silenced = taskId;
    this.lastStoppedTask = taskId;
    this.options.events.flush?.();
    return taskId;
  }

  /** Stop the active or just-completed task. It is invalid at once; main does not wait for cancel_ack. */
  stopTask(): void {
    // Stop also silences the last completed task's speech that is still arriving,
    // and cancels it in the worker so its live stream cannot carry into the next task.
    const taskId = this.active ?? this.finished;
    const wasActive = this.active !== null;
    this.finished = null;
    if (taskId) {
      this.lastStoppedTask = taskId;
      this.recordTiming({ domain: "desktop", tsMs: this.now(), stage: "stop_detected", taskId });
    }
    this.options.events.flush?.();
    this.options.events.clearDrawing?.();
    this.abortScreen();
    if (wasActive) this.active = null;
    this.options.events.taskChanged?.("stop", null);
    if (!taskId) {
      // Words said before Stop may still be on their way from the worker's own
      // recogniser with no task to tell them apart; its answer marks where they end.
      const running = this.stateValue === "listening" && !this.stopping;
      if (running && this.write("cancel", null, { reason: "stop" })) this.idleStops++;
      return;
    }
    if (wasActive) this.setState("listening");
    this.write("cancel", taskId, { reason: "stop" });
  }

  /** Record when the renderer finished flushing its audio playback queue. */
  recordPlaybackFlushed(): void {
    const taskId = this.lastStoppedTask ?? this.active ?? this.finished;
    if (!taskId) return;
    this.lastStoppedTask = null;
    this.recordTiming({
      domain: "desktop",
      tsMs: this.now(),
      stage: "playback_silenced",
      taskId,
    });
  }

  /**
   * Send shutdown, wait for the worker to exit, then kill it if it has not.
   * Overlapping calls (two End or Start clicks) share one shutdown.
   */
  shutdown(): Promise<void> {
    this.pendingShutdown ??= this.runShutdown().finally(() => {
      this.pendingShutdown = null;
    });
    return this.pendingShutdown;
  }

  private async runShutdown(): Promise<void> {
    const child = this.child;
    if (!child) {
      if (this.stateValue === "error") this.setState("idle");
      return;
    }
    this.stopping = true;
    this.abortScreen();
    this.active = null;
    this.finished = null;
    this.lastStoppedTask = null;
    this.options.events.taskChanged?.("ended", null);
    this.options.events.ending?.();
    this.options.events.flush?.();
    this.write("shutdown", null, {});
    child.stdin?.end();
    const timeout = this.shutdownTimeout;
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeout);
    });
    const killed = await Promise.race([this.exited.then(() => false), timedOut]);
    clearTimeout(timer);
    if (killed) {
      this.log("worker did not exit in time; killing it");
      child.kill();
      if (!(await this.exitsWithin(timeout))) {
        // Never let quitting hang on a worker that survives the first kill.
        this.log("worker survived the kill; force-killing it");
        child.kill("SIGKILL");
        if (this.child === child) {
          this.child = null;
          this.workerSecrets = [];
        }
      }
    }
    // Only end this worker's session; never reset a session that replaced it.
    if (this.child === null) this.setState("idle");
  }

  /** Resolve true if the worker exits within ms, false otherwise. */
  private async exitsWithin(ms: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const exited = await Promise.race([this.exited.then(() => true), timedOut]);
    clearTimeout(timer);
    return exited;
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.dropped.malformed++;
      this.log(`dropped a line that is not JSON (${line.length} chars)`);
      return;
    }
    const problems = this.options.contracts.validateMessage(message);
    if (problems.length) {
      this.dropped.invalid++;
      this.log(`dropped an invalid message: ${problems.slice(0, 3).join("; ")}`);
      return;
    }
    const msg = message as Message;
    if (!FROM_WORKER.has(msg.type)) {
      this.dropped.invalid++;
      this.log(`dropped a ${msg.type} message, which only the desktop sends`);
      return;
    }
    this.handle(msg);
  }

  private handle(msg: Message): void {
    // onLine checked msg against the v0 schema (protocol_version is const 0 there,
    // and every payload field below has a type), so these casts only name the
    // types the schema already enforced.
    const p = msg.payload;
    switch (msg.type) {
      case "ready": {
        if (this.stopping || this.stateValue !== "starting")
          return this.drop(msg, "ready outside startup");
        const media = p.media as MediaInfo | undefined;
        if (!media && this.options.requireMedia) {
          this.fail(
            "session_failed",
            "The worker did not open a screen-sharing channel. Start a new session to try again.",
          );
          return;
        }
        if (media) this.options.events.media?.(media);
        this.idleStops = 0;
        this.setState("listening");
        this.sendMemoryContext();
        this.connectorsOffered = false;
        this.sendConnectorTools();
        return;
      }
      case "cancel_ack":
        // Main already invalidated the task when it sent cancel.
        if (msg.task_id === null && this.idleStops > 0) this.idleStops--;
        return;
      case "voice_turn":
        return this.onVoiceTurn(msg);
      case "media_status":
        return this.onMediaStatus(p);
      case "timing":
        return this.onTiming(msg.task_id, p);
      case "usage":
        this.options.events.usage?.({
          inputTokens: p.input_tokens as number,
          outputTokens: p.output_tokens as number,
        });
        return;
      case "error":
        return this.onError(msg);
      case "memory_recap":
        return this.onMemoryRecap(msg);
      case "transcript":
        if (p.source === "local") return this.onLocalTranscript(msg);
    }
    if (msg.task_id === null || msg.task_id !== this.active)
      return this.drop(msg, "not the active task");
    const taskId = msg.task_id;
    switch (msg.type) {
      case "transcript":
        if (p.role === "user" && !(this.typed?.taskId === taskId && this.typed.text === p.text)) {
          this.options.events.heard?.({
            taskId,
            text: p.text as string,
            final: p.final as boolean,
            source: "provider",
          });
          if (this.active !== taskId) return; // Those words stopped it.
        }
        this.options.events.transcript?.({
          taskId,
          role: p.role as "user" | "model",
          text: p.text as string,
          final: p.final as boolean,
        });
        return;
      case "speech":
        this.options.events.speech?.({ taskId, text: p.text as string });
        return;
      case "diagram_proposal":
        return this.onDiagram(taskId, p);
      case "draw_on_screen":
        return this.onDraw(taskId, p);
      case "clear_annotations":
        if (this.options.events.clearDrawing) {
          this.options.events.clearDrawing();
          this.write("tool_result", taskId, { call_id: p.call_id as string, ok: true });
          return;
        }
        return this.onScreenRequest(taskId, msg.type, p);
      case "read_screen":
        return this.onReadScreen(taskId, p);
      case "click_element":
        return this.onClick(taskId, p);
      case "desktop_input":
        return this.onInput(taskId, p);
      case "show_annotation":
        return this.onPoint(taskId, p);
      case "recall_memory":
        return this.onRecallMemory(taskId, p);
      case "browser_navigate":
      case "browser_read_page":
      case "browser_action":
      case "desktop_action":
        void this.onBrowserAction(taskId, msg.type, p);
        return;
      case "open_app":
      case "edit_file":
        void this.onAction(taskId, msg.type, p);
        return;
      case "connector_call":
        void this.onConnectorCall(taskId, p);
        return;
      case "interrupted":
        this.options.events.flush?.();
        return;
      case "complete":
        // A finished task may not leave a click running behind it. A pending
        // write keeps its confirmation open (see writeAbort).
        this.abortScreen({ keepWrites: true });
        this.finished = taskId;
        this.active = null;
        this.setState("listening");
        this.options.events.completed?.();
        return;
    }
  }

  private onDiagram(taskId: string, p: Record<string, unknown>): void {
    const callId = p.call_id as string;
    const basedOnFrameId = p.based_on_frame_id as string | null;
    const diagram = p.diagram as Diagram;
    const problems = this.options.contracts.diagramProblems(diagram);
    if (problems.length) {
      const detail = `invalid diagram: ${problems.join("; ")}`;
      this.write("tool_result", taskId, { call_id: callId, ok: false, detail });
      this.options.events.error?.({
        code: "invalid_diagram",
        message: "BitBot proposed a diagram with a broken arrow, so it was not drawn.",
        recoverable: true,
      });
      return;
    }
    this.write("tool_result", taskId, { call_id: callId, ok: true });
    this.recordTiming({
      domain: "desktop",
      tsMs: this.now(),
      stage: "proposal_shown",
      taskId,
      frameId: basedOnFrameId,
    });
    this.options.events.diagram?.({ taskId, basedOnFrameId, diagram });
  }

  private actionRefusal(type: string): ScreenToolResult {
    const what = type === "open_app" ? "Opening an app" : "Editing a file";
    return { ok: false, detail: `${what} is not available yet in this version of BitBot.` };
  }

  private onDraw(taskId: string, p: Record<string, unknown>): void {
    const callId = p.call_id as string;
    const draw = this.options.events.draw;
    const result = draw
      ? draw({
          taskId,
          callId,
          basedOnFrameId: p.based_on_frame_id as string,
          mode: p.mode as "replace" | "add",
          shapes: p.shapes as unknown[],
        })
      : { ok: false, detail: "Drawing on the screen is not available in this version of BitBot." };
    this.write("tool_result", taskId, { call_id: callId, ok: result.ok, detail: result.detail });
    if (result.ok) {
      this.recordTiming({
        domain: "desktop",
        tsMs: this.now(),
        stage: "proposal_shown",
        taskId,
        frameId: p.based_on_frame_id as string,
      });
    }
  }

  private screenSignal(taskId: string): AbortSignal {
    if (this.screenAbort?.taskId !== taskId)
      this.screenAbort = { taskId, controller: new AbortController() };
    return this.screenAbort.controller.signal;
  }

  /** Cancels the task's pending open_app or edit_file; replaced per task. */
  private writeSignal(taskId: string): AbortSignal {
    if (this.writeAbort?.taskId !== taskId) {
      this.writeAbort?.controller.abort();
      this.writeAbort = { taskId, controller: new AbortController() };
    }
    return this.writeAbort.controller.signal;
  }

  /**
   * Stop, a new task or the end of the session: nothing read earlier may be
   * clicked, and pending writes are cancelled unless `keepWrites` (turn end).
   */
  private abortScreen(options: { keepWrites?: boolean } = {}): void {
    if (!options.keepWrites) {
      this.writeAbort?.controller.abort();
      this.writeAbort = null;
    }
    this.screenAbort?.controller.abort();
    this.screenAbort = null;
    if (options.keepWrites) this.options.screen?.cancel({ keepPointer: true });
    else this.options.screen?.cancel();
  }

  private answerScreen(taskId: string, payload: Record<string, unknown>): void {
    if (this.stopping || taskId !== this.active) return;
    this.write("tool_result", taskId, payload);
  }

  private onReadScreen(taskId: string, p: Record<string, unknown>): void {
    const screen = this.options.screen;
    if (!screen) return this.onScreenRequest(taskId, "read_screen", p);
    const callId = p.call_id as string;
    void screen.read(taskId, this.screenSignal(taskId)).then(
      (r) =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: r.ok,
          detail: r.detail,
          ...(r.ok && r.snapshot_id ? { snapshot_id: r.snapshot_id } : {}),
        }),
      () =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: false,
          detail: "The window in front could not be read.",
        }),
    );
  }

  private onClick(taskId: string, p: Record<string, unknown>): void {
    const callId = p.call_id as string;
    const screen = this.options.screen;
    if (!screen) {
      this.write("tool_result", taskId, {
        call_id: callId,
        ok: false,
        outcome: "blocked",
        detail: "Clicking is not available yet in this version of BitBot.",
      });
      return;
    }
    void screen.click(taskId, p as unknown as ClickProposal, this.screenSignal(taskId)).then(
      (r) =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: r.ok,
          outcome: r.outcome,
          detail: r.detail,
        }),
      () =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: false,
          outcome: "failed",
          detail: "The click could not be completed.",
        }),
    );
  }

  private onInput(taskId: string, p: Record<string, unknown>): void {
    const callId = p.call_id as string;
    const screen = this.options.screen;
    if (!screen?.input) {
      this.answerScreen(taskId, {
        call_id: callId,
        ok: false,
        outcome: "blocked",
        detail: "Native input is not available.",
      });
      return;
    }
    void screen.input(taskId, p as unknown as InputProposal, this.screenSignal(taskId)).then(
      (r) =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: r.ok,
          outcome: r.outcome,
          detail: r.detail,
        }),
      () =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: false,
          outcome: "failed",
          detail: "Native input outcome is unknown. Do not repeat automatically.",
        }),
    );
  }

  private onPoint(taskId: string, p: Record<string, unknown>): void {
    const screen = this.options.screen;
    if (!screen?.point) return this.onScreenRequest(taskId, "show_annotation", p);
    const callId = p.call_id as string;
    void screen.point(taskId, p as unknown as PointProposal, this.screenSignal(taskId)).then(
      (r) => this.answerScreen(taskId, { call_id: callId, ok: r.ok, detail: r.detail }),
      () =>
        this.answerScreen(taskId, {
          call_id: callId,
          ok: false,
          detail: "BitBot could not point at that control.",
        }),
    );
  }

  /**
   * Reading the screen without ScreenActions, or pointing at a control: not
   * available yet, so refuse with a reason the model can say out loud.
   */
  private onScreenRequest(taskId: string, type: string, p: Record<string, unknown>): void {
    const what = type === "read_screen" ? "Reading the screen's controls" : "Pointing on screen";
    this.write("tool_result", taskId, {
      call_id: p.call_id as string,
      ok: false,
      detail: `${what} is not available yet in this version of BitBot.`,
    });
  }

  /**
   * The model proposed opening an app or editing a file. Main decides. With no
   * handler injected, refuse fail-closed; with one, await it under the task's
   * screen signal, which Stop, a new task, completion and shutdown abort, and
   * write its result back only if the task is still the active one.
   */
  private async onBrowserAction(
    taskId: string,
    type: ScreenToolRequest["type"],
    payload: Record<string, unknown>,
  ): Promise<void> {
    const signal = this.screenSignal(taskId);
    const call_id = payload.call_id as string;
    const handler = this.options.screenTools;
    let result: ScreenToolResult = { ok: false, detail: "Interactive tools are unavailable." };
    try {
      if (handler && !signal.aborted && this.active === taskId) {
        result = await handler({
          taskId,
          type,
          payload,
          signal,
          isCurrentTask: () => !signal.aborted && this.active === taskId,
        });
      }
    } catch {
      result = { ok: false, detail: "Interactive tool operation failed." };
    }
    if (!signal.aborted)
      this.answerScreen(taskId, {
        call_id,
        ok: result.ok,
        detail: result.detail,
        ...(result.snapshot_id ? { snapshot_id: result.snapshot_id } : {}),
        ...(result.outcome ? { outcome: result.outcome } : {}),
      });
  }

  private async onAction(taskId: string, type: string, p: Record<string, unknown>): Promise<void> {
    const callId = p.call_id as string;
    const handler = this.options.screenTools;
    if (!handler) {
      this.write("tool_result", taskId, {
        call_id: callId,
        ok: false,
        detail: this.actionRefusal(type).detail,
      });
      return;
    }
    // Only the task that is running may start a write; once started, the write
    // outlives the turn's completion but not Stop, a newer task or shutdown.
    if (this.stopping || this.active !== taskId) return;
    const signal = this.writeSignal(taskId);
    let result: ScreenToolResult;
    try {
      result = await handler({
        taskId,
        type: type as ScreenToolRequest["type"],
        payload: p,
        signal,
        isCurrentTask: () => !this.stopping && !signal.aborted,
      });
    } catch {
      result = this.actionRefusal(type);
    }
    // Stopped, superseded or shut down while awaiting: write nothing.
    if (this.stopping || signal.aborted) return;
    if (!result || typeof result.ok !== "boolean" || typeof result.detail !== "string") {
      result = this.actionRefusal(type);
    }
    this.write("tool_result", taskId, {
      call_id: callId,
      ok: result.ok,
      detail: result.detail,
      ...(result.outcome ? { outcome: result.outcome } : {}),
    });
  }

  /**
   * One connector tool. Like a write action it may wait for the user, so it
   * outlives the turn's completion but not Stop, a newer task or shutdown.
   */
  private async onConnectorCall(taskId: string, p: Record<string, unknown>): Promise<void> {
    const signal = this.writeSignal(taskId);
    let result = { ok: false, detail: "Connectors are not available." };
    try {
      const { connectors } = this.options;
      if (connectors)
        result = await connectors.call(
          {
            tool: p.tool as string,
            arguments: p.arguments,
            taskId,
            callId: p.call_id as string,
          },
          signal,
        );
    } catch {
      result = { ok: false, detail: "The connector failed. Its outcome is unknown." };
    }
    if (this.stopping || signal.aborted) return;
    this.write("tool_result", taskId, {
      call_id: p.call_id as string,
      ok: result.ok,
      detail: result.detail,
    });
  }

  /**
   * Tell the worker which connector tools it may offer the model, at the start
   * of a session and on every change. Silent while nothing is connected.
   */
  sendConnectorTools(): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    const tools = this.options.connectors?.tools() ?? [];
    if (!tools.length && !this.connectorsOffered) return false;
    this.connectorsOffered = true;
    return this.write("connector_tools", null, { tools });
  }

  /**
   * The model asked main to search saved memories. Answer with tool_result;
   * the answer is dropped if the task was stopped or replaced meanwhile.
   */
  private onRecallMemory(taskId: string, p: Record<string, unknown>): void {
    const callId = p.call_id as string;
    const memory = this.options.memory;
    if (!memory) {
      this.write("tool_result", taskId, {
        call_id: callId,
        ok: false,
        detail: "Memory is turned off, so nothing is saved or recalled.",
      });
      return;
    }
    void memory.recall(p.query as string).then(
      (result) => this.answerRecall(taskId, callId, result),
      () =>
        this.answerRecall(taskId, callId, {
          ok: false,
          detail: "Memory could not be searched right now.",
        }),
    );
  }

  private answerRecall(
    taskId: string,
    callId: string,
    result: { ok: boolean; detail: string },
  ): void {
    if (this.stopping || taskId !== this.active) return;
    this.write("tool_result", taskId, { call_id: callId, ok: result.ok, detail: result.detail });
  }

  /**
   * The worker proposes a memory for a task. A finished task still counts
   * (its recap follows its complete message) until Stop or the next request.
   * Main's memory service decides whether anything is saved.
   */
  private onMemoryRecap(msg: Message): void {
    if (msg.task_id === null || (msg.task_id !== this.active && msg.task_id !== this.finished))
      return this.drop(msg, "memory_recap for a task that is not current");
    const memory = this.options.memory;
    if (!memory) return;
    const payload: { summary?: string; preferences?: string[] } = {};
    if (typeof msg.payload.summary === "string") payload.summary = msg.payload.summary;
    if (Array.isArray(msg.payload.preferences))
      payload.preferences = msg.payload.preferences as string[];
    memory.saveRecap(payload).catch(() => this.log("memory: could not save a recap"));
  }

  /**
   * Tell the worker whether memory is on and which saved memories to show the
   * model. Sent once the session is ready, and again when the user changes
   * the setting during a session.
   */
  sendMemoryContext(): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    const context = this.options.memory?.context() ?? { enabled: false, items: [] };
    return this.write("memory_context", null, { enabled: context.enabled, items: context.items });
  }

  /** The user chose Forget everything: the worker drops its short-term memory too. */
  sendMemoryForget(): boolean {
    if (this.stopping || (this.stateValue !== "listening" && this.stateValue !== "working"))
      return false;
    return this.write("memory_forget", null, {});
  }

  /**
   * Words recognised on this machine. The worker tags them with the task it had
   * when it heard them, so words said before a newer request never reach it. The
   * renderer does not get them: a provider sends its own transcript.
   */
  private onLocalTranscript(msg: Message): void {
    const taskId = msg.task_id;
    const current =
      this.active !== null ? taskId === this.active : taskId === null || taskId === this.finished;
    if (!current || this.stopping) return this.drop(msg, "local speech for another task");
    if (this.idleStops > 0) return this.drop(msg, "local speech from before Stop");
    if (this.stateValue !== "listening" && this.stateValue !== "working")
      return this.drop(msg, "local speech outside active session");
    if (!this.options.canAcceptVoiceTurn?.()) return this.drop(msg, "microphone is not live");
    this.options.events.heard?.({
      taskId,
      text: msg.payload.text as string,
      final: msg.payload.final as boolean,
      source: "local",
    });
  }

  private onVoiceTurn(msg: Message): void {
    const turnSeq = msg.payload.turn_seq as number;
    const reason = msg.payload.reason as "speech" | "barge_in";
    if (this.stopping) return this.drop(msg, "voice_turn while stopping");
    if (this.stateValue !== "listening" && this.stateValue !== "working")
      return this.drop(msg, "voice_turn outside active session");
    if (!this.options.canAcceptVoiceTurn?.()) return this.drop(msg, "voice_turn not allowed");
    if (reason === "speech" && this.stateValue !== "listening")
      return this.drop(msg, "speech voice_turn while working");
    if (reason === "barge_in" && !this.ownsSpeech(msg.payload.interrupted_task_id as string))
      return this.drop(msg, "barge-in for a stopped or superseded task");
    this.options.events.flush?.();
    this.abortScreen();
    if (this.active) this.write("cancel", this.active, { reason: "barge_in" });
    this.finished = null;
    this.lastStoppedTask = null;
    const taskId = `t-${this.nextTask++}`;
    this.active = taskId;
    this.options.events.taskChanged?.("voice", taskId);
    this.setState("working");
    const tsMs = this.now();
    if (this.write("request", taskId, { input: { kind: "voice", turn_seq: turnSeq } })) {
      this.recordTiming({
        domain: "desktop",
        tsMs,
        stage: "request_sent",
        taskId,
        media: "audio",
      });
    }
  }

  private onMediaStatus(p: Record<string, unknown>): void {
    const notice: MediaNotice = {
      event: p.event as MediaNotice["event"],
      count: p.count as number,
    };
    if (typeof p.reason === "string") notice.reason = p.reason as MediaNotice["reason"];
    this.options.events.mediaStatus?.(notice);
  }

  private onTiming(taskId: string | null, p: Record<string, unknown>): void {
    if (!this.options.timing?.enabled) return;
    const input: TimingRecordInput = {
      domain: "worker",
      tsMs: p.at_ms as number,
      stage: p.stage as TimingStage,
    };
    if (taskId !== null) input.taskId = taskId;
    if (p.media !== undefined) input.media = p.media as "audio" | "frame" | "text";
    if (p.frame_id !== undefined) input.frameId = p.frame_id as string | null;
    if (p.queue_depth !== undefined) input.queueDepth = p.queue_depth as number;
    if (p.dropped_audio !== undefined) input.droppedAudio = p.dropped_audio as number;
    if (p.dropped_frames !== undefined) input.droppedFrames = p.dropped_frames as number;
    this.options.timing.record(input);
  }

  private onError(msg: Message): void {
    const code = msg.payload.code as BridgeError["code"];
    const recoverable = msg.payload.recoverable as boolean;
    // session_failed ends the whole session, so it is handled whatever task_id it
    // carries. Any other error counts only for the active task (or no task).
    if (msg.task_id !== null && msg.task_id !== this.active && code !== "session_failed") {
      return this.drop(msg, "error for a task that is not active");
    }
    if (code === "session_failed") {
      this.log("worker reported session_failed");
      this.fail(
        "session_failed",
        `The live session could not run. Start a new session to try again.${
          this.options.failureHint ? ` ${this.options.failureHint}` : ""
        }`,
      );
      return;
    }
    // The worker's message text can quote model output; show a fixed line per code.
    this.options.events.error?.({
      code,
      message: ERROR_TEXT[code] ?? FALLBACK_ERROR_TEXT,
      recoverable,
    });
  }

  private fail(code: BridgeError["code"], message: string): void {
    this.abortScreen();
    this.active = null;
    this.finished = null;
    this.lastStoppedTask = null;
    this.options.events.taskChanged?.("ended", null);
    this.options.events.flush?.();
    this.options.events.clearDrawing?.();
    this.setState("error");
    this.options.events.error?.({ code, message, recoverable: true });
    const child = this.child;
    if (child && !this.stopping) {
      this.stopping = true;
      this.write("shutdown", null, {});
      child.stdin?.end();
      setTimeout(() => child.kill(), this.shutdownTimeout).unref();
    }
  }

  private get shutdownTimeout(): number {
    return this.options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  }

  private drop(msg: Message, why: string): void {
    this.dropped.stale++;
    this.log(`dropped ${msg.type} for ${msg.task_id ?? "no task"}: ${why}`);
  }

  private write(
    type: string,
    taskId: string | null,
    payload: Record<string, unknown>,
    sendImage?: () => boolean,
  ): boolean {
    const message: Message = { protocol_version: PROTOCOL_VERSION, type, task_id: taskId, payload };
    const problems = this.options.contracts.validateMessage(message);
    if (problems.length) {
      // A bug in the bridge, not worker input. A throw here can come from a stdout
      // handler (onDiagram) and crash main, so log it and send nothing.
      this.log(`not sent: bridge built an invalid ${type} message: ${problems.join("; ")}`);
      return false;
    }
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return false;
    if (sendImage && (stdin.writableNeedDrain || !sendImage())) return false;
    stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  private setState(state: BridgeState): void {
    if (state === this.stateValue) return;
    this.stateValue = state;
    this.options.events.state?.(state);
  }

  private now(): number {
    return this.options.now ? this.options.now() : performance.now();
  }

  private recordTiming(event: TimingRecordInput): void {
    this.options.timing?.record(event);
  }

  private log(line: string): void {
    this.options.events.log?.(redactSecrets(line, this.workerSecrets));
  }
}

const FALLBACK_ERROR_TEXT = "Something went wrong in the worker.";
const ERROR_TEXT: Partial<Record<BridgeError["code"], string>> = {
  malformed_message: "The worker could not read a message from BitBot.",
  invalid_diagram: "BitBot proposed a diagram with a broken arrow, so it was not drawn.",
  invalid_arguments: "BitBot tried to point at something it had not read from the screen.",
  unknown_tool: "BitBot asked for a tool it does not have.",
  internal: FALLBACK_ERROR_TEXT,
};
