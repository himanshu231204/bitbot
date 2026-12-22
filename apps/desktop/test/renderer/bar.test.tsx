import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import React from "react";
import { Bar } from "@/bar/Bar";

// Renderer tests for the bar controls (issue #14). window.bitbot is mocked;
// startCapture/startPlayback (AudioContext + worker URL) are mocked out.

const playbackMock = { push: vi.fn(), flush: vi.fn(), close: vi.fn() };
let playbackOptions: { onFlushed?: () => void } | undefined;

vi.mock("@/mic/capture", () => ({ startCapture: vi.fn(() => vi.fn()) }));
vi.mock("@/speech/playback", () => ({
  startPlayback: vi.fn((options?: { onFlushed?: () => void }) => {
    playbackOptions = options;
    playbackMock.flush = vi.fn(() => {
      options?.onFlushed?.();
    });
    return playbackMock;
  }),
}));

type BitBot = {
  appInfo: ReturnType<typeof vi.fn>;
  setBarView: ReturnType<typeof vi.fn>;
  sessionState: ReturnType<typeof vi.fn>;
  screenStatus: ReturnType<typeof vi.fn>;
  setScreenPaused: ReturnType<typeof vi.fn>;
  playbackFlushed: ReturnType<typeof vi.fn>;
  apiKeyStatus: ReturnType<typeof vi.fn>;
  setApiKey: ReturnType<typeof vi.fn>;
  sessionChoice: ReturnType<typeof vi.fn>;
  removeApiKey: ReturnType<typeof vi.fn>;
  blockList: ReturnType<typeof vi.fn>;
  setBlockList: ReturnType<typeof vi.fn>;
  windowShare: ReturnType<typeof vi.fn>;
  shareableWindows: ReturnType<typeof vi.fn>;
  chooseWindow: ReturnType<typeof vi.fn>;
  startSession: ReturnType<typeof vi.fn>;
  endSession: ReturnType<typeof vi.fn>;
  stopTask: ReturnType<typeof vi.fn>;
  sendText: ReturnType<typeof vi.fn>;
  micStatus: ReturnType<typeof vi.fn>;
  setMuted: ReturnType<typeof vi.fn>;
  sendMicAudio: ReturnType<typeof vi.fn>;
  micFailed: ReturnType<typeof vi.fn>;
  memoryStatus: ReturnType<typeof vi.fn>;
  setMemoryEnabled: ReturnType<typeof vi.fn>;
  forgetMemory: ReturnType<typeof vi.fn>;
  onMicStatus: ReturnType<typeof vi.fn>;
  onState: ReturnType<typeof vi.fn>;
  onScreenStatus: ReturnType<typeof vi.fn>;
  onMediaNotice: ReturnType<typeof vi.fn>;
  costStatus: ReturnType<typeof vi.fn>;
  onCost: ReturnType<typeof vi.fn>;
  onTranscript: ReturnType<typeof vi.fn>;
  onSpeech: ReturnType<typeof vi.fn>;
  onSpeechAudio: ReturnType<typeof vi.fn>;
  onDiagram: ReturnType<typeof vi.fn>;
  onError: ReturnType<typeof vi.fn>;
  connectorStatus: ReturnType<typeof vi.fn>;
  connectConnector: ReturnType<typeof vi.fn>;
  disconnectConnector: ReturnType<typeof vi.fn>;
  onConnectors: ReturnType<typeof vi.fn>;
  controlStatus: ReturnType<typeof vi.fn>;
  setDryRun: ReturnType<typeof vi.fn>;
  welcomeNeeded: ReturnType<typeof vi.fn>;
  finishWelcome: ReturnType<typeof vi.fn>;
  setSessionChoice: ReturnType<typeof vi.fn>;
  onControl: ReturnType<typeof vi.fn>;
  answerReview: ReturnType<typeof vi.fn>;
  holdReview: ReturnType<typeof vi.fn>;
  resumeControl: ReturnType<typeof vi.fn>;
  actionLog: ReturnType<typeof vi.fn>;
  clearActionLog: ReturnType<typeof vi.fn>;
  pointerSpeed: ReturnType<typeof vi.fn>;
  setPointerSpeed: ReturnType<typeof vi.fn>;
};

let bitbot: BitBot;
let onStateCb: ((s: string) => void) | null;
let onMicStatusCb: ((s: { state: string; to: string }) => void) | null;
let onScreenStatusCb: ((s: { state: string; to: string; reason?: string }) => void) | null;
let onMediaNoticeCb: ((n: { event: string; count: number; reason?: string }) => void) | null;
let onCostCb: ((c: any) => void) | null;
let onTranscriptCb: ((e: any) => void) | null;
let onSpeechAudioCb: ((e: any) => void) | null;
let onDiagramCb: ((e: any) => void) | null;
let onErrorCb: ((e: any) => void) | null;
let onControlCb: ((e: any) => void) | null;

function makeBitbot(): BitBot {
  return {
    controlStatus: vi.fn().mockResolvedValue({ review: null, takenOver: false, dryRun: false }),
    setDryRun: vi.fn().mockResolvedValue(true),
    welcomeNeeded: vi.fn().mockResolvedValue(false),
    finishWelcome: vi.fn().mockResolvedValue(undefined),
    setSessionChoice: vi.fn().mockResolvedValue({
      ok: true,
      status: { selected: "fake", ollamaModel: "", locked: false },
    }),
    onControl: vi.fn((cb) => {
      onControlCb = cb;
      return vi.fn();
    }),
    answerReview: vi.fn().mockResolvedValue(true),
    holdReview: vi.fn().mockResolvedValue(true),
    resumeControl: vi.fn().mockResolvedValue(true),
    actionLog: vi.fn().mockResolvedValue([]),
    clearActionLog: vi.fn().mockResolvedValue(true),
    pointerSpeed: vi.fn().mockResolvedValue("fast"),
    setPointerSpeed: vi.fn().mockResolvedValue(true),
    setBarView: vi.fn().mockResolvedValue(undefined),
    appInfo: vi.fn().mockResolvedValue({ version: "0.2.0", electron: "30", platform: "win32" }),
    sessionState: vi.fn().mockResolvedValue("idle"),
    screenStatus: vi.fn().mockResolvedValue({ state: "off", to: "local" }),
    setScreenPaused: vi.fn().mockResolvedValue(undefined),
    playbackFlushed: vi.fn(),
    apiKeyStatus: vi.fn().mockResolvedValue({ required: false, configured: false }),
    sessionChoice: vi
      .fn()
      .mockResolvedValue({ selected: "fake", ollamaModel: "gemma3:4b", locked: false }),
    setApiKey: vi.fn().mockResolvedValue({ ok: true }),
    removeApiKey: vi.fn().mockResolvedValue(undefined),
    blockList: vi.fn().mockResolvedValue([]),
    setBlockList: vi.fn().mockImplementation(async (entries: string[]) => ({ ok: true, entries })),
    windowShare: vi.fn().mockResolvedValue({ available: false, chosen: null }),
    shareableWindows: vi.fn().mockResolvedValue([]),
    chooseWindow: vi.fn().mockResolvedValue({ available: true, chosen: null }),
    startSession: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    sendText: vi.fn().mockResolvedValue(true),
    micStatus: vi.fn().mockResolvedValue({ state: "off", to: "local" }),
    setMuted: vi.fn().mockResolvedValue(undefined),
    sendMicAudio: vi.fn(),
    micFailed: vi.fn().mockResolvedValue(undefined),
    memoryStatus: vi.fn().mockResolvedValue({ enabled: false, count: 0 }),
    setMemoryEnabled: vi
      .fn()
      .mockImplementation(async (enabled: boolean) => ({ enabled, count: 0 })),
    forgetMemory: vi.fn().mockResolvedValue({ enabled: true, count: 0 }),
    onMicStatus: vi.fn((cb) => {
      onMicStatusCb = cb;
      return vi.fn();
    }),
    onState: vi.fn((cb) => {
      onStateCb = cb;
      return vi.fn();
    }),
    onScreenStatus: vi.fn((cb) => {
      onScreenStatusCb = cb;
      return vi.fn();
    }),
    onMediaNotice: vi.fn((cb) => {
      onMediaNoticeCb = cb;
      return vi.fn();
    }),
    costStatus: vi.fn().mockResolvedValue(null),
    onCost: vi.fn((cb) => {
      onCostCb = cb;
      return vi.fn();
    }),
    onTranscript: vi.fn((cb) => {
      onTranscriptCb = cb;
      return vi.fn();
    }),
    onSpeech: vi.fn(() => vi.fn()),
    onSpeechAudio: vi.fn((cb) => {
      onSpeechAudioCb = cb;
      return vi.fn();
    }),
    onDiagram: vi.fn((cb) => {
      onDiagramCb = cb;
      return vi.fn();
    }),
    onError: vi.fn((cb) => {
      onErrorCb = cb;
      return vi.fn();
    }),
    connectorStatus: vi.fn().mockResolvedValue([]),
    connectConnector: vi.fn().mockResolvedValue({ ok: true }),
    disconnectConnector: vi.fn().mockResolvedValue({ ok: true }),
    onConnectors: vi.fn(() => vi.fn()),
  };
}

const actState = (s: string) => act(() => onStateCb!(s));
const actMic = (s: { state: string; to: string }) => act(() => onMicStatusCb!(s));
const actScreen = (s: { state: string; to: string; reason?: string }) =>
  act(() => onScreenStatusCb!(s));
const actMediaNotice = (n: { event: string; count: number; reason?: string }) =>
  act(() => onMediaNoticeCb!(n));
const actCost = (c: any) => act(() => onCostCb!(c));
const actTranscript = (e: any) => act(() => onTranscriptCb!(e));
const actSpeechAudio = (e: any) => act(() => onSpeechAudioCb!(e));
const actDiagram = (e: any) => act(() => onDiagramCb!(e));
const actError = (e: any) => act(() => onErrorCb!(e));

beforeEach(() => {
  bitbot = makeBitbot();
  playbackOptions = undefined;
  playbackMock.push.mockClear();
  playbackMock.close.mockClear();
  onStateCb = null;
  onMicStatusCb = null;
  onScreenStatusCb = null;
  onMediaNoticeCb = null;
  onTranscriptCb = null;
  onCostCb = null;
  onSpeechAudioCb = null;
  onDiagramCb = null;
  onErrorCb = null;
  (window as any).bitbot = bitbot;
  vi.spyOn(performance, "now").mockImplementation(() => 0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setNow(n: number) {
  (performance.now as any).mockImplementation(() => n);
}

test("compact bar keeps privacy controls and Stop visible without showing the composer", () => {
  render(<Bar />);
  expect(screen.getByRole("button", { name: "Expand BitBot" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByRole("button", { name: /Stop/ })).toBeVisible();
  expect(document.getElementById("screen-status")).toBeVisible();
  expect(document.getElementById("mic-status")).toBeVisible();
  expect(screen.getByLabelText(/Type a request/)).not.toBeVisible();
  expect(document.querySelector("header img")?.getAttribute("src")).toContain("bitbot-64.png");
});

test("expanding and collapsing preserves the draft and gives focus back to the toggle", () => {
  render(<Bar />);
  actState("listening");
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  const input = screen.getByLabelText(/Type a request/);
  expect(input).toBeVisible();
  fireEvent.change(input, { target: { value: "A draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Collapse BitBot" }));
  expect(input).not.toBeVisible();
  expect(screen.getByRole("button", { name: "Expand BitBot" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  expect(input).toHaveValue("A draft");
  expect(bitbot.setBarView.mock.calls.map(([view]) => view)).toEqual([
    "compact",
    "expanded",
    "compact",
    "expanded",
  ]);
});

test("starts idle: Start button, Stop disabled, input disabled", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  expect(screen.getByRole("button", { name: /Start session/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Stop/ })).toBeDisabled();
  expect(screen.getByLabelText(/Type a request/)).toBeDisabled();
  expect(bitbot.startSession).not.toHaveBeenCalled();
});

test("Start then End toggles session and input state", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  fireEvent.click(screen.getByRole("button", { name: /Start session/ }));
  expect(bitbot.startSession).toHaveBeenCalledTimes(1);
  actState("listening");
  expect(screen.getByRole("button", { name: /End session/ })).toBeInTheDocument();
  expect(screen.getByLabelText(/Type a request/)).not.toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /End session/ }));
  expect(bitbot.endSession).toHaveBeenCalledTimes(1);
  actState("idle");
  expect(screen.getByRole("button", { name: /Start session/ })).toBeInTheDocument();
});

test("Stop is enabled while a task is running", () => {
  render(<Bar />);
  actState("listening");
  expect(screen.getByRole("button", { name: /Stop/ })).toBeDisabled();
  actState("working");
  expect(screen.getByRole("button", { name: /Stop/ })).not.toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
  expect(bitbot.stopTask).toHaveBeenCalledTimes(1);
});

test("Mute: disabled and reads Mic off when mic is off", () => {
  render(<Bar />);
  const mute = screen.getByRole("button", { name: /Mute/ });
  expect(mute).toBeDisabled();
  expect(mute).toHaveAttribute("aria-pressed", "false");
  expect(mute).toHaveAttribute("title", "Mute the microphone");
  expect(bitbot.setMuted).not.toHaveBeenCalled();
});

test("Mute toggles when the mic is on", () => {
  render(<Bar />);
  actState("listening");
  actMic({ state: "live", to: "local" });
  const mute = screen.getByRole("button", { name: /Mute/ });
  expect(mute).not.toBeDisabled();
  expect(mute).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(mute);
  expect(bitbot.setMuted).toHaveBeenCalledWith(true);
  actMic({ state: "muted", to: "local" });
  expect(mute).toHaveAttribute("aria-pressed", "true");
});

test("Send a typed request", async () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actState("listening");
  const input = screen.getByLabelText(/Type a request/);
  act(() => {
    fireEvent.change(input, { target: { value: "Draw the flow" } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
  });
  expect(bitbot.sendText).toHaveBeenCalledWith("Draw the flow");
  expect(input).toHaveValue("");
});

test("A single Escape does not stop", () => {
  render(<Bar />);
  actState("working");
  setNow(100);
  fireEvent.keyDown(window, { key: "Escape" });
  setNow(2000);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(bitbot.stopTask).not.toHaveBeenCalled();
});

test("Two Escapes within one second stop the task", () => {
  render(<Bar />);
  actState("working");
  setNow(100);
  fireEvent.keyDown(window, { key: "Escape" });
  setNow(500);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(bitbot.stopTask).toHaveBeenCalledTimes(1);
});

test("Separate screen and mic indicators update independently", () => {
  render(<Bar />);
  const screenStatus = document.getElementById("screen-status")!;
  const micStatus = document.getElementById("mic-status")!;
  expect(screenStatus).toHaveTextContent("Screen off");
  expect(screenStatus).toHaveAttribute("role", "status");
  expect(micStatus).toHaveTextContent("Mic off");
  expect(micStatus).toHaveAttribute("role", "status");

  actScreen({ state: "active", to: "gemini" });
  actMic({ state: "live", to: "gemini" });
  expect(screenStatus).toHaveTextContent("Sharing all displays with Gemini");
  expect(micStatus).toHaveTextContent("Mic live · Gemini");

  actMic({ state: "muted", to: "gemini" });
  expect(screenStatus).toHaveTextContent("Sharing all displays with Gemini");
  expect(micStatus).toHaveTextContent("Mic muted");

  actMic({ state: "off", to: "gemini" });
  expect(screenStatus).toHaveTextContent("Sharing all displays with Gemini");
  expect(micStatus).toHaveTextContent("Mic off");

  actScreen({ state: "paused", to: "gemini" });
  expect(screenStatus).toHaveTextContent("Screen sharing paused");
  expect(micStatus).toHaveTextContent("Mic off");

  actScreen({ state: "off", to: "gemini" });
  expect(screenStatus).toHaveTextContent("Screen off");
});

test("Pause sharing toggles screen capture without muting mic or blocking text input", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  const share = document.getElementById("share") as HTMLButtonElement;
  expect(share).toBeDisabled();
  expect(share).toHaveTextContent("Screen off");
  expect(share).toHaveAttribute("aria-pressed", "false");

  actState("listening");
  actScreen({ state: "active", to: "gemini" });
  actMic({ state: "live", to: "gemini" });
  expect(share).not.toBeDisabled();
  expect(share).toHaveTextContent("Pause sharing");
  expect(share).toHaveAttribute("aria-pressed", "false");

  fireEvent.click(share);
  expect(bitbot.setScreenPaused).toHaveBeenCalledWith(true);
  actScreen({ state: "paused", to: "gemini" });
  expect(share).toHaveTextContent("Resume sharing");
  expect(share).toHaveAttribute("aria-pressed", "true");
  expect(document.getElementById("mic-status")).toHaveTextContent("Mic live · Gemini");
  expect(screen.getByLabelText(/Type a request/)).not.toBeDisabled();

  fireEvent.click(share);
  expect(bitbot.setScreenPaused).toHaveBeenCalledWith(false);
  actScreen({ state: "active", to: "gemini" });
  expect(share).toHaveTextContent("Pause sharing");
  expect(share).toHaveAttribute("aria-pressed", "false");
});

test("Media notice shows safe fixed-string drop and reconnect updates", () => {
  render(<Bar />);
  const notice = document.getElementById("notice")!;

  actMediaNotice({ event: "reconnecting", count: 0, reason: "go_away" });
  expect(notice).toHaveTextContent("Reconnecting live session…");

  actMediaNotice({ event: "reconnected", count: 0 });
  expect(notice).toHaveTextContent("Live session reconnected.");

  actMediaNotice({ event: "audio_dropped", count: 1, reason: "backpressure" });
  expect(notice).toHaveTextContent("Dropped 1 audio chunk");

  actMediaNotice({ event: "audio_dropped", count: 4, reason: "backpressure" });
  expect(notice).toHaveTextContent("Dropped 4 audio chunks");

  actMediaNotice({ event: "frame_dropped", count: 2, reason: "backpressure" });
  expect(notice).toHaveTextContent("Dropped 2 screen frames");

  actMediaNotice({
    event: "discontinuity",
    count: 3,
    reason: "canary-secret-token" as any,
  });
  expect(notice).toHaveTextContent("Media stream reset.");
  expect(notice.textContent).not.toContain("canary-secret-token");

  actMediaNotice({ event: "discontinuity", count: 1, reason: "mute" });
  expect(notice).toHaveTextContent("Audio cleared on mute.");

  actMediaNotice({ event: "discontinuity", count: 1, reason: "pause" });
  expect(notice).toHaveTextContent("Frames cleared on pause.");
});

test("Playback flush notifies main through playbackFlushed", () => {
  render(<Bar />);
  actState("working");
  expect(playbackOptions?.onFlushed).toBeTypeOf("function");
  actSpeechAudio({ kind: "flush" });
  expect(bitbot.playbackFlushed).toHaveBeenCalledTimes(1);
});

test("Transcript: user and model lines, partials dimmed and hidden", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actTranscript({ taskId: "t-1", role: "user", text: "Draw the flow", final: false });
  actTranscript({ taskId: "t-1", role: "model", text: "Drawing it.", final: true });
  expect(screen.getByText(/You: Draw the flow/)).toBeInTheDocument();
  expect(screen.getByText(/BitBot: Drawing it\./)).toBeInTheDocument();
  const partial = screen.getByText(/You: Draw the flow/);
  expect(partial).toHaveAttribute("aria-hidden", "true");
  expect(partial).toHaveClass("transcript__partial");
  expect(screen.getByText(/BitBot: Drawing it\./)).not.toHaveAttribute("aria-hidden", "true");
});

test("Ctrl+M mutes, but not while focused in the request box", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actState("listening");
  actMic({ state: "live", to: "local" });
  fireEvent.keyDown(window, { key: "m", ctrlKey: true });
  expect(bitbot.setMuted).toHaveBeenCalledWith(true);
  bitbot.setMuted.mockClear();
  const input = screen.getByLabelText(/Type a request/);
  act(() => input.focus());
  fireEvent.keyDown(window, { key: "m", ctrlKey: true });
  expect(bitbot.setMuted).not.toHaveBeenCalled();
});

test("Stop stays enabled while BitBot is still speaking after the task ends", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  render(<Bar />);
  actState("working");
  // One second of 24 kHz 16-bit mono speech.
  actSpeechAudio({ kind: "chunk", taskId: "t-1", pcm: new Uint8Array(48000) });
  actState("listening");
  const stop = screen.getByRole("button", { name: /Stop/ });
  expect(stop).not.toBeDisabled();
  fireEvent.click(stop);
  expect(bitbot.stopTask).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1500));
  expect(stop).toBeDisabled();
});

test("Stop is disabled once speech is flushed", () => {
  render(<Bar />);
  actState("working");
  actSpeechAudio({ kind: "chunk", taskId: "t-1", pcm: new Uint8Array(48000) });
  actState("listening");
  actSpeechAudio({ kind: "flush" });
  expect(screen.getByRole("button", { name: /Stop/ })).toBeDisabled();
});

test("Transcript: partials are replaced in place by later partials and the final", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actTranscript({ taskId: "t-1", role: "user", text: "Draw", final: false });
  actTranscript({ taskId: "t-1", role: "user", text: "Draw the", final: false });
  actTranscript({ taskId: "t-1", role: "user", text: "Draw the flow", final: true });
  const lines = screen.getByRole("region", { name: "Transcript" }).querySelectorAll("p");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toHaveTextContent("You: Draw the flow");
  expect(lines[0]).toHaveAttribute("data-final", "true");
});

test("Transcript: cleared when a new session starts", () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actTranscript({ taskId: "t-1", role: "user", text: "Draw the flow", final: true });
  expect(screen.getByText(/You: Draw the flow/)).toBeInTheDocument();
  actState("starting");
  expect(screen.queryByText(/You: Draw the flow/)).not.toBeInTheDocument();
});

test("Ctrl+M still works after clicking a bar button", () => {
  render(<Bar />);
  const session = screen.getByRole("button", { name: /Start session/ });
  act(() => session.focus());
  fireEvent.click(session);
  actState("listening");
  actMic({ state: "live", to: "local" });
  expect(document.activeElement).toBe(session);
  fireEvent.keyDown(window, { key: "m", ctrlKey: true });
  expect(bitbot.setMuted).toHaveBeenCalledWith(true);
});

test("Ctrl+M works with Caps Lock or Shift", () => {
  render(<Bar />);
  actState("listening");
  actMic({ state: "live", to: "local" });
  fireEvent.keyDown(window, { key: "M", code: "KeyM", ctrlKey: true });
  expect(bitbot.setMuted).toHaveBeenCalledWith(true);
});

test("the Ctrl+M listener is added once, not again on every render", () => {
  const added = vi.spyOn(window, "addEventListener");
  render(<Bar />);
  const keydownsAfterMount = added.mock.calls.filter(([type]) => type === "keydown").length;
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  actState("listening");
  actMic({ state: "live", to: "local" });
  expect(added.mock.calls.filter(([type]) => type === "keydown").length).toBe(keydownsAfterMount);
  // The listener still sees the mic as it is now, not as it was at mount.
  fireEvent.keyDown(window, { key: "m", ctrlKey: true });
  expect(bitbot.setMuted).toHaveBeenCalledWith(true);
  added.mockRestore();
});

test("Ctrl+M does nothing while the mic is off", () => {
  render(<Bar />);
  fireEvent.keyDown(window, { key: "m", ctrlKey: true });
  expect(bitbot.setMuted).not.toHaveBeenCalled();
});

// Canvas (#15). Main sends only diagrams it checked for the active task.
const twoBoxes = (taskId: string, first: string, second: string) => ({
  taskId,
  basedOnFrameId: null,
  diagram: {
    nodes: [
      { id: "a", label: first },
      { id: "b", label: second },
    ],
    edges: [{ from: "a", to: "b" }],
  },
});

test("Canvas: a diagram opens the canvas", () => {
  render(<Bar />);
  expect(screen.queryByRole("region", { name: "Diagram" })).not.toBeInTheDocument();
  actState("working");
  actDiagram(twoBoxes("t-1", "Mic", "Model"));
  const canvas = screen.getByRole("region", { name: "Diagram" });
  expect(screen.getByRole("button", { name: "Collapse BitBot" })).toBeEnabled();
  expect(canvas).toHaveTextContent("Mic");
  expect(canvas).toHaveTextContent("Model");
});

test("Canvas: a diagram drawn on the desktop keeps the bar compact", () => {
  render(<Bar />);
  actState("working");
  actDiagram({ ...twoBoxes("t-1", "Mic", "Model"), onDesktop: true });
  expect(screen.getByRole("button", { name: "Expand BitBot" })).toBeEnabled();
  expect(bitbot.setBarView).not.toHaveBeenCalledWith("expanded");
});

test("Canvas: a newer diagram for the same task replaces the old one", () => {
  render(<Bar />);
  actState("working");
  actDiagram(twoBoxes("t-1", "Mic", "Model"));
  actDiagram(twoBoxes("t-1", "Mic", "Ollama"));
  const canvas = screen.getByRole("region", { name: "Diagram" });
  expect(canvas).toHaveTextContent("Ollama");
  expect(canvas).not.toHaveTextContent("Model");
  expect(screen.getAllByRole("region", { name: "Diagram" })).toHaveLength(1);
});

test("Canvas: an invalid diagram shows a recoverable error and the previous diagram stays", () => {
  render(<Bar />);
  actState("working");
  actDiagram(twoBoxes("t-1", "Mic", "Model"));
  actError({
    code: "invalid_diagram",
    message: "BitBot proposed a diagram with a broken arrow, so it was not drawn.",
    recoverable: true,
  });
  expect(screen.getByRole("alert")).toHaveTextContent(/broken arrow/);
  expect(screen.getByRole("region", { name: "Diagram" })).toHaveTextContent("Model");
});

test("Canvas: cleared when a new session starts", () => {
  render(<Bar />);
  actState("working");
  actDiagram(twoBoxes("t-1", "Mic", "Model"));
  actState("idle");
  expect(screen.getByRole("region", { name: "Diagram" })).toBeInTheDocument();
  actState("starting");
  expect(screen.queryByRole("region", { name: "Diagram" })).not.toBeInTheDocument();
});

test("Remember conversations starts off, and says nothing is saved", async () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  const toggle = await screen.findByRole("button", { name: /Remember conversations/ });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: /Forget everything/ })).toBeDisabled();
  expect(screen.getByText(/Memory is off/)).toBeInTheDocument();
});

test("turning Remember conversations on asks main and shows the result", async () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  const toggle = await screen.findByRole("button", { name: /Remember conversations/ });
  fireEvent.click(toggle);
  await act(async () => {});
  expect(bitbot.setMemoryEnabled).toHaveBeenCalledWith(true);
  expect(screen.getByRole("button", { name: /Remember conversations/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("if the user says no in main's dialog the toggle stays off", async () => {
  bitbot.setMemoryEnabled.mockResolvedValue({ enabled: false, count: 0 });
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  fireEvent.click(await screen.findByRole("button", { name: /Remember conversations/ }));
  await act(async () => {});
  expect(screen.getByRole("button", { name: /Remember conversations/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("shows how many memories are saved and lets the user forget them", async () => {
  bitbot.memoryStatus.mockResolvedValue({ enabled: true, count: 3 });
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  expect(await screen.findByText(/3 memories saved/)).toBeInTheDocument();
  const forget = screen.getByRole("button", { name: /Forget everything/ });
  expect(forget).toBeEnabled();
  fireEvent.click(forget);
  await act(async () => {});
  expect(bitbot.forgetMemory).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/No memories saved/)).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(/forgot/i);
});

test("Forget everything leaves the count alone when the user cancels", async () => {
  bitbot.memoryStatus.mockResolvedValue({ enabled: true, count: 3 });
  bitbot.forgetMemory.mockResolvedValue({ enabled: true, count: 3 });
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  fireEvent.click(await screen.findByRole("button", { name: /Forget everything/ }));
  await act(async () => {});
  expect(screen.getByText(/3 memories saved/)).toBeInTheDocument();
  expect(screen.getByRole("alert")).not.toHaveTextContent(/forgot/i);
});

test("a failing memory call is reported, not thrown", async () => {
  bitbot.setMemoryEnabled.mockRejectedValue(new Error("nope"));
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  fireEvent.click(await screen.findByRole("button", { name: /Remember conversations/ }));
  await act(async () => {});
  expect(screen.getByRole("alert")).toHaveTextContent(/memory setting/i);
});

test("the memory row never sends text anywhere itself", async () => {
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  await screen.findByRole("button", { name: /Remember conversations/ });
  expect(bitbot.sendText).not.toHaveBeenCalled();
});

const cost = (over: Record<string, unknown> = {}) => ({
  inputTokens: 1000,
  outputTokens: 100,
  estimatedUsd: 0.0042,
  tracking: "tracking",
  limitUsd: null,
  limitReached: false,
  ratesCheckedOn: "2026-12-19",
  ...over,
});

test("the bar shows a running cost estimate labelled as an estimate, with the rate date", async () => {
  render(<Bar />);
  await actState("listening");
  await actCost(cost({ estimatedUsd: 1.234 }));
  const line = screen.getByTestId("cost");
  expect(line.textContent).toContain("$1.23");
  expect(line.textContent?.toLowerCase()).toContain("estimate");
  expect(line.textContent).toContain("2026-12-19");
  expect(line.textContent).toMatch(/not verified for this model/i);
});

test("a spend under one cent says so instead of showing $0.00", async () => {
  render(<Bar />);
  await actState("listening");
  await actCost(cost());
  expect(screen.getByTestId("cost").textContent).toContain("<$0.01");
});

test("the limit is shown beside the estimate", async () => {
  render(<Bar />);
  await actState("listening");
  await actCost(cost({ estimatedUsd: 0.5, limitUsd: 2 }));
  expect(screen.getByTestId("cost").textContent).toContain("estimate limit $2.00");
  expect(screen.getByTestId("cost").textContent).toMatch(/not a billing cap/i);
});

test("when a later usage report is missing the bar warns the estimate is unavailable", async () => {
  render(<Bar />);
  await actState("listening");
  await actCost(cost({ limitUsd: 2 }));
  await actCost(cost({ estimatedUsd: null, tracking: "unavailable", limitUsd: 2 }));
  const line = screen.getByTestId("cost");
  expect(line.textContent).toMatch(/not available/i);
  expect(line.textContent).toMatch(/missing usage/i);
  expect(line.textContent).toContain("estimate limit $2.00");
  expect(line.textContent).toMatch(/not a billing cap/i);
});

test("no cost line before a session reports anything", async () => {
  render(<Bar />);
  await actState("listening");
  expect(screen.queryByTestId("cost")).toBeNull();
});

test("a spend-limit error is shown to the person", async () => {
  render(<Bar />);
  await actState("listening");
  await actError({
    code: "spend_limit",
    message: "BitBot reached this session's spend limit",
    recoverable: true,
  });
  expect(screen.getByRole("alert").textContent).toContain("spend limit");
});

// First-run API key setup (issue #17). The key goes to main once and is never shown again.
test("a Gemini session without a key asks for it and saves it without echoing it", async () => {
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: false });
  render(<Bar />);
  const field = (await screen.findByLabelText(/gemini api key/i)) as HTMLInputElement;
  expect(field).toBeVisible();
  expect(screen.getByRole("button", { name: "Collapse BitBot" })).toBeDisabled();
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  fireEvent.change(field, { target: { value: "  fake-test-key  " } });
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: true });
  await act(async () => {
    fireEvent.submit(field.closest("form")!);
  });
  expect(bitbot.setApiKey).toHaveBeenCalledWith("  fake-test-key  ");
  expect(screen.queryByLabelText(/gemini api key/i)).toBeNull();
  expect(document.body.innerHTML).not.toContain("fake-test-key");
});

test("text typed while a key is being saved is kept, not cleared", async () => {
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: false });
  let finish: (result: { ok: boolean }) => void = () => {};
  bitbot.setApiKey.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  render(<Bar />);
  const field = (await screen.findByLabelText(/gemini api key/i)) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "first-fake-key" } });
  fireEvent.submit(field.closest("form")!);
  fireEvent.change(field, { target: { value: "second-fake-key" } });
  await act(async () => finish({ ok: true }));
  expect(bitbot.setApiKey).toHaveBeenCalledWith("first-fake-key");
  expect((screen.getByLabelText(/gemini api key/i) as HTMLInputElement).value).toBe(
    "second-fake-key",
  );
});

test("a rejected key stays on the form with the reason", async () => {
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: false });
  bitbot.setApiKey.mockResolvedValue({ ok: false, reason: "Copy it again." });
  render(<Bar />);
  const field = await screen.findByLabelText(/gemini api key/i);
  fireEvent.change(field, { target: { value: "bad key" } });
  await act(async () => {
    fireEvent.submit(field.closest("form")!);
  });
  expect(await screen.findByText(/copy it again/i)).toBeTruthy();
  expect(screen.getByLabelText(/gemini api key/i)).toBeTruthy();
});

test("the fake session needs no key and shows no key form", async () => {
  render(<Bar />);
  await screen.findByText(/BitBot 0.2.0/);
  expect(screen.queryByLabelText(/gemini api key/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /api key/i })).toBeNull();
});

test("a saved key can be replaced or removed from the bar", async () => {
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: true });
  render(<Bar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand BitBot" }));
  fireEvent.click(await screen.findByRole("button", { name: /replace api key/i }));
  expect(await screen.findByLabelText(/gemini api key/i)).toBeTruthy();
  bitbot.apiKeyStatus.mockResolvedValue({ required: true, configured: false });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /remove saved key/i }));
  });
  expect(bitbot.removeApiKey).toHaveBeenCalled();
});

test("a privacy pause is shown as its own state and cannot be resumed by hand", () => {
  render(<Bar />);
  actState("listening");
  actMic({ state: "live", to: "gemini" });
  actScreen({ state: "paused", to: "gemini", reason: "password" });
  expect(document.getElementById("screen-status")).toHaveTextContent(
    "Paused for privacy: a password field is in front",
  );
  expect(document.getElementById("mic-status")).toHaveTextContent("Mic live");
  const share = document.getElementById("share")!;
  expect(share).toHaveTextContent("Pause sharing");
  fireEvent.click(share);
  expect(bitbot.setScreenPaused).toHaveBeenCalledWith(true);
});

const openBlockList = async () => {
  render(<Bar />);
  fireEvent.click(document.getElementById("bar-expand")!);
  await act(async () => {});
  fireEvent.click(document.getElementById("block-list-toggle")!);
  return document.getElementById("block-list-text") as HTMLTextAreaElement;
};

test("the block list is edited in the bar, one entry per line", async () => {
  bitbot.blockList.mockResolvedValue(["Signal"]);
  const field = await openBlockList();
  expect(field.value).toBe("Signal");
  fireEvent.change(field, { target: { value: "Signal\nMy diary\n" } });
  await act(async () => {
    fireEvent.submit(field.closest("form")!);
  });
  expect(bitbot.setBlockList).toHaveBeenCalledWith(["Signal", "My diary"]);
  expect(document.getElementById("block-list-status")).toHaveTextContent("2 entries");
});

test("a refused block list keeps the text and shows the reason", async () => {
  bitbot.setBlockList.mockResolvedValue({ ok: false, reason: "Each entry needs more." });
  const field = await openBlockList();
  fireEvent.change(field, { target: { value: "x" } });
  await act(async () => {
    fireEvent.submit(field.closest("form")!);
  });
  expect(field.value).toBe("x");
  expect(document.getElementById("block-list-status")).toHaveTextContent("Each entry needs more.");
});

test("a block list that could not be read says so", async () => {
  bitbot.blockList.mockResolvedValue(null);
  await openBlockList();
  expect(document.getElementById("block-list-status")).toHaveTextContent("could not be read");
});

test("the window picker is hidden when this computer cannot share its screen", async () => {
  render(<Bar />);
  await act(async () => {});
  expect(document.getElementById("share-target")).toBeNull();
});

test("one window can be chosen before a session, and the whole desktop again", async () => {
  const notes = { id: "22", title: "Notes" };
  bitbot.windowShare.mockResolvedValue({ available: true, chosen: null });
  bitbot.shareableWindows.mockResolvedValue([notes, { id: "33", title: "Mail" }]);
  bitbot.chooseWindow.mockImplementation(async (id: string | null) => ({
    available: true,
    chosen: id ? notes : null,
  }));
  render(<Bar />);
  await act(async () => {});
  const select = document.getElementById("share-target") as HTMLSelectElement;
  expect(select.value).toBe("");
  await act(async () => {
    fireEvent.focus(select);
  });
  expect([...select.options].map((o) => o.text)).toEqual(["Whole desktop", "Notes", "Mail"]);
  await act(async () => {
    fireEvent.change(select, { target: { value: "22" } });
  });
  expect(bitbot.chooseWindow).toHaveBeenLastCalledWith("22");
  expect(select.value).toBe("22");
  await act(async () => {
    fireEvent.change(select, { target: { value: "" } });
  });
  expect(bitbot.chooseWindow).toHaveBeenLastCalledWith(null);
  expect(select.value).toBe("");
});

test("a chosen window that is no longer listed stays chosen", async () => {
  const gone = { id: "22", title: "Notes" };
  bitbot.windowShare.mockResolvedValue({ available: true, chosen: gone });
  render(<Bar />);
  await act(async () => {});
  const select = document.getElementById("share-target") as HTMLSelectElement;
  await act(async () => {
    fireEvent.focus(select);
  });
  expect(select.value).toBe("22");
});

test("the choice is locked during a session", async () => {
  bitbot.windowShare.mockResolvedValue({ available: true, chosen: null });
  render(<Bar />);
  await act(async () => {});
  actState("listening");
  expect(document.getElementById("share-target")).toBeDisabled();
});

test("choosing a session that can share the screen shows the window picker", async () => {
  bitbot.windowShare.mockResolvedValueOnce({ available: false, chosen: null });
  bitbot.windowShare.mockResolvedValue({ available: true, chosen: null });
  (bitbot as any).setSessionChoice = vi.fn().mockResolvedValue({
    ok: true,
    status: { selected: "ollama", ollamaModel: "gemma3:4b", locked: false },
  });
  render(<Bar />);
  await act(async () => {});
  expect(document.getElementById("share-target")).toBeNull();
  await act(async () => {
    fireEvent.change(document.querySelector("#session-picker select")!, {
      target: { value: "ollama" },
    });
  });
  expect(document.getElementById("share-target")).not.toBeNull();
});

// --- Review, takeover, action log and pointer speed (#39, #38, #99, #37) ---

const review = {
  id: "r-1",
  digest: "d-1",
  kind: "click_element",
  destination: "mail",
  summary: 'Click "Send" in mail',
  content: [
    { label: "App", value: "mail" },
    { label: "Dialog", value: "Send this?\nनमस्ते Asha" },
  ],
  risk: "send",
  closesInMs: 3000,
  approveInMs: 500,
  held: false,
};

test("a review expands the bar, shows everything, and approves only with its own ID and digest", async () => {
  vi.useFakeTimers();
  try {
    render(<Bar />);
    act(() => onStateCb!("working"));
    act(() => onControlCb!({ review, takenOver: false }));
    expect(bitbot.setBarView).toHaveBeenLastCalledWith("expanded");
    expect(document.getElementById("status")!.textContent).toBe("Needs your approval");
    const card = document.getElementById("review")!;
    expect(card.textContent).toContain("This sends something.");
    expect(card.textContent).toContain("नमस्ते Asha");
    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(document.activeElement).not.toBe(approve);
    act(() => vi.advanceTimersByTime(500));
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    expect(bitbot.answerReview).toHaveBeenCalledWith("r-1", "d-1", true);
  } finally {
    vi.useRealTimers();
  }
});

test("a new review starts with Approve off again, and one that closes is gone", () => {
  vi.useFakeTimers();
  try {
    render(<Bar />);
    act(() => onControlCb!({ review, takenOver: false }));
    act(() => vi.advanceTimersByTime(600));
    act(() => onControlCb!({ review: { ...review, id: "r-2" }, takenOver: false }));
    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    act(() => onControlCb!({ review: null, takenOver: false }));
    expect(document.getElementById("review")).toBeNull();
    expect(bitbot.answerReview).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("Cancel and Keep reading reach main; running out of time sends nothing", () => {
  vi.useFakeTimers();
  try {
    render(<Bar />);
    act(() => onControlCb!({ review, takenOver: false }));
    fireEvent.click(screen.getByRole("button", { name: "Keep reading" }));
    expect(bitbot.holdReview).toHaveBeenCalledWith("r-1");
    act(() => vi.advanceTimersByTime(10_000));
    expect(bitbot.answerReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(bitbot.answerReview).toHaveBeenCalledWith("r-1", "d-1", false);
  } finally {
    vi.useRealTimers();
  }
});

test("after a takeover only Resume control is offered, not Resume sharing", async () => {
  render(<Bar />);
  act(() => {
    onStateCb!("working");
    onScreenStatusCb!({ state: "paused", to: "local" });
    onControlCb!({ review: null, takenOver: true });
  });
  expect(document.getElementById("status")!.textContent).toBe("Paused, you have control");
  expect((document.getElementById("share") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Resume control" }));
  expect(bitbot.resumeControl).toHaveBeenCalledTimes(1);
});

test("the action log opens on request, says how each action ended, and can be cleared", async () => {
  bitbot.actionLog.mockResolvedValue([
    {
      at: "2026-01-02T03:04:05.000Z",
      kind: "click_element",
      app: "notepad",
      element: "Save",
      outcome: "verified",
    },
    { at: "2026-01-02T03:04:04.000Z", kind: "desktop_input", outcome: "paused", textLength: 5 },
  ]);
  render(<Bar />);
  fireEvent.click(document.getElementById("bar-expand")!);
  expect(bitbot.actionLog).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "What BitBot did" }));
  const list = await screen.findByText('Click "Save" in notepad');
  expect(list.parentElement!.textContent).toContain("Done");
  expect(document.getElementById("action-log")!.textContent).toContain("5 characters");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await screen.findByText("The action log is empty.");
  expect(document.getElementById("action-log")!.children).toHaveLength(0);
});

test("the saved pointer speed is shown, and a speed that could not be saved is not", async () => {
  bitbot.setPointerSpeed.mockResolvedValue(false);
  render(<Bar />);
  const select = document.getElementById("pointer-speed") as HTMLSelectElement;
  await act(async () => {});
  expect(select.value).toBe("fast");
  fireEvent.change(select, { target: { value: "deliberate" } });
  await screen.findByText("The pointer speed could not be saved.");
  expect(select.value).toBe("fast");
});

test("the first run says where data goes and starts the demo without a key", async () => {
  bitbot.welcomeNeeded.mockResolvedValue(true);
  render(<Bar />);
  const demo = await screen.findByRole("button", { name: "Try the demo" });
  expect(document.getElementById("welcome")!.textContent).toMatch(/go to Google/);
  expect(document.getElementById("welcome")!.textContent).toMatch(/Nothing is captured or sent/);
  expect(bitbot.startSession).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(demo));
  expect(bitbot.setSessionChoice).toHaveBeenCalledWith("fake");
  expect(bitbot.finishWelcome).toHaveBeenCalledTimes(1);
  expect(bitbot.startSession).toHaveBeenCalledTimes(1);
  expect(document.getElementById("welcome")).toBeNull();
});

test("choosing Gemini in the welcome starts nothing yet, and a refused choice keeps it open", async () => {
  bitbot.welcomeNeeded.mockResolvedValue(true);
  bitbot.setSessionChoice.mockResolvedValueOnce({ ok: false, reason: "Set by BITBOT_SESSION." });
  render(<Bar />);
  const gemini = await screen.findByRole("button", { name: "Use Gemini Live" });
  await act(async () => fireEvent.click(gemini));
  expect(screen.getByText("Set by BITBOT_SESSION.")).toBeInTheDocument();
  await act(async () => fireEvent.click(gemini));
  expect(document.getElementById("welcome")).toBeNull();
  expect(bitbot.startSession).not.toHaveBeenCalled();
});

test("dry run shows a badge until main says it is off", async () => {
  render(<Bar />);
  await act(async () => onControlCb!({ review: null, takenOver: false, dryRun: true }));
  expect(document.getElementById("dry-run-badge")).not.toBeNull();
  await act(async () => fireEvent.click(document.getElementById("dry-run")!));
  expect(bitbot.setDryRun).toHaveBeenCalledWith(false);
  expect(document.getElementById("dry-run-badge")).not.toBeNull();
  await act(async () => onControlCb!({ review: null, takenOver: false, dryRun: false }));
  expect(document.getElementById("dry-run-badge")).toBeNull();
});

test("no two parts of the bar share a React key, so none is drawn twice", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  render(<Bar />);
  await act(async () => fireEvent.click(document.getElementById("bar-expand")!));
  await act(async () => onControlCb!({ review: null, takenOver: false, dryRun: true }));
  await act(async () => onControlCb!({ review: null, takenOver: false, dryRun: false }));
  const messages = errors.mock.calls.map((call) => String(call[0]));
  errors.mockRestore();
  expect(messages.filter((m) => /same key/.test(m))).toEqual([]);
});
