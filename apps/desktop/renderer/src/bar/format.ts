import type { BridgeState, CostStatus, MediaNotice, MemoryStatus } from "../../../shared/ipc";
import { formatUsd } from "../../../shared/pricing";

export const STATUS: Record<BridgeState, string> = {
  idle: "Worker not connected",
  starting: "Starting session…",
  listening: "Listening",
  working: "Working…",
  error: "Session stopped",
};

export function memoryLine(memory: MemoryStatus): string {
  const saved = `${memory.count} ${memory.count === 1 ? "memory" : "memories"} saved`;
  if (!memory.enabled) return memory.count > 0 ? `Memory is off · ${saved}` : "Memory is off";
  return memory.count > 0 ? saved : "No memories saved yet";
}

export function formatMediaNotice(notice: MediaNotice): string {
  const count = Number.isFinite(notice.count) && notice.count >= 0 ? Math.trunc(notice.count) : 0;
  switch (notice.event) {
    case "reconnecting":
      return "Reconnecting live session…";
    case "reconnected":
      return "Live session reconnected.";
    case "audio_dropped":
      return `Dropped ${count} audio chunk${count === 1 ? "" : "s"}`;
    case "frame_dropped":
      return `Dropped ${count} screen frame${count === 1 ? "" : "s"}`;
    case "discontinuity":
      return notice.reason === "mute"
        ? "Audio cleared on mute."
        : notice.reason === "pause"
          ? "Frames cleared on pause."
          : notice.reason === "reconnect"
            ? "Media stream reset after reconnect."
            : "Media stream reset.";
    default:
      return "";
  }
}

/** Show the limitations of the estimate, even when a session has missing usage. */
export function formatCost(cost: CostStatus): string {
  const limit =
    cost.limitUsd === null
      ? ""
      : ` · estimate limit ${formatUsd(cost.limitUsd)} (not a billing cap)`;
  if (cost.tracking === "unavailable" || cost.estimatedUsd === null)
    return `Cost estimate not available: missing usage reports. Charges may continue.${limit}`;
  return `Estimated cost ${formatUsd(cost.estimatedUsd)}${limit} · reference rates checked ${cost.ratesCheckedOn} (not verified for this model)`;
}
