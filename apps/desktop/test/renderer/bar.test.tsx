import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import React from "react";
import { Bar } from "@/Bar";

// Renderer tests for the bar controls (issue #14). window.bitbot is mocked;
// startCapture/startPlayback (AudioContext + worker URL) are mocked out.

vi.mock("@/mic/capture", () => ({ startCapture: vi.fn(() => vi.fn()) }));
vi.mock("@/speech/playback", () => ({
  startPlayback: vi.fn(() => ({ push: vi.fn(), flush: vi.fn(), close: vi.fn() })),
}));

type BitBot = {
  appInfo: ReturnType<typeof vi.fn>;
  sessionState: ReturnType<typeof vi.fn>;
  screenSharing: ReturnType<typeof vi.fn>;
  startSession: ReturnType<typeof vi.fn>;
  endSession: ReturnType<typeof vi.fn>;
  stopTask: ReturnType<typeof vi.fn>;
  sendText: ReturnType<typeof vi.fn>;
  micStatus: ReturnType<typeof vi.fn>;
  setMuted: ReturnType<typeof vi.fn>;
  sendMicAudio: ReturnType<typeof vi.fn>;
  micFailed: ReturnType<typeof vi.fn>;
  onMicStatus: ReturnType<typeof vi.fn>;
  onState: ReturnType<typeof vi.fn>;
  onScreenSharing: ReturnType<typeof vi.fn>;
  onTranscript: ReturnType<typeof vi.fn>;
  onSpeech: ReturnType<typeof vi.fn>;
  onSpeechAudio: ReturnType<typeof vi.fn>;
  onDiagram: ReturnType<typeof vi.fn>;
  onError: ReturnType<typeof vi.fn>;
};

let bitbot: BitBot;
let onStateCb: ((s: string) => void) | null;
let onMicStatusCb: ((s: { state: string; to: string }) => void) | null;
let onScreenSharingCb: ((s: string | null) => void) | null;
let onTranscriptCb: ((e: any) => void) | null;

function makeBitbot(): BitBot {
  return {
    appInfo: vi.fn().mockResolvedValue({ version: "0.2.0", electron: "30", platform: "win32" }),
    sessionState: vi.fn().mockResolvedValue("idle"),
    screenSharing: vi.fn().mockResolvedValue(null),
    startSession: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    sendText: vi.fn().mockResolvedValue(true),
    micStatus: vi.fn().mockResolvedValue({ state: "off", to: "local" }),
    setMuted: vi.fn().mockResolvedValue(undefined),
    sendMicAudio: vi.fn(),
    micFailed: vi.fn().mockResolvedValue(undefined),
    onMicStatus: vi.fn((cb) => {
      onMicStatusCb = cb;
      return vi.fn();
    }),
    onState: vi.fn((cb) => {
      onStateCb = cb;
      return vi.fn();
    }),
    onScreenSharing: vi.fn((cb) => {
      onScreenSharingCb = cb;
      return vi.fn();
    }),
    onTranscript: vi.fn((cb) => {
      onTranscriptCb = cb;
      return vi.fn();
    }),
    onSpeech: vi.fn(() => vi.fn()),
    onSpeechAudio: vi.fn(() => vi.fn()),
    onDiagram: vi.fn(() => vi.fn()),
    onError: vi.fn(() => vi.fn()),
  };
}

const actState = (s: string) => act(() => onStateCb!(s));
const actMic = (s: { state: string; to: string }) => act(() => onMicStatusCb!(s));
const actSharing = (s: string | null) => act(() => onScreenSharingCb!(s));
const actTranscript = (e: any) => act(() => onTranscriptCb!(e));

beforeEach(() => {
  bitbot = makeBitbot();
  onStateCb = null;
  onMicStatusCb = null;
  onScreenSharingCb = null;
  onTranscriptCb = null;
  (window as any).bitbot = bitbot;
  vi.spyOn(performance, "now").mockImplementation(() => 0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setNow(n: number) {
  (performance.now as any).mockImplementation(() => n);
}

test("starts idle: Start button, Stop disabled, input disabled", () => {
  render(<Bar />);
  expect(screen.getByRole("button", { name: /Start session/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Stop/ })).toBeDisabled();
  expect(screen.getByLabelText(/Type a request/)).toBeDisabled();
  expect(bitbot.startSession).not.toHaveBeenCalled();
});

test("Start then End toggles session and input state", () => {
  render(<Bar />);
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

test("Stop is enabled only while a task is running", () => {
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

test("Sharing indicator text", () => {
  render(<Bar />);
  actSharing("gemini");
  actMic({ state: "live", to: "gemini" });
  expect(screen.getByText(/Sharing all displays and your mic with Gemini/)).toBeInTheDocument();
  actMic({ state: "muted", to: "gemini" });
  expect(screen.getByText(/Sharing all displays with Gemini · mic muted/)).toBeInTheDocument();
  actSharing(null);
  actMic({ state: "off", to: "local" });
  expect(screen.queryByText(/Sharing/)).not.toBeInTheDocument();
});

test("Transcript: user and model lines, partials dimmed and hidden", () => {
  render(<Bar />);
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
