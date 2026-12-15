import { test, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";
import { Transcript } from "@/transcript";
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
