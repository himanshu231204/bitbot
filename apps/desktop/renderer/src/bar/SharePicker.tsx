import { useEffect, useState } from "react";
import type { ShareableWindow, WindowShareStatus } from "../../../shared/ipc";

/** Choose what the next session shares: the whole desktop or one window. Main still asks for consent. */
export function SharePicker({ inSession }: { inSession: boolean }) {
  const [share, setShare] = useState<WindowShareStatus>({ available: false, chosen: null });
  const [windows, setWindows] = useState<ShareableWindow[]>([]);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    window.bitbot
      .windowShare()
      .then(setShare)
      .catch(() => {});
  }, []);
  if (!share.available) return null;

  const { chosen } = share;
  const options =
    chosen && !windows.some(({ id }) => id === chosen.id) ? [chosen, ...windows] : windows;
  const refresh = () =>
    void window.bitbot
      .shareableWindows()
      .then(setWindows)
      .catch(() => setProblem("The open windows could not be listed."));
  const choose = (id: string) =>
    void window.bitbot
      .chooseWindow(id || null)
      .then((status) => {
        setShare(status);
        setProblem(
          (status.chosen?.id ?? "") === id ? "" : "That window is not open any more. Choose again.",
        );
      })
      .catch(() => setProblem("The window could not be chosen."));

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor="share-target">Share</label>
      <select
        id="share-target"
        disabled={inSession}
        title={
          inSession ? "End the session to change this" : "What the next session shares with BitBot"
        }
        value={chosen?.id ?? ""}
        onFocus={refresh}
        onChange={(event) => choose(event.target.value)}
        className="h-8 max-w-80 rounded-md border border-input bg-card px-2 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
      >
        <option value="">Whole desktop</option>
        {options.map(({ id, title }) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
      <p role="status" className="text-muted-foreground">
        {problem}
      </p>
    </div>
  );
}
