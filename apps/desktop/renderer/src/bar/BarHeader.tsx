import type { RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { MicStatus, ScreenStatus } from "../../../shared/ipc";
import { micSharingLine, screenSharingLine } from "../../../shared/sharing";
import { Button } from "@/components/ui/button";
import logo from "../../../../../assets/icons/bitbot-64.png";

/** The logo, session status and expand button, then what the mic and screen are sharing. */
export function BarHeader(props: {
  status: string;
  isExpanded: boolean;
  showKeyForm: boolean;
  dryRun: boolean;
  expandButton: RefObject<HTMLButtonElement | null>;
  onToggleExpanded: () => void;
  screenStatus: ScreenStatus;
  mic: MicStatus;
}) {
  const { status, isExpanded, showKeyForm, dryRun, expandButton, screenStatus, mic } = props;
  return (
    <>
      <header className="flex shrink-0 items-center gap-3">
        <img
          src={logo}
          alt=""
          width={isExpanded ? 32 : 24}
          height={isExpanded ? 32 : 24}
          className={isExpanded ? "size-8 shrink-0" : "size-6 shrink-0"}
        />
        <h1 className="text-base font-semibold">BitBot</h1>
        {dryRun && (
          <span
            id="dry-run-badge"
            title="BitBot shows what it would do and changes nothing"
            className="rounded-full border border-primary px-2 text-xs text-primary"
          >
            Dry run
          </span>
        )}
        <p
          id="status"
          role="status"
          aria-live="polite"
          className="ml-auto truncate text-sm text-muted-foreground"
        >
          {status}
        </p>
        <Button
          ref={expandButton}
          id="bar-expand"
          size="sm"
          variant="ghost"
          aria-label={isExpanded ? "Collapse BitBot" : "Expand BitBot"}
          aria-expanded={isExpanded}
          aria-controls="bar-details"
          disabled={showKeyForm}
          onClick={props.onToggleExpanded}
        >
          {isExpanded ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <p
          id="screen-status"
          role="status"
          className={screenStatus.state === "active" ? "text-primary" : "text-muted-foreground"}
        >
          {screenSharingLine(screenStatus)}
        </p>
        <p
          id="mic-status"
          role="status"
          className={mic.state === "live" ? "text-primary" : "text-muted-foreground"}
        >
          {micSharingLine(mic)}
        </p>
      </div>
    </>
  );
}
