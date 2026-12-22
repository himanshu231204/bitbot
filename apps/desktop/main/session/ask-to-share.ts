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
  identify(windowId: string): Promise<SharedWindow | null>;
  /** Show the dialog; resolves to the index of the button. */
  ask(prompt: ConsentPrompt): Promise<number>;
}

export type AskToShareResult =
  | { ok: true; consent: Consent; window: SharedWindow | null }
  | { ok: false; reason: "cancelled" | "window_gone" };

export async function askToShare(options: AskToShareOptions): Promise<AskToShareResult> {
  const { target, gemini, offline, memory } = options;
  const picked = target ? options.picked : null;
  const window = picked && (await options.identify(picked.id));
  // Never fall back to the whole desktop: the user asked for one window.
  if (picked && !window) return { ok: false, reason: "window_gone" };
  const prompt = consentPrompt(target, gemini, { offline, memory, window });
  if (!prompt) return { ok: true, consent: options.silent, window };
  const consent = prompt.choices[await options.ask(prompt)];
  return consent ? { ok: true, consent, window } : { ok: false, reason: "cancelled" };
}
