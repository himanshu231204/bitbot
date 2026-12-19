/** The bar's line about what is leaving the machine (docs/m1/ui-spec.md). */

import type { MicDestination, MicStatus, ScreenSharing, ScreenStatus } from "./ipc";

const NAME: Record<MicDestination, string> = {
  gemini: "Gemini",
  local: "the local test worker",
};

export function sharingLine(screen: ScreenSharing, mic: MicStatus): string {
  if (screen) {
    const what = mic.state === "live" ? "all displays and your mic" : "all displays";
    const muted = mic.state === "muted" ? " · mic muted" : "";
    return `Sharing ${what} with ${NAME[screen]}${muted}`;
  }
  if (mic.state === "live") return `Sharing your mic with ${NAME[mic.to]}`;
  return mic.state === "muted" ? "Mic muted" : "";
}

export function screenSharingLine(screen: ScreenStatus): string {
  if (screen.state === "active") return `Sharing all displays with ${NAME[screen.to]}`;
  if (screen.state === "paused") return "Screen sharing paused";
  return "Screen off";
}

export function micSharingLine(mic: MicStatus): string {
  if (mic.state === "live") return `Mic live · ${NAME[mic.to]}`;
  if (mic.state === "muted") return "Mic muted";
  return "Mic off";
}
