import { test, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { DiagramCanvas } from "@/canvas/DiagramCanvas";
import { NUDGE } from "@/canvas/diagram";
import type { DiagramEvent } from "../../shared/ipc";

// Canvas tests (#15). jsdom cannot run React Flow's mouse dragging (d3-drag),
// so moves are made with the arrow keys, which go through the same node state.

const flow: DiagramEvent["diagram"] = {
  nodes: [
    { id: "mic", label: "Mic" },
    { id: "live", label: "Gemini Live" },
    { id: "model", label: "Model" },
  ],
  edges: [
    { from: "mic", to: "live", label: "audio" },
    { from: "live", to: "model" },
  ],
};

function draw(diagram = flow) {
  return render(
    <div style={{ width: 800, height: 400 }}>
      <DiagramCanvas diagram={diagram} />
    </div>,
  );
}

const nodeEl = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;

const edgePaths = (container: HTMLElement) =>
  [...container.querySelectorAll<SVGPathElement>(".react-flow__edge-path")].map((p) =>
    p.getAttribute("d"),
  );

async function drawn(diagram = flow) {
  const view = draw(diagram);
  await waitFor(() =>
    expect(view.container.querySelectorAll(".react-flow__edge")).toHaveLength(diagram.edges.length),
  );
  return view;
}

test("draws a box per node and an arrow per edge", async () => {
  const { container } = await drawn();
  const canvas = screen.getByRole("region", { name: "Diagram" });
  expect(within(canvas).getByText("Mic")).toBeInTheDocument();
  expect(within(canvas).getByText("Gemini Live")).toBeInTheDocument();
  expect(within(canvas).getByText("Model")).toBeInTheDocument();
  expect(within(canvas).getByText("audio")).toBeInTheDocument();
  // Keyboard users can reach each box to move or rename it.
  for (const id of ["mic", "live", "model"])
    expect(nodeEl(container, id)).toHaveAttribute("tabindex", "0");
  const edges = [...container.querySelectorAll(".react-flow__edge")];
  expect(edges.every((e) => e.querySelector("path")?.getAttribute("marker-end"))).toBe(true);
});

test("moving a node keeps its edges attached: the arrows follow it", async () => {
  const { container } = await drawn();
  const before = edgePaths(container);
  const live = nodeEl(container, "live");
  const transformBefore = live.style.transform;

  fireEvent.keyDown(live, { key: "ArrowDown", shiftKey: true });
  fireEvent.keyDown(live, { key: "ArrowRight" });

  await waitFor(() => expect(nodeEl(container, "live").style.transform).not.toBe(transformBefore));
  // Both arrows touch "live", so both are redrawn to its new place...
  await waitFor(() => {
    const after = edgePaths(container);
    expect(after).toHaveLength(2);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });
  // ...and still join the same boxes.
  const ends = [...container.querySelectorAll(".react-flow__edge")].map((e) =>
    e.getAttribute("data-id"),
  );
  expect(ends).toEqual(["e0-mic-live", "e1-live-model"]);
  // The other boxes did not move.
  expect(nodeEl(container, "mic").style.transform).toMatch(/translate\(0px, ?0px\)/);
  expect(NUDGE).toBe(8);
});

test("double-click renames a box; Enter keeps the new name", async () => {
  const { container } = await drawn();
  fireEvent.doubleClick(screen.getByText("Model"));
  const input = screen.getByRole("textbox", { name: "Box name" });
  expect(input).toHaveValue("Model");
  fireEvent.change(input, { target: { value: "मॉडल" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "Box name" })).not.toBeInTheDocument();
  expect(within(nodeEl(container, "model")).getByText("मॉडल")).toBeInTheDocument();
  // The arrow into the renamed box is still there.
  expect(container.querySelector('.react-flow__edge[data-id="e1-live-model"]')).not.toBeNull();
});

test("F2 renames the focused box; Escape cancels and does not reach the bar", async () => {
  const { container } = await drawn();
  const onWindowKey = vi.fn();
  window.addEventListener("keydown", onWindowKey);
  try {
    fireEvent.keyDown(nodeEl(container, "mic"), { key: "F2" });
    const input = screen.getByRole("textbox", { name: "Box name" });
    fireEvent.change(input, { target: { value: "Microphone" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByText("Mic")).toBeInTheDocument();
    expect(onWindowKey).not.toHaveBeenCalledWith(expect.objectContaining({ key: "Escape" }));
  } finally {
    window.removeEventListener("keydown", onWindowKey);
  }
});

test("clicking away keeps the new name", async () => {
  await drawn();
  fireEvent.doubleClick(screen.getByText("Mic"));
  const input = screen.getByRole("textbox", { name: "Box name" });
  fireEvent.change(input, { target: { value: "Microphone" } });
  fireEvent.blur(input);
  expect(screen.getByText("Microphone")).toBeInTheDocument();
});

test("an empty name keeps the old one", async () => {
  await drawn();
  fireEvent.doubleClick(screen.getByText("Mic"));
  const input = screen.getByRole("textbox", { name: "Box name" });
  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.blur(input);
  expect(screen.getByText("Mic")).toBeInTheDocument();
});

test("Hindi and Hinglish labels render as text", async () => {
  await drawn({
    nodes: [
      { id: "mic", label: "माइक से" },
      { id: "model", label: "Model tak पहुँचना" },
    ],
    edges: [{ from: "mic", to: "model", label: "आवाज़" }],
  });
  expect(screen.getByText("माइक से")).toBeInTheDocument();
  expect(screen.getByText("Model tak पहुँचना")).toBeInTheDocument();
  expect(screen.getByText("आवाज़")).toBeInTheDocument();
});

test("a new diagram replaces the canvas even without a new key", async () => {
  const { container, rerender } = await drawn();
  fireEvent.keyDown(nodeEl(container, "mic"), { key: "ArrowDown" });
  rerender(
    <div style={{ width: 800, height: 400 }}>
      <DiagramCanvas
        diagram={{
          nodes: [
            { id: "mic", label: "Mic" },
            { id: "ollama", label: "Ollama" },
          ],
          edges: [{ from: "mic", to: "ollama" }],
        }}
      />
    </div>,
  );
  await waitFor(() =>
    expect(container.querySelector('.react-flow__edge[data-id="e0-mic-ollama"]')).not.toBeNull(),
  );
  expect(screen.queryByText("Gemini Live")).not.toBeInTheDocument();
  expect(container.querySelectorAll(".react-flow__edge")).toHaveLength(1);
  // The earlier move does not carry over to the new diagram.
  expect(nodeEl(container, "mic").style.transform).toMatch(/translate\(0px, ?0px\)/);
});

test("Enter while an input method is composing does not end the rename", async () => {
  await drawn();
  fireEvent.doubleClick(screen.getByText("Model"));
  const input = screen.getByRole("textbox", { name: "Box name" });
  fireEvent.change(input, { target: { value: "मॉडल" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(screen.getByRole("textbox", { name: "Box name" })).toBeInTheDocument();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByText("मॉडल")).toBeInTheDocument();
});

test("after F2 and Enter the box has focus again, so the arrow keys still move it", async () => {
  const { container } = await drawn();
  const mic = nodeEl(container, "mic");
  mic.focus();
  fireEvent.keyDown(mic, { key: "F2" });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Box name" }), { key: "Enter" });
  expect(document.activeElement).toBe(nodeEl(container, "mic"));
});
