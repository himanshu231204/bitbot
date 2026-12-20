import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Brain,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Mic,
  MicOff,
  MonitorOff,
  Pause,
  Play,
  Power,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import {
  MAX_TEXT_LENGTH,
  type ApiKeyStatus,
  type BitBotApi,
  type BridgeState,
  type CostStatus,
  type DiagramEvent,
  type MediaNotice,
  type MemoryStatus,
  type MicStatus,
  type ScreenStatus,
  type TranscriptEvent,
} from "../../shared/ipc";
import { formatUsd } from "../../shared/pricing";
import { micSharingLine, screenSharingLine } from "../../shared/sharing";
import { startCapture } from "./mic/capture";
import { startPlayback } from "./speech/playback";
import { addTranscriptEvent, Transcript } from "./transcript";
import { DiagramCanvas } from "./canvas/DiagramCanvas";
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

function memoryLine(memory: MemoryStatus): string {
  const saved = `${memory.count} ${memory.count === 1 ? "memory" : "memories"} saved`;
  if (!memory.enabled) return memory.count > 0 ? `Memory is off · ${saved}` : "Memory is off";
  return memory.count > 0 ? saved : "No memories saved yet";
}

function formatMediaNotice(notice: MediaNotice): string {
  const count = Number.isFinite(notice.count) && notice.count >= 0 ? Math.trunc(notice.count) : 0;
  switch (notice.event) {
    case "reconnecting":
      return "Reconnecting live session…";
    case "reconnected":
      return "Live session reconnected.";
    case "audio_dropped":
      return `Dropped ${count} audio chunk${count === 1 ? "" : "s"}`;
    case "frame_dropped":
      return `Dropped ${count} screen frame${count === 1 ? "" : "s"}`;
    case "discontinuity":
      return notice.reason === "mute"
        ? "Audio cleared on mute."
        : notice.reason === "pause"
          ? "Frames cleared on pause."
          : notice.reason === "reconnect"
            ? "Media stream reset after reconnect."
            : "Media stream reset.";
    default:
      return "";
  }
}

/**
 * The BitBot bar (docs/m1/ui-spec.md). Start, Stop and typed requests go
 * through the worker bridge (#9). The full transcript view arrives with #14.
 */
/** Show the limitations of the estimate, even when a session has missing usage. */
function formatCost(cost: CostStatus): string {
  const limit =
    cost.limitUsd === null
      ? ""
      : ` · estimate limit ${formatUsd(cost.limitUsd)} (not a billing cap)`;
  if (cost.tracking === "unavailable" || cost.estimatedUsd === null)
    return `Cost estimate not available: missing usage reports. Charges may continue.${limit}`;
  return `Estimated cost ${formatUsd(cost.estimatedUsd)}${limit} · reference rates checked ${cost.ratesCheckedOn} (not verified for this model)`;
}

export function Bar() {
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<BridgeState>("idle");
  const [screenStatus, setScreenStatus] = useState<ScreenStatus>({ state: "off", to: "local" });
  const [notice, setNotice] = useState("");
  const [cost, setCost] = useState<CostStatus | null>(null);
  const [lastLine, setLastLine] = useState("");
  const [text, setText] = useState("");
  const [transcriptEvents, setTranscriptEvents] = useState<TranscriptEvent[]>([]);
  // The diagram on the canvas, and a count that gives each new one a fresh canvas.
  const [diagram, setDiagram] = useState<{ event: DiagramEvent; version: number } | null>(null);
  const [about, setAbout] = useState("");
  const [bridgeOk, setBridgeOk] = useState(true);
  const [mic, setMic] = useState<MicStatus>({ state: "off", to: "local" });
  const [memory, setMemory] = useState<MemoryStatus>({ enabled: false, count: 0 });
  // True while queued speech is still playing, which can outlast the task.
  const [speaking, setSpeaking] = useState(false);
  // Read by the audio callback, so Mute takes effect before React re-renders.
  const muted = useRef(false);
  // The key is typed into this field and sent to main; it is never read back.
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus>({ required: false, configured: false });
  const [editingKey, setEditingKey] = useState(false);
  const [keyText, setKeyText] = useState("");
  const [keyProblem, setKeyProblem] = useState("");
  const showKeyForm = keyStatus.required && (!keyStatus.configured || editingKey);
  const isExpanded = expanded || showKeyForm;
  useEffect(() => {
    void window.bitbot
      .setBarView(isExpanded ? "expanded" : "compact")
      .catch(() => setNotice("BitBot could not resize its window."));
  }, [isExpanded]);
  const refreshKeyStatus = () =>
    window.bitbot
      .apiKeyStatus()
      .then(setKeyStatus)
      .catch(() => {});
  const running = state === "listening" || state === "working";
  const inSession = running || state === "starting";

  useEffect(() => {
    let sharingUpdated = false;
    let micUpdated = false;
    window.bitbot
      .appInfo()
      .then((info) =>
        setAbout(`BitBot ${info.version} · Electron ${info.electron} · ${info.platform}`),
      )
      .catch(() => setBridgeOk(false));
    const offs = [
      window.bitbot.onState((s) => {
        setState(s);
        if (s === "starting") {
          setNotice("");
          setTranscriptEvents([]);
          setDiagram(null);
        }
      }),
      window.bitbot.onMicStatus((value) => {
        micUpdated = true;
        muted.current = value.state === "muted";
        setMic(value);
      }),
      window.bitbot.onScreenStatus((value) => {
        sharingUpdated = true;
        setScreenStatus(value);
      }),
      window.bitbot.onMediaNotice((event) => setNotice(formatMediaNotice(event))),
      window.bitbot.onCost(setCost),
      window.bitbot.onTranscript((e) => {
        setTranscriptEvents((current) => addTranscriptEvent(current, e));
        if (e.role === "model" && e.final) setLastLine(e.text);
      }),
      window.bitbot.onSpeech((e) => setLastLine(e.text)),
      // Main sends only diagrams it checked for the active task, so the newest
      // one replaces the canvas. An invalid one never arrives: main reports it
      // as an error instead, and the previous diagram stays.
      window.bitbot.onDiagram((e) => {
        // A diagram already drawn on the desktop must not be covered by the bar.
        if (!e.onDesktop) setExpanded(true);
        setDiagram((current) => ({ event: e, version: (current?.version ?? 0) + 1 }));
        setNotice(
          `Diagram ready: ${e.diagram.nodes.length} boxes, ${e.diagram.edges.length} arrows`,
        );
      }),
      window.bitbot.onError((e) => {
        setNotice(e.message);
        if (e.code === "api_key_missing") void refreshKeyStatus();
      }),
    ];
    window.bitbot
      .memoryStatus()
      .then(setMemory)
      .catch(() => {});
    window.bitbot
      .costStatus()
      .then((value) => setCost((current) => current ?? value))
      .catch(() => {});
    void refreshKeyStatus();
    // After a page reload the worker may still be running; ask main where it stands.
    window.bitbot
      .sessionState()
      .then(setState)
      .catch(() => {});
    window.bitbot
      .screenStatus()
      .then((value) => {
        if (!sharingUpdated) setScreenStatus(value);
      })
      .catch(() => {});
    window.bitbot
      .micStatus()
      .then((value) => {
        if (micUpdated) return;
        muted.current = value.state === "muted";
        setMic(value);
      })
      .catch(() => {});
    return () => {
      sharingUpdated = true;
      micUpdated = true;
      offs.forEach((off) => off());
    };
  }, []);

  const capturing = mic.state !== "off";
  useEffect(() => {
    if (!capturing) return;
    return startCapture(
      (chunk) => {
        if (!muted.current) window.bitbot.sendMicAudio(chunk);
      },
      (reason) => void window.bitbot.micFailed(reason),
    );
  }, [capturing]);

  useEffect(() => {
    if (!inSession) return;
    const playback = startPlayback({
      onFlushed: () => window.bitbot.playbackFlushed(),
    });
    // Main sends no "speech ended" event, so estimate when the queued audio
    // runs out: 24 kHz 16-bit mono is 48 bytes per millisecond.
    let speakingUntil = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = () => {
      clearTimeout(timer);
      speakingUntil = 0;
      setSpeaking(false);
    };
    const off = window.bitbot.onSpeechAudio((event) => {
      if (event.kind === "flush") {
        playback.flush();
        quiet();
      } else if (event.kind === "chunk") {
        playback.push(event.pcm);
        const now = performance.now();
        speakingUntil = Math.max(now, speakingUntil) + event.pcm.byteLength / 48;
        clearTimeout(timer);
        timer = setTimeout(quiet, speakingUntil - now);
        setSpeaking(true);
      }
    });
    return () => {
      off();
      quiet();
      playback.close();
    };
  }, [inSession]);

  // Two Escape presses within one second act as Stop. A single Escape does nothing.
  useEffect(() => {
    let lastEscape: number | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      const now = performance.now();
      if (lastEscape !== null && now - lastEscape <= 1000) {
        lastEscape = null;
        void window.bitbot.stopTask();
      } else {
        lastEscape = now;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const micOff = mic.state === "off";
  const toggleMute = () => {
    // Same rule as the Mute button: nothing to mute without the mic.
    if (micOff) return;
    const next = !muted.current;
    muted.current = next;
    window.bitbot.setMuted(next).catch(() => setNotice("The mic could not be muted."));
  };

  // Ctrl+M mutes/unmutes, but not while typing in the request box.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.code !== "KeyM" && event.key.toLowerCase() !== "m") return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      )
        return;
      event.preventDefault();
      toggleMute();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleMute]);

  const screenOff = screenStatus.state === "off";
  const screenPaused = screenStatus.state === "paused";
  const toggleScreenPause = () => {
    if (screenOff) return;
    const nextPaused = screenStatus.state === "active";
    window.bitbot
      .setScreenPaused(nextPaused)
      .catch(() =>
        setNotice(
          nextPaused
            ? "Screen sharing could not be paused."
            : "Screen sharing could not be resumed.",
        ),
      );
  };

  // Main asks the user to confirm both of these in its own dialog, so the
  // status it returns is the truth: it is unchanged if the user said no.
  const toggleMemory = () => {
    window.bitbot
      .setMemoryEnabled(!memory.enabled)
      .then(setMemory)
      .catch(() => setNotice("The memory setting could not be changed."));
  };
  const forgetMemory = () => {
    const before = memory.count;
    window.bitbot
      .forgetMemory()
      .then((after) => {
        setMemory(after);
        if (before > 0 && after.count === 0) setNotice("Forgot all saved memories.");
      })
      .catch(() => setNotice("The saved memories could not be forgotten."));
  };

  const sessionStatus = speaking && state === "listening" ? "Speaking" : STATUS[state];
  const status = bridgeOk ? sessionStatus : "Bridge unavailable";

  const toggleSession = () => {
    const ending = inSession;
    (ending ? window.bitbot.endSession() : window.bitbot.startSession()).catch(() =>
      setNotice(ending ? "The session could not be ended." : "The session could not be started."),
    );
  };

  const saveKey = (event: FormEvent) => {
    event.preventDefault();
    const typed = keyText;
    window.bitbot
      .setApiKey(typed)
      .then((result) => {
        if (!result.ok) return setKeyProblem(result.reason);
        setKeyText("");
        setKeyProblem("");
        setEditingKey(false);
        setNotice("");
        void refreshKeyStatus();
      })
      .catch(() => setKeyProblem("The key could not be saved."));
  };
  const removeKey = () => {
    window.bitbot
      .removeApiKey()
      .then(() => {
        setKeyText("");
        setKeyProblem("");
        setEditingKey(false);
        return refreshKeyStatus();
      })
      .catch(() => setKeyProblem("The key could not be removed."));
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
    <main aria-label="BitBot" className="flex h-full flex-col gap-2 overflow-y-auto bg-card p-2">
      <div className="sticky top-0 z-10 flex shrink-0 flex-col gap-1 bg-card">
        <header className="flex shrink-0 items-center gap-3">
          <img
            src={logo}
            alt=""
            width={isExpanded ? 32 : 24}
            height={isExpanded ? 32 : 24}
            className={isExpanded ? "size-8 shrink-0" : "size-6 shrink-0"}
          />
          <h1 className="text-base font-semibold">BitBot</h1>
          <p
            id="status"
            role="status"
            aria-live="polite"
            className="ml-auto truncate text-sm text-muted-foreground"
          >
            {status}
          </p>
          <Button
            ref={expandButton}
            id="bar-expand"
            size="sm"
            variant="ghost"
            aria-label={isExpanded ? "Collapse BitBot" : "Expand BitBot"}
            aria-expanded={isExpanded}
            aria-controls="bar-details"
            disabled={showKeyForm}
            onClick={() => {
              setExpanded(!isExpanded);
              expandButton.current?.focus();
            }}
          >
            {isExpanded ? <ChevronUp /> : <ChevronDown />}
          </Button>
        </header>

        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <p
            id="screen-status"
            role="status"
            className={screenStatus.state === "active" ? "text-primary" : "text-muted-foreground"}
          >
            {screenSharingLine(screenStatus)}
          </p>
          <p
            id="mic-status"
            role="status"
            className={mic.state === "live" ? "text-primary" : "text-muted-foreground"}
          >
            {micSharingLine(mic)}
          </p>
        </div>

        <div role="toolbar" aria-label="Session controls" className="flex shrink-0 flex-wrap gap-2">
          <Button id="session" size="sm" onClick={toggleSession}>
            {inSession ? <Power /> : <Play />}
            {inSession ? "End session" : "Start session"}
          </Button>
          <Button
            id="share"
            size="sm"
            variant="outline"
            aria-pressed={screenPaused}
            disabled={screenOff}
            title={
              screenOff
                ? "Screen sharing is off"
                : screenPaused
                  ? "Resume screen sharing"
                  : "Pause screen sharing"
            }
            onClick={toggleScreenPause}
          >
            {screenOff ? <MonitorOff /> : screenPaused ? <Play /> : <Pause />}
            {screenOff ? "Screen off" : screenPaused ? "Resume sharing" : "Pause sharing"}
          </Button>
          <Button
            id="mute"
            size="sm"
            variant="outline"
            aria-pressed={mic.state === "muted"}
            disabled={mic.state === "off"}
            title={mic.state === "muted" ? "Unmute the microphone" : "Mute the microphone"}
            onClick={toggleMute}
          >
            {mic.state === "muted" ? <MicOff /> : <Mic />}
            {inSession && mic.state === "off" ? "Mic off" : "Mute"}
          </Button>
          <Button
            id="stop"
            size="sm"
            variant="destructive"
            disabled={state !== "working" && !speaking}
            title="Stop the current task and silence BitBot"
            onClick={() => void window.bitbot.stopTask()}
          >
            <Square /> Stop
          </Button>
        </div>
      </div>

      <p id="reply" aria-live="polite" className="min-h-5 truncate text-sm">
        {lastLine}
      </p>
      {cost && cost.tracking !== "waiting" && (
        <p id="cost" data-testid="cost" className="text-xs text-muted-foreground">
          {formatCost(cost)}
        </p>
      )}
      <p id="notice" role="alert" className="line-clamp-2 min-h-4 text-xs text-muted-foreground">
        {notice}
      </p>

      <section id="bar-details" hidden={!isExpanded} className="space-y-3">
        {showKeyForm && (
          <form id="api-key" autoComplete="off" className="flex flex-col gap-2" onSubmit={saveKey}>
            <p className="text-sm">
              BitBot needs a Gemini API key. Your spoken and typed requests and the screen you share
              are sent to Google. On the free tier, Google may use that content to improve its
              products. The key is kept in Windows secure storage and is never shown again.
            </p>
            <label className="sr-only" htmlFor="api-key-text">
              Gemini API key
            </label>
            <div className="flex gap-2">
              <Input
                id="api-key-text"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste your Gemini API key"
                value={keyText}
                onChange={(e) => setKeyText(e.target.value)}
              />
              <Button type="submit" size="sm" disabled={!keyText.trim()}>
                Save key
              </Button>
            </div>
            {keyStatus.configured && (
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingKey(false)}
                >
                  Cancel
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={removeKey}>
                  Remove saved key
                </Button>
              </div>
            )}
            <p role="alert" className="min-h-4 text-xs text-destructive">
              {keyProblem}
            </p>
          </form>
        )}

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

        <Transcript events={transcriptEvents} />

        {diagram && <DiagramCanvas key={diagram.version} diagram={diagram.event.diagram} />}

        <div id="memory" className="flex flex-wrap items-center gap-2 text-sm">
          <Button
            id="memory-toggle"
            size="sm"
            variant="outline"
            aria-pressed={memory.enabled}
            title={
              memory.enabled
                ? "Stop saving new memories. Saved ones stay until you forget them."
                : "Save short text notes about your tasks on this computer"
            }
            onClick={toggleMemory}
          >
            <Brain /> Remember conversations
          </Button>
          <Button
            id="memory-forget"
            size="sm"
            variant="outline"
            disabled={memory.count === 0}
            title="Delete every saved memory"
            onClick={forgetMemory}
          >
            <Trash2 /> Forget everything
          </Button>
          <p id="memory-status" role="status" className="text-muted-foreground">
            {memoryLine(memory)}
          </p>
        </div>

        <footer
          id="about"
          className="mt-auto flex items-center gap-2 text-xs text-muted-foreground"
        >
          <span>{about}</span>
          {keyStatus.required && keyStatus.configured && !editingKey && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => setEditingKey(true)}
            >
              <KeyRound /> Replace API key
            </Button>
          )}
        </footer>
      </section>
    </main>
  );
}
