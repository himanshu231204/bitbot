import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import type { ReviewView } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";

const RISK: Record<string, string> = {
  send: "This sends something.",
  publish: "This publishes something.",
  purchase: "This may spend money.",
  delete: "This deletes something.",
  overwrite: "This overwrites something.",
  run_command: "This can run commands.",
};

/**
 * One action that waits for the user (#39). Main decides: it owns the
 * countdown, ignores an early Approve, and does nothing when time runs out.
 */
export function ReviewCard({ review }: { review: ReviewView }) {
  const [ready, setReady] = useState(review.approveInMs <= 0);
  const [left, setLeft] = useState(review.closesInMs);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), review.approveInMs);
    return () => clearTimeout(timer);
  }, [review.approveInMs]);

  useEffect(() => {
    const end = performance.now() + review.closesInMs;
    const tick = () => setLeft(Math.max(0, end - performance.now()));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [review.closesInMs]);

  const answer = (approve: boolean) =>
    void window.bitbot
      .answerReview(review.id, review.digest, approve)
      .then((taken) => {
        if (!taken) setProblem("That answer came too late or too early, so nothing was approved.");
      })
      .catch(() => setProblem("The answer could not be sent, so nothing was approved."));

  return (
    <section
      id="review"
      aria-labelledby="review-summary"
      className="space-y-2 rounded-md border border-primary p-3 text-sm"
    >
      <div role="alert" className="flex items-start gap-2">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0">
          <h2 id="review-summary" className="font-semibold break-words">
            {review.summary}
          </h2>
          <p className="text-muted-foreground">
            {RISK[review.risk] ?? "BitBot is not sure what this does."} Going to{" "}
            <span className="break-words text-foreground">{review.destination}</span>.
          </p>
          {review.warning && <p className="font-medium text-destructive">{review.warning}</p>}
        </div>
      </div>
      <dl
        id="review-content"
        tabIndex={0}
        aria-label="Exact content"
        className="max-h-48 space-y-1 overflow-y-auto rounded-md bg-secondary p-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {review.content.map(({ label, value }, i) => (
          <div key={i}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="break-words whitespace-pre-wrap">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <Button id="review-approve" size="sm" disabled={!ready} onClick={() => answer(true)}>
          Approve
        </Button>
        <Button id="review-cancel" size="sm" variant="outline" onClick={() => answer(false)}>
          Cancel
        </Button>
        {!review.held && (
          <Button
            id="review-hold"
            size="sm"
            variant="ghost"
            onClick={() =>
              void window.bitbot
                .holdReview(review.id)
                .catch(() => setProblem("The countdown could not be paused."))
            }
          >
            Keep reading
          </Button>
        )}
        {/* Not announced: a number that changes every second would talk over the content. */}
        <p aria-hidden className="ml-auto text-xs text-muted-foreground">
          Cancels in {Math.ceil(left / 1000)} s
        </p>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {problem || "Nothing happens unless you approve."}
      </p>
    </section>
  );
}
