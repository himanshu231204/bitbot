import { useEffect, useState } from "react";
import { POINTER_SPEEDS, type PointerSpeedChoice } from "../../../shared/ipc";

const NAMES: Record<PointerSpeedChoice, string> = {
  deliberate: "Deliberate",
  balanced: "Balanced",
  fast: "Fast",
};

/** How fast BitBot's pointer moves (#37). Main checks and saves it. */
export function PointerSpeedPicker() {
  const [speed, setSpeed] = useState<PointerSpeedChoice>("balanced");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    window.bitbot
      .pointerSpeed()
      .then(setSpeed)
      .catch(() => {});
  }, []);
  const choose = (next: PointerSpeedChoice) =>
    void window.bitbot
      .setPointerSpeed(next)
      .then((saved) => {
        if (saved) setSpeed(next);
        setProblem(saved ? "" : "The pointer speed could not be saved.");
      })
      .catch(() => setProblem("The pointer speed could not be saved."));
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor="pointer-speed">Pointer speed</label>
      <select
        id="pointer-speed"
        value={speed}
        onChange={(event) => choose(event.target.value as PointerSpeedChoice)}
        className="h-8 rounded-md border border-input bg-card px-2 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {POINTER_SPEEDS.map((value) => (
          <option key={value} value={value}>
            {NAMES[value]}
          </option>
        ))}
      </select>
      <p role="status" className="text-muted-foreground">
        {problem}
      </p>
    </div>
  );
}
