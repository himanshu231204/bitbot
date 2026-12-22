import { useEffect, useState, type FormEvent } from "react";
import type { SessionChoiceStatus, SessionKind } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const SESSIONS: { kind: SessionKind; label: string; about: string }[] = [
  {
    kind: "fake",
    label: "Demo (fake)",
    about: "Scripted answers, no AI. Nothing leaves this computer.",
  },
  {
    kind: "gemini_live",
    label: "Gemini Live",
    about: "Sends your requests, and what you choose to share, to Google. Needs an API key.",
  },
  {
    kind: "ollama",
    label: "Offline (Ollama)",
    about:
      "A model in Ollama answers typed requests. Everything stays on this computer. No API key.",
  },
];

/** Which session the next Start uses. Main saves and checks the choice. */
export function SessionPicker(props: { inSession: boolean; onChanged: () => void }) {
  const [status, setStatus] = useState<SessionChoiceStatus | null>(null);
  const [model, setModel] = useState("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    window.bitbot
      .sessionChoice()
      .then((value) => {
        setStatus(value);
        setModel(value.ollamaModel);
      })
      .catch(() => setProblem("The session choice could not be read."));
  }, []);

  if (!status) return problem ? <p role="alert">{problem}</p> : null;

  const choose = (kind: SessionKind, ollamaModel?: string) => {
    window.bitbot
      .setSessionChoice(kind, ollamaModel)
      .then((result) => {
        if (!result.ok) return setProblem(result.reason);
        setProblem("");
        setStatus(result.status);
        setModel(result.status.ollamaModel);
        props.onChanged();
      })
      .catch(() => setProblem("The session could not be changed."));
  };
  const saveModel = (event: FormEvent) => {
    event.preventDefault();
    choose("ollama", model.trim());
  };

  return (
    <div id="session-picker" className="flex flex-col gap-1 text-sm">
      <label className="flex items-center gap-2">
        Session
        <select
          className="rounded-md border border-input bg-card px-2 py-1"
          value={status.selected}
          disabled={status.locked}
          onChange={(e) => choose(e.target.value as SessionKind)}
        >
          {SESSIONS.map((s) => (
            <option key={s.kind} value={s.kind}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {status.selected === "ollama" && (
        <form className="flex gap-2" autoComplete="off" onSubmit={saveModel}>
          <Input
            aria-label="Ollama model"
            spellCheck={false}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!model.trim()}>
            Use model
          </Button>
        </form>
      )}
      <p className="text-xs text-muted-foreground">
        {SESSIONS.find((s) => s.kind === status.selected)?.about}
        {status.locked && " Set by the BITBOT_SESSION environment variable."}
        {props.inSession && " A change applies to the next session."}
      </p>
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
