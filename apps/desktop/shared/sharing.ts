/** The bar's line about what is leaving the machine (docs/m1/ui-spec.md). */

import type { MicDestination, MicStatus, ScreenSharing } from "./ipc";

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
