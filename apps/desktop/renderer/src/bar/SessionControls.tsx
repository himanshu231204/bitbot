import { Mic, MicOff, MonitorOff, Pause, Play, Power, Square } from "lucide-react";
import type { BridgeState, MicStatus, ScreenStatus } from "../../../shared/ipc";
import { pausedByUser } from "../../../shared/sharing";
import { Button } from "@/components/ui/button";

/** Start/End, Pause sharing, Mute and Stop: always visible, even in the compact bar. */
export function SessionControls(props: {
  state: BridgeState;
  inSession: boolean;
  speaking: boolean;
  screenStatus: ScreenStatus;
  /** Sharing is off until the user gives control back, and only Resume control does that. */
  takenOver: boolean;
  mic: MicStatus;
  onToggleSession: () => void;
  onToggleScreenPause: () => void;
  onToggleMute: () => void;
}) {
  const { state, inSession, speaking, screenStatus, takenOver, mic } = props;
  const screenOff = screenStatus.state === "off";
  const screenPaused = pausedByUser(screenStatus);
  return (
    <div role="toolbar" aria-label="Session controls" className="flex shrink-0 flex-wrap gap-2">
      <Button id="session" size="sm" onClick={props.onToggleSession}>
        {inSession ? <Power /> : <Play />}
        {inSession ? "End session" : "Start session"}
      </Button>
      <Button
        id="share"
        size="sm"
        variant="outline"
        aria-pressed={screenPaused}
        disabled={screenOff || takenOver}
        title={
          screenOff
            ? "Screen sharing is off"
            : takenOver
              ? "Press Resume control to share again"
              : screenPaused
                ? "Resume screen sharing"
                : "Pause screen sharing"
        }
        onClick={props.onToggleScreenPause}
      >
        {screenOff ? <MonitorOff /> : screenPaused ? <Play /> : <Pause />}
        {screenOff ? "Screen off" : screenPaused ? "Resume sharing" : "Pause sharing"}
      </Button>
      <Button
        id="mute"
        size="sm"
        variant="outline"
        aria-pressed={mic.state === "muted"}
        disabled={mic.state === "off"}
        title={mic.state === "muted" ? "Unmute the microphone" : "Mute the microphone"}
        onClick={props.onToggleMute}
      >
        {mic.state === "muted" ? <MicOff /> : <Mic />}
        {inSession && mic.state === "off" ? "Mic off" : "Mute"}
      </Button>
      <Button
        id="stop"
        size="sm"
        variant="destructive"
        disabled={state !== "working" && !speaking}
        title="Stop the current task and silence BitBot"
        onClick={() => void window.bitbot.stopTask()}
      >
        <Square /> Stop
      </Button>
    </div>
  );
}
