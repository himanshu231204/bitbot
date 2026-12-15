import { test, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";
import { Transcript, addTranscriptEvent, MAX_TRANSCRIPT_LINES } from "@/transcript";
import type { TranscriptEvent } from "../../shared/ipc";

const userPartial: TranscriptEvent = {
  taskId: "t-1",
  role: "user",
  text: "Draw the flow",
  final: false,
};
const userFinal: TranscriptEvent = {
  taskId: "t-1",
  role: "user",
  text: "Draw the flow",
  final: true,
};
const modelFinal: TranscriptEvent = {
  taskId: "t-1",
  role: "model",
  text: "Drawing it.",
  final: true,
};

test("renders user and model lines in order", () => {
  render(<Transcript events={[userFinal, modelFinal]} />);
  expect(screen.getByText(/You: Draw the flow/)).toBeInTheDocument();
  expect(screen.getByText(/BitBot: Drawing it\./)).toBeInTheDocument();
});

test("partial lines are dimmed and hidden from screen readers", () => {
  render(<Transcript events={[userPartial]} />);
  const line = screen.getByText(/You: Draw the flow/);
  expect(line).toHaveAttribute("aria-hidden", "true");
  expect(line).toHaveClass("transcript__partial");
});

test("final lines are not hidden from screen readers", () => {
  render(<Transcript events={[userFinal]} />);
  expect(screen.getByText(/You: Draw the flow/)).not.toHaveAttribute("aria-hidden", "true");
});

test("renders nothing when there are no events", () => {
  render(<Transcript events={[]} />);
  expect(screen.queryByRole("region", { name: "Transcript" })).toBeEmptyDOMElement();
});

test("the transcript region scrolls instead of growing past the bar", () => {
  render(<Transcript events={[userFinal, modelFinal]} />);
  const region = screen.getByRole("region", { name: "Transcript" });
  expect(region).toHaveClass("overflow-y-auto");
  expect(region.className).toMatch(/max-h-/);
});

test("addTranscriptEvent replaces the open partial for the same task and role", () => {
  let events: TranscriptEvent[] = [];
  events = addTranscriptEvent(events, { ...userPartial, text: "Draw" });
  events = addTranscriptEvent(events, { ...modelFinal, taskId: "t-0" });
  events = addTranscriptEvent(events, userPartial);
  events = addTranscriptEvent(events, userFinal);
  expect(events).toEqual([userFinal, { ...modelFinal, taskId: "t-0" }]);
});

test("addTranscriptEvent keeps a new line after a final one", () => {
  const events = addTranscriptEvent([userFinal], { ...userPartial, text: "Next" });
  expect(events).toHaveLength(2);
});

test("addTranscriptEvent keeps only the newest lines", () => {
  let events: TranscriptEvent[] = [];
  for (let i = 0; i < MAX_TRANSCRIPT_LINES + 5; i++) {
    events = addTranscriptEvent(events, { ...userFinal, text: `line ${i}` });
  }
  expect(events).toHaveLength(MAX_TRANSCRIPT_LINES);
  expect(events[events.length - 1].text).toBe(`line ${MAX_TRANSCRIPT_LINES + 4}`);
});

test("addTranscriptEvent keeps a replaced line in its place", () => {
  const modelPartial: TranscriptEvent = { ...modelFinal, text: "Drawing", final: false };
  let events: TranscriptEvent[] = [];
  events = addTranscriptEvent(events, { ...userPartial, text: "Draw" });
  events = addTranscriptEvent(events, modelPartial);
  events = addTranscriptEvent(events, userFinal);
  expect(events).toEqual([userFinal, modelPartial]);
});
