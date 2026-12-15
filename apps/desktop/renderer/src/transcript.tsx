/**
 * Live transcript of user and BitBot lines (issue #14).
 *
 * Partial (non-final) lines are shown dimmed and hidden from screen readers;
 * only final lines are announced, through a polite live region holding the
 * latest final line. Clearing the event list clears the transcript (a new
 * session starts fresh).
 */

import { useEffect, useRef } from "react";
import type { TranscriptEvent } from "../../shared/ipc";

/** The bar keeps only the newest lines; older ones are dropped. */
export const MAX_TRANSCRIPT_LINES = 50;

/**
 * Adds one transcript event. A partial is still open until its final arrives,
 * so a later event for the same task and role replaces it in place instead of
 * adding another line.
 */
export function addTranscriptEvent(
  events: TranscriptEvent[],
  event: TranscriptEvent,
): TranscriptEvent[] {
  let open = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.taskId === event.taskId && e.role === event.role) {
      if (!e.final) open = i;
      break;
    }
  }
  const next =
    open === -1
      ? [...events, event]
      : [...events.slice(0, open), ...events.slice(open + 1), event];
  return next.length > MAX_TRANSCRIPT_LINES ? next.slice(-MAX_TRANSCRIPT_LINES) : next;
}

export function Transcript({ events }: { events: TranscriptEvent[] }) {
  const region = useRef<HTMLDivElement>(null);
  const final = events.filter((e) => e.final);
  const latestFinal = final[final.length - 1];

  // Keep the newest line in view.
  useEffect(() => {
    const el = region.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events]);

  return (
    <div
      ref={region}
      role="region"
      aria-label="Transcript"
      className="transcript max-h-24 shrink-0 overflow-y-auto text-sm"
    >
      {events.map((event, index) => (
        <p
          key={index}
          data-role={event.role}
          data-final={String(event.final)}
          aria-hidden={!event.final}
          className={event.final ? "" : "transcript__partial"}
        >
          {event.role === "user" ? "You: " : "BitBot: "}
          {event.text}
        </p>
      ))}
      {latestFinal && (
        <span role="status" aria-live="polite" className="sr-only">
          {latestFinal.text}
        </span>
      )}
    </div>
  );
}
