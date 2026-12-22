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
  /**
   * What an app name stands for, or null if it names no single app. Only used
   * when two names begin alike ("Word" and "WordPad"); without it they are
   * taken for the same app.
   */
  resolveApp?: (app: string) => Promise<string | null>;
  /** A launch is waiting or running (true), or none is any more (false). */
  onBusy?: (busy: boolean) => void;
  /** When the user stopped talking, or null while they still talk. */
  speechEndMs?: () => number | null;
  record?: (event: TimingRecordInput) => void;
  now?: () => number;
}

interface Open {
  app: string;
  by: "user" | "model";
  /** The task it belongs to; null until a voice turn takes it. */
  owner: string | null;
  /** It came from an earlier turn, so it counts only for a short time. */
  carried: boolean;
  atMs: number;
  settled: boolean;
}

interface Launch extends Open {
  by: "user";
  taskId: string;
  controller: AbortController;
  result: Promise<ScreenToolResult>;
}

/** The same words can reach main again within this time, from a second recogniser or turn. */
const REPEAT_MS = 5000;

const NOT_OPENED: ScreenToolResult = {
  ok: false,
  detail: "That request was stopped, so no app was opened.",
};
const ALREADY_ASKED: ScreenToolResult = {
  ok: false,
  detail: "That app was already asked for, so it was not opened again.",
};

export class FastPath {
  private readonly router = new IntentRouter();
  /** Launches and the model's own proposals, so neither repeats the other. */
  private opens: (Open | Launch)[] = [];
  private busy = false;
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
    if (change !== "voice") {
      this.cancelAll();
      if (change === "ended") this.localSpeech = false;
      return;
    }
    this.opens = this.opens.filter((open) => isLaunch(open) && this.counts(open));
    for (const open of this.opens) {
      // Words spoken before any task ran are what opened this turn. A launch
      // that belonged to a task ends with it.
      if (open.owner !== null) {
        if (isLaunch(open) && !open.settled) open.controller.abort();
        open.carried = true;
      }
      open.owner = taskId;
    }
    this.announce();
    if (!this.localSpeech) this.router.reset();
  }

  /** Whether a launch under this id is still wanted, also before any task runs. For the dispatch gate. */
  owns(taskId: string): boolean {
    return (
      this.options.micLive() &&
      this.opens.some(
        (open) =>
          isLaunch(open) &&
          open.taskId === taskId &&
          !open.settled &&
          !open.controller.signal.aborted,
      )
    );
  }

  /** The mic was muted, failed or closed. */
  micStopped(): void {
    this.cancelAll();
  }

  /**
   * The model proposed opening an app; `run` is the ordinary path. If the
   * user's own words already opened it for this request, that is the answer,
   * however often the model asks.
   */
  async modelOpenApp(app: string, run: () => Promise<ScreenToolResult>): Promise<ScreenToolResult> {
    const before = [...this.opens];
    const proposal: Open = {
      app: words(app).join(" "),
      by: "model",
      owner: this.options.currentTask(),
      carried: false,
      atMs: this.now(),
      settled: false,
    };
    this.opens.push(proposal);
    const answer = this.queue.then(async () => {
      for (const open of before) {
        if (!isLaunch(open) || !this.opens.includes(open) || !this.counts(open)) continue;
        if (!(await this.sameApp(open.app, proposal.app))) continue;
        const result = await open.result;
        if (result.ok) {
          return {
            ok: true,
            detail: `${result.detail}. This was done from the user's own words before you asked, so do not open it again.`,
          };
        }
      }
      return run();
    });
    const settle = () => {
      proposal.settled = true;
    };
    this.queue = answer.then(settle, settle);
    return answer;
  }

  private cancelAll(): void {
    for (const open of this.opens) if (isLaunch(open)) open.controller.abort();
    this.opens = [];
    this.router.reset();
    this.announce();
  }

  /** Whether this still answers a request for the same app. */
  private counts(open: Open): boolean {
    if (!open.settled) return true;
    if (!open.carried && open.owner !== null && open.owner === this.options.currentTask())
      return true;
    return this.now() - open.atMs < REPEAT_MS;
  }

  private launch(app: string): void {
    if (!this.options.micLive()) return;
    this.opens = this.opens.filter((open) => this.counts(open));
    const before = [...this.opens];
    if (before.some((open) => open.app === app)) return;
    const owner = this.options.currentTask();
    const controller = new AbortController();
    const taskId = owner ?? `voice-${++this.unowned}`;
    const isCurrentTask = () => !controller.signal.aborted && this.options.micLive();
    const result = this.queue.then(async () => {
      for (const open of before) {
        if (!isCurrentTask()) return NOT_OPENED;
        if (await this.sameApp(open.app, app)) return ALREADY_ASKED;
      }
      if (!isCurrentTask()) return NOT_OPENED;
      this.time(taskId);
      return this.options.openApp({ taskId, app, signal: controller.signal, isCurrentTask });
    });
    const launch: Launch = {
      app,
      by: "user",
      taskId,
      owner,
      carried: false,
      atMs: this.now(),
      controller,
      settled: false,
      result: result.catch(() => NOT_OPENED),
    };
    this.queue = launch.result.then(() => {
      launch.settled = true;
      this.announce();
    });
    this.opens.push(launch);
    this.announce();
  }

  private announce(): void {
    const busy = this.opens.some(
      (open) => isLaunch(open) && !open.settled && !open.controller.signal.aborted,
    );
    if (busy === this.busy) return;
    this.busy = busy;
    this.options.onBusy?.(busy);
  }

  /** The launcher takes a full name or its beginning, so only such names can mean one app. */
  private async sameApp(a: string, b: string): Promise<boolean> {
    const [x, y] = [a.replaceAll(" ", ""), b.replaceAll(" ", "")];
    if (x === y) return true;
    if (!x.startsWith(y) && !y.startsWith(x)) return false;
    if (!this.options.resolveApp) return true;
    try {
      const first = await this.options.resolveApp(a);
      return first !== null && first === (await this.options.resolveApp(b));
    } catch {
      return true;
    }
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

function isLaunch(open: Open | Launch): open is Launch {
  return open.by === "user";
}
