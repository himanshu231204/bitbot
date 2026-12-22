import { useState } from "react";
import { Hand } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The user moved the mouse or typed while BitBot was acting (#38). Only Resume lets it act again. */
export function TakeoverNotice() {
  const [problem, setProblem] = useState("");
  return (
    <section
      id="takeover"
      aria-label="You have control"
      className="flex flex-wrap items-center gap-2 rounded-md border border-primary p-2 text-sm"
    >
      <Hand aria-hidden className="size-4 text-primary" />
      <p className="min-w-0 flex-1">
        {problem || "You used the mouse or keyboard, so BitBot stopped. The screen is not shared."}
      </p>
      <Button
        id="resume-control"
        size="sm"
        onClick={() =>
          void window.bitbot
            .resumeControl()
            .catch(() => setProblem("BitBot could not resume. End the session and start again."))
        }
      >
        Resume control
      </Button>
    </section>
  );
}
