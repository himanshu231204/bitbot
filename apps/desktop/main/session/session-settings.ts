/**
 * Which session BitBot runs: Demo (fake), Gemini Live or Offline (Ollama).
 *
 * Main owns the choice and saves it in userData; BITBOT_SESSION still wins.
 * begin() takes a snapshot, so a change while a session runs applies to the
 * next one. Does not import Electron so node:test can load it directly.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type {
  ScreenDestination,
  ScreenSharing,
  SessionChoiceStatus,
  SessionKind,
  SetSessionResult,
} from "../../shared/ipc";
import type { Embedder } from "../memory/memory-embedder";

export const DEFAULT_OLLAMA_MODEL = "gemma3:4b";

export interface SessionChoice {
  kind: SessionKind;
  /** The Ollama model tag; only an Ollama session uses it. */
  model: string;
}

const KINDS: ReadonlySet<unknown> = new Set<SessionKind>(["fake", "gemini_live", "ollama"]);
const isKind = (value: unknown): value is SessionKind => KINDS.has(value);

// name, optional path segments, optional tag. No leading "-", so it is never an option.
const PART = "[A-Za-z0-9][A-Za-z0-9._-]*";
const MODEL_NAME = new RegExp(`^${PART}(/${PART})*(:${PART})?$`);

/** A local Ollama tag. Cloud tags run on ollama.com, so they are not offline. */
export function isOllamaModelName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    MODEL_NAME.test(value) &&
    !/[:-]cloud(:latest)?$/i.test(value)
  );
}

/** The session BITBOT_SESSION asks for, or null when unset. Unknown values mean the demo. */
export function sessionFromEnv(env: NodeJS.ProcessEnv): SessionKind | null {
  const value = env.BITBOT_SESSION;
  if (!value) return null;
  return isKind(value) ? value : "fake";
}

export class SessionSettings {
  private saved: SessionChoice = { kind: "fake", model: DEFAULT_OLLAMA_MODEL };
  private active: SessionChoice | null = null;
  private last: SessionChoice | null = null;

  constructor(private readonly options: { file: string; env: NodeJS.ProcessEnv }) {
    try {
      const data = JSON.parse(readFileSync(options.file, "utf8")) as Record<string, unknown>;
      if (isKind(data.session)) this.saved.kind = data.session;
      if (isOllamaModelName(data.ollamaModel)) this.saved.model = data.ollamaModel;
    } catch {
      // No file yet, or a damaged one: the demo, which sends nothing anywhere.
    }
  }

  /** The choice for the next session. */
  get selected(): SessionChoice {
    return { ...this.saved, kind: sessionFromEnv(this.options.env) ?? this.saved.kind };
  }

  /** The running session's choice, or the next one's while none runs. */
  get live(): SessionChoice {
    return this.active ?? this.selected;
  }

  get lastStarted(): SessionChoice | null {
    return this.last;
  }

  status(): SessionChoiceStatus {
    const { kind, model } = this.selected;
    return {
      selected: kind,
      ollamaModel: model,
      locked: sessionFromEnv(this.options.env) !== null,
    };
  }

  /** `kind` and `model` come from the renderer, so both are checked here. */
  choose(kind: unknown, model?: unknown): SetSessionResult {
    const refuse = (reason: string): SetSessionResult => ({ ok: false, reason });
    const fixed = sessionFromEnv(this.options.env);
    if (fixed !== null) {
      // Picking the one that is set changes nothing, so the welcome can go on.
      if (kind === fixed && model === undefined) return { ok: true, status: this.status() };
      return refuse("The session is set by BITBOT_SESSION, so it cannot be changed here.");
    }
    if (!isKind(kind)) return refuse("That is not a session BitBot knows.");
    if (model !== undefined && !isOllamaModelName(model)) {
      return refuse("Enter the name of a model downloaded to this computer, like gemma3:4b.");
    }
    const next = { kind, model: model ?? this.saved.model };
    try {
      const temp = `${this.options.file}.tmp`;
      writeFileSync(temp, JSON.stringify({ session: next.kind, ollamaModel: next.model }));
      renameSync(temp, this.options.file);
    } catch {
      return refuse("BitBot could not save the session choice.");
    }
    this.saved = next;
    return { ok: true, status: this.status() };
  }

  begin(choice: SessionChoice = this.selected): SessionChoice {
    this.active = { ...choice };
    this.last = this.active;
    return this.active;
  }

  end(): void {
    this.active = null;
  }
}

/** Where the mic and screen go in this session, for the bar's status lines. */
export function sessionDestination(kind: SessionKind): ScreenDestination {
  return kind === "gemini_live" ? "gemini" : kind === "ollama" ? "ollama" : "local";
}

export function screenTarget(
  kind: SessionKind,
  host: { platform: string; release: string; fakeScreen: boolean },
): ScreenSharing {
  // Windows 10 2004 introduced full window exclusion; BitBot targets Windows 11.
  if (host.platform !== "win32" || !(Number(host.release.split(".")[2]) >= 19041)) return null;
  if (kind === "fake") return host.fakeScreen ? "local" : null;
  return sessionDestination(kind);
}

/** Added to the "session could not run" message. */
export function sessionFailureHint({ kind, model }: SessionChoice): string | undefined {
  if (kind === "gemini_live") {
    return "If Google rejected your Gemini API key, replace it: Settings > API key, then start again.";
  }
  if (kind === "ollama") {
    return `Check that Ollama is running and the model is downloaded: ollama pull ${model}`;
  }
  return undefined;
}

/** Embedding sends note text to Google, so it is refused outside a Gemini session. */
export function geminiOnlyEmbedder(inner: Embedder, isGemini: () => boolean): Embedder {
  return {
    model: inner.model,
    dims: inner.dims,
    embed: (text, task) =>
      isGemini()
        ? inner.embed(text, task)
        : Promise.reject(new Error("embeddings are off in this session")),
  };
}
