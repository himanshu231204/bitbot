/** The bar's line about what is leaving the machine (docs/m1/ui-spec.md). */

import type { MicDestination, MicStatus, ScreenStatus } from "./ipc";

const NAME: Record<MicDestination, string> = {
  gemini: "Gemini",
  ollama: "Ollama on this computer",
  local: "the local test worker",
};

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
