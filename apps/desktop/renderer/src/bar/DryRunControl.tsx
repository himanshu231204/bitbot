import { useState } from "react";

/** Dry run: BitBot shows what it would do and changes nothing. Main keeps and enforces it. */
export function DryRunControl({ on }: { on: boolean }) {
  const [problem, setProblem] = useState("");
  const change = (next: boolean) =>
    void window.bitbot
      .setDryRun(next)
      .then((saved) => setProblem(saved ? "" : "Dry run could not be changed."))
      .catch(() => setProblem("Dry run could not be changed."));
  return (
    <div className="space-y-1 text-sm">
      <label className="flex items-center gap-2">
        <input
          id="dry-run"
          type="checkbox"
          checked={on}
          onChange={(event) => change(event.target.checked)}
          className="size-4 accent-primary"
        />
        Dry run
      </label>
      <p className="text-xs text-muted-foreground">
        {on
          ? "BitBot shows what it would click, type, open or send, and does none of it."
          : "BitBot can act where you allowed it. It still asks before anything risky."}
      </p>
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
