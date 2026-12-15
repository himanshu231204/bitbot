/**
 * Live transcript of user and BitBot lines (issue #14).
 *
 * Partial (non-final) lines are shown dimmed and hidden from screen readers;
 * only final lines are announced, through a polite live region holding the
 * latest final line. Clearing the event list clears the transcript (a new
 * session starts fresh).
 */

import type { TranscriptEvent } from "../../shared/ipc";

export function Transcript({ events }: { events: TranscriptEvent[] }) {
  const final = events.filter((e) => e.final);
  const latestFinal = final[final.length - 1];

  return (
    <div role="region" aria-label="Transcript" className="transcript">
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
