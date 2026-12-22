/**
 * The local fast path (#96): opens an app the user clearly asked for without
 * waiting for the model. Off unless BITBOT_FAST_PATH=1.
 *
 * It decides only when to ask. Every launch goes through the one injected
 * openApp function, the same check, consent and allowlist as a proposal from
 * the model, with an abort signal that Stop, a newer request, the end of the
 * session and a muted mic all end. When the model then proposes the same app,
 * it is told that it is already open instead of opening it twice.
 */

import type { ScreenToolResult } from "../actions/screen-tools";
import type { TaskChange } from "../session/worker-bridge";
import type { TimingRecordInput } from "../timing-log";
import { IntentRouter } from "./intent-router";
import type { Spoken } from "./voice-control";
import { words } from "./words";

export interface FastOpenRequest {
  /** The task the words belong to, or an id of its own when no task runs yet. */
  taskId: string;
  app: string;
  signal: AbortSignal;
  isCurrentTask: () => boolean;
}

export interface FastPathOptions {
  openApp: (request: FastOpenRequest) => Promise<ScreenToolResult>;
  currentTask: () => string | null;
  micLive: () => boolean;
  /** When the user stopped talking, or null while they still talk. */
  speechEndMs?: () => number | null;
  record?: (event: TimingRecordInput) => void;
  now?: () => number;
}

interface Launch {
  app: string;
  /** The task it belongs to; null until a voice turn takes it. */
  owner: string | null;
  atMs: number;
  controller: AbortController;
  settled: boolean;
  result: Promise<ScreenToolResult>;
}

/** The same words can reach main again within this time, from a second recogniser or turn. */
const REPEAT_MS = 5000;

const NOT_OPENED: ScreenToolResult = {
  ok: false,
  detail: "That request was stopped, so no app was opened.",
};

export class FastPath {
  private readonly router = new IntentRouter();
  private launches: Launch[] = [];
  /** Apps the model asked to open for the current task. */
  private readonly proposed = new Set<string>();
  /** Launches run one at a time, as the open_app path expects. */
  private queue: Promise<unknown> = Promise.resolve();
  private localSpeech = false;
  private unowned = 0;
  private readonly now: () => number;

  constructor(private readonly options: FastPathOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  /** The user's words so far. Opens each complete command once. */
  spoken({ text, source, complete, ended }: Spoken): void {
    // Two recognisers hear the same words differently; follow the one on this machine.
    if (source === "local") this.localSpeech = true;
    else if (this.localSpeech) return;
    for (const app of this.router.update(text, complete)) this.launch(app);
    if (ended) this.router.reset();
  }

  taskChanged(change: TaskChange, taskId: string | null): void {
    this.proposed.clear();
    if (change === "voice") {
      for (const launch of this.launches) {
        // Words spoken before any task ran are what opened this turn. A launch
        // that belonged to a task ends with it.
        if (launch.owner !== null && !launch.settled) launch.controller.abort();
        launch.owner = taskId;
      }
      if (!this.localSpeech) this.router.reset();
      return;
    }
    this.cancelAll();
    if (change === "ended") this.localSpeech = false;
  }

  /** The mic was muted, failed or closed. */
  micStopped(): void {
    this.cancelAll();
  }

  /**
   * The model proposed opening an app; `run` is the ordinary path. A launch the
   * user's own words already made answers it, once.
   */
  async modelOpenApp(app: string, run: () => Promise<ScreenToolResult>): Promise<ScreenToolResult> {
    const name = words(app).join(" ");
    this.proposed.add(name);
    const launch = this.recent().find((l) => sameApp(l.app, name));
    if (launch) {
      const result = await launch.result;
      this.launches = this.launches.filter((l) => l !== launch);
      if (result.ok) {
        return {
          ok: true,
          detail: `${result.detail}. This was done from the user's own words before you asked, so do not open it again.`,
        };
      }
    } else await this.queue;
    return run();
  }

  private cancelAll(): void {
    for (const launch of this.launches) launch.controller.abort();
    this.launches = [];
    this.router.reset();
  }

  private recent(): Launch[] {
    const now = this.now();
    this.launches = this.launches.filter((l) => !l.settled || now - l.atMs < REPEAT_MS);
    return this.launches;
  }

  private launch(app: string): void {
    if (!this.options.micLive()) return;
    if (this.proposed.has(app) || this.recent().some((l) => l.app === app)) return;
    const owner = this.options.currentTask();
    const controller = new AbortController();
    const taskId = owner ?? `voice-${++this.unowned}`;
    const isCurrentTask = () => !controller.signal.aborted && this.options.micLive();
    const result = this.queue.then(async () => {
      if (!isCurrentTask()) return NOT_OPENED;
      this.time(taskId);
      return this.options.openApp({ taskId, app, signal: controller.signal, isCurrentTask });
    });
    const launch: Launch = {
      app,
      owner,
      atMs: this.now(),
      controller,
      settled: false,
      result: result.catch(() => NOT_OPENED),
    };
    this.queue = launch.result.then(() => {
      launch.settled = true;
    });
    this.launches.push(launch);
  }

  private time(taskId: string): void {
    const now = this.now();
    const event = { domain: "desktop", taskId, media: "audio" } as const;
    const end = this.options.speechEndMs?.() ?? null;
    if (end !== null && now - end < REPEAT_MS)
      this.options.record?.({ ...event, tsMs: end, stage: "speech_end" });
    this.options.record?.({ ...event, tsMs: now, stage: "fast_dispatch" });
  }
}

/** "Brave" and "Brave Browser" are one app; the launcher matches name starts too. */
function sameApp(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}
