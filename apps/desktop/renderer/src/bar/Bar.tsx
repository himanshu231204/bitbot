import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import type {
  ApiKeyStatus,
  BitBotApi,
  BridgeState,
  ControlStatus,
  CostStatus,
  DiagramEvent,
  MemoryStatus,
  MicStatus,
  ScreenStatus,
  TranscriptEvent,
} from "../../../shared/ipc";
import { pausedByUser } from "../../../shared/sharing";
import { addTranscriptEvent, Transcript } from "../transcript";
import { DiagramCanvas } from "../canvas/DiagramCanvas";
import { Button } from "@/components/ui/button";
import { ActionLogPanel } from "./ActionLogPanel";
import { ApiKeyForm } from "./ApiKeyForm";
import { AskForm } from "./AskForm";
import { BarHeader } from "./BarHeader";
import { ConnectorControls } from "./ConnectorControls";
import { formatCost, formatMediaNotice, STATUS } from "./format";
import { useDoubleEscapeStop, useMicCapture, useMuteShortcut, useSpeechPlayback } from "./hooks";
import { DryRunControl } from "./DryRunControl";
import { MemoryControls } from "./MemoryControls";
import { PointerSpeedPicker } from "./PointerSpeedPicker";
import { PrivacyControls } from "./PrivacyControls";
import { ReviewCard } from "./ReviewCard";
import { SessionControls } from "./SessionControls";
import { SharePicker } from "./SharePicker";
import { SessionPicker } from "./SessionPicker";
import { TakeoverNotice } from "./TakeoverNotice";
import { Welcome } from "./Welcome";

declare global {
  interface Window {
    bitbot: BitBotApi;
  }
}

/**
 * The BitBot bar (docs/m1/ui-spec.md). Start, Stop and typed requests go
 * through the worker bridge (#9). The full transcript view arrives with #14.
 */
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
  // An action that waits for the user's answer, and whether the user took over.
  const [control, setControl] = useState<ControlStatus>({
    review: null,
    takenOver: false,
    dryRun: true,
  });
  const [welcome, setWelcome] = useState(false);
  const [welcomed, setWelcomed] = useState(0);
  // Read by the audio callback, so Mute takes effect before React re-renders.
  const muted = useRef(false);
  // The key is typed into this field and sent to main; it is never read back.
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus>({ required: false, configured: false });
  const [sessionChanges, setSessionChanges] = useState(0);
  const [editingKey, setEditingKey] = useState(false);
  const [keyText, setKeyText] = useState("");
  const [keyProblem, setKeyProblem] = useState("");
  const showKeyForm = keyStatus.required && (!keyStatus.configured || editingKey);
  // A review needs room to read, whatever size the bar was.
  const isExpanded = expanded || showKeyForm || welcome || control.review !== null;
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
    let controlUpdated = false;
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
      window.bitbot.onControl((value) => {
        controlUpdated = true;
        setControl(value);
      }),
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
    window.bitbot
      .welcomeNeeded()
      .then(setWelcome)
      .catch(() => {});
    window.bitbot
      .controlStatus()
      .then((value) => {
        if (!controlUpdated) setControl(value);
      })
      .catch(() => {});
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
      controlUpdated = true;
      offs.forEach((off) => off());
    };
  }, []);

  const capturing = mic.state !== "off";
  useMicCapture(capturing, muted);
  useSpeechPlayback(inSession, setSpeaking);
  useDoubleEscapeStop();

  const micOff = mic.state === "off";
  const toggleMute = () => {
    // Same rule as the Mute button: nothing to mute without the mic.
    if (micOff) return;
    const next = !muted.current;
    muted.current = next;
    window.bitbot.setMuted(next).catch(() => setNotice("The mic could not be muted."));
  };

  useMuteShortcut(toggleMute);

  const screenOff = screenStatus.state === "off";
  const toggleScreenPause = () => {
    if (screenOff) return;
    const nextPaused = !pausedByUser(screenStatus);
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
  // One state at a time, the one that needs the user first.
  const status = !bridgeOk
    ? "Bridge unavailable"
    : control.review
      ? "Needs your approval"
      : control.takenOver
        ? "Paused, you have control"
        : sessionStatus;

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
        // Keep anything typed while the key was being saved.
        setKeyText((current) => (current === typed ? "" : current));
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

  // Whether the screen can be shared depends on the session, so the picker asks main again.
  const sessionChanged = () => {
    void refreshKeyStatus();
    setSessionChanges((n) => n + 1);
  };

  return (
    <main aria-label="BitBot" className="flex h-full flex-col gap-2 overflow-y-auto bg-card p-2">
      <div className="sticky -top-2 z-10 -mt-2 flex shrink-0 flex-col gap-1 bg-card pt-2">
        <BarHeader
          status={status}
          isExpanded={isExpanded}
          showKeyForm={showKeyForm || welcome || control.review !== null}
          dryRun={control.dryRun}
          expandButton={expandButton}
          onToggleExpanded={() => {
            setExpanded(!isExpanded);
            expandButton.current?.focus();
          }}
          screenStatus={screenStatus}
          mic={mic}
        />
        <SessionControls
          state={state}
          inSession={inSession}
          speaking={speaking}
          screenStatus={screenStatus}
          takenOver={control.takenOver}
          mic={mic}
          onToggleSession={toggleSession}
          onToggleScreenPause={toggleScreenPause}
          onToggleMute={toggleMute}
        />
      </div>

      {control.takenOver && <TakeoverNotice />}
      {control.review && <ReviewCard key={control.review.id} review={control.review} />}

      {welcome && (
        <Welcome
          onDone={(kind) => {
            setWelcome(false);
            if (!kind) return;
            setWelcomed((n) => n + 1);
            sessionChanged();
            if (kind === "fake") toggleSession();
            else setExpanded(true);
          }}
        />
      )}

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
          <ApiKeyForm
            keyText={keyText}
            onKeyTextChange={setKeyText}
            configured={keyStatus.configured}
            problem={keyProblem}
            onSave={saveKey}
            onCancel={() => setEditingKey(false)}
            onRemove={removeKey}
          />
        )}

        <SessionPicker
          key={`session-${welcomed}`}
          inSession={inSession}
          onChanged={sessionChanged}
        />

        <AskForm text={text} onTextChange={setText} running={running} onSubmit={submit} />

        <Transcript events={transcriptEvents} />

        {diagram && (
          <DiagramCanvas key={`diagram-${diagram.version}`} diagram={diagram.event.diagram} />
        )}

        <MemoryControls memory={memory} onToggle={toggleMemory} onForget={forgetMemory} />

        <ConnectorControls />
        <SharePicker key={`share-${sessionChanges}`} inSession={inSession} />
        <PrivacyControls />
        <DryRunControl on={control.dryRun} />
        <PointerSpeedPicker />
        <ActionLogPanel />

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
