/**
 * Everything decided between Start and a running session (#43): which window or
 * screen is offered, what the user is asked, and what the answer allows. No
 * Electron here; main.ts passes the lookup and the dialog in.
 */
import type { ScreenSharing, ShareableWindow } from "../../shared/ipc";
import type { SharedWindow } from "../capture/window-share";
import { type Consent, type ConsentPrompt, consentPrompt } from "../consent";

export interface AskToShareOptions {
  /** Where the screen would go, or null when it cannot be shared. */
  target: ScreenSharing;
  /** The window picked in the bar, or null for the whole desktop. */
  picked: ShareableWindow | null;
  gemini: boolean;
  offline: boolean;
  memory: boolean;
  /** What a session gets when there is nothing to ask. */
  silent: Consent;
  /** Aborted when the user ends the session before it has started. */
  signal: AbortSignal;
  identify(windowId: string): Promise<SharedWindow | null>;
  /** Show the dialog; resolves to the index of the button. */
  ask(prompt: ConsentPrompt): Promise<number>;
}

export type AskToShareResult =
  | { ok: true; consent: Consent; window: SharedWindow | null }
  | { ok: false; reason: "cancelled" | "window_gone" | "lookup_timeout" };

/** The user is waiting for this, so it is far shorter than the guard's own start limit. */
const LOOKUP_MS = 10_000;

async function lookUp(
  windowId: string,
  { identify, signal }: AskToShareOptions,
): Promise<SharedWindow | "cancelled" | "window_gone" | "lookup_timeout"> {
  let timer: NodeJS.Timeout | undefined;
  let cancel = () => {};
  const stopped = new Promise<"cancelled" | "lookup_timeout">((resolve) => {
    timer = setTimeout(() => resolve("lookup_timeout"), LOOKUP_MS);
    cancel = () => resolve("cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
  try {
    const found = await Promise.race([stopped, identify(windowId)]);
    return signal.aborted ? "cancelled" : (found ?? "window_gone");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export async function askToShare(options: AskToShareOptions): Promise<AskToShareResult> {
  const { target, gemini, offline, memory } = options;
  const picked = target ? options.picked : null;
  const window = picked && (await lookUp(picked.id, options));
  // Never fall back to the whole desktop: the user asked for one window.
  if (typeof window === "string") return { ok: false, reason: window };
  const prompt = consentPrompt(target, gemini, { offline, memory, window });
  if (!prompt) return { ok: true, consent: options.silent, window };
  const consent = prompt.choices[await options.ask(prompt)];
  return consent && !options.signal.aborted
    ? { ok: true, consent, window }
    : { ok: false, reason: "cancelled" };
}
