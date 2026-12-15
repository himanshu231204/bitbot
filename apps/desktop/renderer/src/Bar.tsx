import { useEffect, useState, type FormEvent } from "react";
import { Mic, Play, Power, Send, Square } from "lucide-react";
import {
  MAX_TEXT_LENGTH,
  type BitBotApi,
  type BridgeState,
  type ScreenSharing,
} from "../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import logo from "../../../../assets/icons/bitbot-64.png";

declare global {
  interface Window {
    bitbot: BitBotApi;
  }
}

const STATUS: Record<BridgeState, string> = {
  idle: "Worker not connected",
  starting: "Starting session…",
  listening: "Listening",
  working: "Working…",
  error: "Session stopped",
};

/**
 * The BitBot bar (docs/m1/ui-spec.md). Start, Stop and typed requests go
 * through the worker bridge (#9). The full transcript view and mute arrive
 * with #14 and #12.
 */
export function Bar() {
  const [state, setState] = useState<BridgeState>("idle");
  const [sharing, setSharing] = useState<ScreenSharing>(null);
  const [notice, setNotice] = useState("");
  const [lastLine, setLastLine] = useState("");
  const [text, setText] = useState("");
  const [about, setAbout] = useState("");
  const [bridgeOk, setBridgeOk] = useState(true);

  useEffect(() => {
    let sharingUpdated = false;
    window.bitbot
      .appInfo()
      .then((info) =>
        setAbout(`BitBot ${info.version} · Electron ${info.electron} · ${info.platform}`),
      )
      .catch(() => setBridgeOk(false));
    const offs = [
      window.bitbot.onState((s) => {
        setState(s);
        if (s === "starting") setNotice("");
      }),
      window.bitbot.onScreenSharing((value) => {
        sharingUpdated = true;
        setSharing(value);
      }),
      window.bitbot.onTranscript((e) => {
        if (e.role === "model" && e.final) setLastLine(e.text);
      }),
      window.bitbot.onSpeech((e) => setLastLine(e.text)),
      window.bitbot.onDiagram((e) =>
        setNotice(
          `Diagram ready: ${e.diagram.nodes.length} boxes, ${e.diagram.edges.length} arrows`,
        ),
      ),
      window.bitbot.onError((e) => setNotice(e.message)),
    ];
    // After a page reload the worker may still be running; ask main where it stands.
    window.bitbot
      .sessionState()
      .then(setState)
      .catch(() => {});
    window.bitbot
      .screenSharing()
      .then((value) => {
        if (!sharingUpdated) setSharing(value);
      })
      .catch(() => {});
    return () => {
      sharingUpdated = true;
      offs.forEach((off) => off());
    };
  }, []);

  const running = state === "listening" || state === "working";
  const inSession = running || state === "starting";
  const status = bridgeOk ? STATUS[state] : "Bridge unavailable";

  const toggleSession = () => {
    const ending = inSession;
    (ending ? window.bitbot.endSession() : window.bitbot.startSession()).catch(() =>
      setNotice(ending ? "The session could not be ended." : "The session could not be started."),
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const submitted = text;
    const request = submitted.trim();
    if (!request) return;
    window.bitbot
      .sendText(request)
      .then((ok) => {
        if (ok) {
          // Keep anything typed while the request was on its way.
          setText((current) => (current === submitted ? "" : current));
          setLastLine("");
          setNotice("");
        } else {
          setNotice("The request was not sent. Start a session, then try again.");
        }
      })
      .catch(() => setNotice("The request could not be sent."));
  };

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

      {sharing && (
        <p role="status" className="text-sm text-primary">
          {sharing === "gemini"
            ? "Sharing all displays with Gemini"
            : "Sharing all displays with the local test worker"}
        </p>
      )}

      <div role="toolbar" aria-label="Session controls" className="flex gap-2">
        <Button id="session" size="sm" onClick={toggleSession}>
          {inSession ? <Power /> : <Play />}
          {inSession ? "End session" : "Start session"}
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
          disabled={state !== "working"}
          title="Stop the current task"
          onClick={() => void window.bitbot.stopTask()}
        >
          <Square /> Stop
        </Button>
      </div>

      <form id="ask" autoComplete="off" className="flex gap-2" onSubmit={submit}>
        <label className="sr-only" htmlFor="ask-text">
          Type a request
        </label>
        <Input
          id="ask-text"
          placeholder={running ? "Type a request" : "Start a session to type a request"}
          maxLength={MAX_TEXT_LENGTH}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={!running}
        />
        <Button
          type="submit"
          size="icon"
          variant="secondary"
          aria-label="Send"
          disabled={!running || !text.trim()}
        >
          <Send />
        </Button>
      </form>

      <p id="reply" aria-live="polite" className="min-h-5 truncate text-sm">
        {lastLine}
      </p>
      <p id="notice" role="alert" className="min-h-4 truncate text-xs text-muted-foreground">
        {notice}
      </p>

      <footer id="about" className="mt-auto text-xs text-muted-foreground">
        {about}
      </footer>
    </main>
  );
}
