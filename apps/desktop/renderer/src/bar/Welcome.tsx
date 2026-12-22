import { useState } from "react";
import type { SessionKind } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";

const CHOICES: { kind: SessionKind; button: string; about: string }[] = [
  {
    kind: "fake",
    button: "Try the demo",
    about: "Scripted answers, no AI and no key. Nothing is captured or sent.",
  },
  {
    kind: "gemini_live",
    button: "Use Gemini Live",
    about:
      "Talk with a live model. Your voice, your requests and the screen you choose to share go to Google with your own API key. BitBot asks before every session.",
  },
  {
    kind: "ollama",
    button: "Stay offline",
    about:
      "A model in Ollama answers typed requests, and everything stays on this computer. Install and start Ollama first.",
  },
];

/** The first run: what each session is and where data goes, before anything starts. */
export function Welcome(props: { onDone: (started: SessionKind | null) => void }) {
  const [problem, setProblem] = useState("");
  const finish = (kind: SessionKind | null) => {
    void window.bitbot.finishWelcome().catch(() => {});
    props.onDone(kind);
  };
  const choose = (kind: SessionKind) =>
    void window.bitbot
      .setSessionChoice(kind)
      .then((result) => (result.ok ? finish(kind) : setProblem(result.reason)))
      .catch(() => setProblem("The session could not be chosen."));
  return (
    <section
      id="welcome"
      aria-labelledby="welcome-title"
      className="space-y-3 rounded-md border border-primary p-3 text-sm"
    >
      <h2 id="welcome-title" className="text-base font-semibold">
        How do you want to start?
      </h2>
      <ul className="space-y-3">
        {CHOICES.map(({ kind, button, about }) => (
          <li key={kind} className="space-y-1">
            <Button
              size="sm"
              variant={kind === "fake" ? "default" : "outline"}
              onClick={() => choose(kind)}
            >
              {button}
            </Button>
            <p className="text-muted-foreground">{about}</p>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Dry run is on: BitBot shows what it would do on your computer and changes nothing until you
        turn it off.
      </p>
      {problem && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      <Button size="sm" variant="ghost" onClick={() => finish(null)}>
        Not now
      </Button>
    </section>
  );
}
