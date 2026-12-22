import { useState } from "react";
import { ScrollText } from "lucide-react";
import type { ActionLogEntry } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";

const KIND: Record<string, string> = {
  click_element: "Click",
  desktop_input: "Keyboard or control input",
  desktop_action: "Desktop action",
  browser_navigate: "Open web page",
  browser_action: "Browser action",
  open_app: "Open app",
  edit_file: "Edit file",
  connector_tool: "Connected service",
};
const OUTCOME: Record<string, string> = {
  verified: "Done",
  not_verified: "Done, not confirmed",
  blocked: "Not allowed",
  cancelled: "Stopped",
  failed: "Failed",
  declined: "You said no",
  paused: "You had control",
  dry_run: "Dry run, not done",
};

export function logLine(entry: ActionLogEntry): string {
  const what = KIND[entry.kind] ?? entry.kind;
  const target = entry.element ? ` "${entry.element}"` : "";
  const where = entry.app ? ` in ${entry.app}` : "";
  const size = entry.textLength === undefined ? "" : `, ${entry.textLength} characters`;
  return `${what}${target}${where}${size}`;
}

/** What BitBot did on this computer (#99). Main keeps it; nothing here is sent anywhere. */
export function ActionLogPanel() {
  const [entries, setEntries] = useState<ActionLogEntry[] | null>(null);
  const [status, setStatus] = useState("");
  const load = () =>
    void window.bitbot
      .actionLog()
      .then((list) => {
        setEntries(list);
        setStatus(list.length ? "" : "No actions yet.");
      })
      .catch(() => setStatus("The action log could not be read."));
  const clear = () =>
    void window.bitbot
      .clearActionLog()
      .then((cleared) => {
        if (cleared) setEntries([]);
        setStatus(cleared ? "The action log is empty." : "The action log could not be cleared.");
      })
      .catch(() => setStatus("The action log could not be cleared."));

  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          id="action-log-toggle"
          size="sm"
          variant="outline"
          aria-expanded={entries !== null}
          aria-controls="action-log"
          onClick={() => (entries ? (setEntries(null), setStatus("")) : load())}
        >
          <ScrollText /> What BitBot did
        </Button>
        {entries !== null && entries.length > 0 && (
          <>
            <Button size="sm" variant="ghost" onClick={load}>
              Refresh
            </Button>
            <Button id="action-log-clear" size="sm" variant="ghost" onClick={clear}>
              Clear
            </Button>
          </>
        )}
        <p role="status" className="text-muted-foreground">
          {status}
        </p>
      </div>
      {entries !== null && (
        <ul id="action-log" className="max-h-48 space-y-1 overflow-y-auto">
          {entries.map((entry, i) => (
            <li key={`${entry.at}-${i}`} className="flex flex-wrap gap-x-2">
              <time dateTime={entry.at} className="text-muted-foreground">
                {new Date(entry.at).toLocaleTimeString()}
              </time>
              <span className="min-w-0 break-words">{logLine(entry)}</span>
              <span className="text-muted-foreground">
                {OUTCOME[entry.reason === "dry_run" ? "dry_run" : entry.outcome] ?? entry.outcome}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
