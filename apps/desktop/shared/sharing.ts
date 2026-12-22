/** The bar's line about what is leaving the machine (docs/m1/ui-spec.md). */

import type { MicDestination, MicStatus, PrivacyReason, ScreenStatus } from "./ipc";

const NAME: Record<MicDestination, string> = {
  gemini: "Gemini",
  ollama: "Ollama on this computer",
  local: "the local test worker",
};

const PRIVACY: Record<PrivacyReason, string> = {
  checking: "Checking for private windows before sharing",
  window_unseen: "Paused for privacy: click the window you want to share",
  password: "Paused for privacy: a password field is in front",
  sensitive_window: "Paused for privacy: a banking or password window is in front",
  blocked_window: "Paused for privacy: a window on your block list is in front",
  check_failed: "Paused for privacy: BitBot cannot tell which window is in front",
  window_closed: "Paused: the window you shared was closed. Start a new session to share again",
  window_minimized: "Paused: the window you shared is minimized",
  list_unreadable: "Paused for privacy: your block list could not be read. Save it again",
};

/** The user paused sharing, so the user can resume it. A privacy pause ends by itself. */
export function pausedByUser(screen: ScreenStatus): boolean {
  return screen.state === "paused" && !screen.reason;
}

export function screenSharingLine(screen: ScreenStatus): string {
  if (screen.state === "active" && screen.window)
    return `Sharing only the window "${screen.window}" with ${NAME[screen.to]}`;
  if (screen.state === "active") return `Sharing all displays with ${NAME[screen.to]}`;
  if (screen.state === "paused" && screen.reason) return PRIVACY[screen.reason];
  if (screen.state === "paused") return "Screen sharing paused";
  return "Screen off";
}

export function micSharingLine(mic: MicStatus): string {
  if (mic.state === "live") return `Mic live · ${NAME[mic.to]}`;
  if (mic.state === "muted") return "Mic muted";
  return "Mic off";
}
