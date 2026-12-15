import { useEffect, useState } from "react";
import { Mic, Play, Send, Square } from "lucide-react";
import type { BitBotApi } from "../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import logo from "../../../../assets/icons/bitbot-64.png";

declare global {
  interface Window {
    bitbot: BitBotApi;
  }
}

/**
 * The BitBot bar (docs/m1/ui-spec.md). Controls stay disabled until the
 * worker bridge (#9), mic capture (#12) and Stop wiring land.
 */
export function Bar() {
  const [status, setStatus] = useState("Starting…");
  const [about, setAbout] = useState("");

  useEffect(() => {
    window.bitbot
      .appInfo()
      .then((info) => {
        setAbout(`BitBot ${info.version} · Electron ${info.electron} · ${info.platform}`);
        setStatus("Worker not connected");
      })
      .catch(() => setStatus("Bridge unavailable"));
  }, []);

  return (
    <main aria-label="BitBot" className="flex h-full flex-col gap-3 bg-card p-4">
      <header className="flex items-center gap-3">
        <img src={logo} alt="" width={32} height={32} className="size-8" />
        <h1 className="text-base font-semibold">BitBot</h1>
        <p
          id="status"
          role="status"
          aria-live="polite"
          className="ml-auto truncate text-sm text-muted-foreground"
        >
          {status}
        </p>
      </header>

      <div role="toolbar" aria-label="Session controls" className="flex gap-2">
        <Button id="session" size="sm" disabled title="Arrives with the worker bridge (#9)">
          <Play /> Start session
        </Button>
        <Button
          id="mute"
          size="sm"
          variant="outline"
          aria-pressed={false}
          disabled
          title="Arrives with mic capture (#12)"
        >
          <Mic /> Mute
        </Button>
        <Button
          id="stop"
          size="sm"
          variant="destructive"
          disabled
          title="Stop the current task (Esc twice)"
        >
          <Square /> Stop
        </Button>
      </div>

      <form id="ask" autoComplete="off" className="flex gap-2" onSubmit={(e) => e.preventDefault()}>
        <label className="sr-only" htmlFor="ask-text">
          Type a request
        </label>
        <Input
          id="ask-text"
          placeholder="Type a request, or speak once a session is running"
          disabled
        />
        <Button type="submit" size="icon" variant="secondary" aria-label="Send" disabled>
          <Send />
        </Button>
      </form>

      <footer id="about" className="mt-auto text-xs text-muted-foreground">
        {about}
      </footer>
    </main>
  );
}
