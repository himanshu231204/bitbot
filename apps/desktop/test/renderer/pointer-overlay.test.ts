import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = () => readFileSync(resolve(process.cwd(), "overlay/index.html"), "utf8");
const script = () => readFileSync(resolve(process.cwd(), "overlay/pointer.js"), "utf8");
type Command = {
  kind: "show" | "clear";
  generation: number;
  commandId: string;
  placement?: {
    displayId: string;
    tip: { x: number; y: number };
    ring: { x: number; y: number; width: number; height: number };
  };
  label?: string;
};
function show(generation: number, label = "Save"): Command {
  return {
    kind: "show",
    generation,
    commandId: `cmd-${generation}`,
    placement: {
      displayId: "left",
      tip: { x: 100, y: 60 },
      ring: { x: 80, y: 40, width: 40, height: 40 },
    },
    label,
  };
}

describe("real static pointer renderer", () => {
  let onPaint: (cmd: Command) => void;
  let ack: ReturnType<typeof vi.fn>;
  let frames: Map<number, FrameRequestCallback>;
  let serial: number;
  let reduced: boolean;
  const tick = (time: number) => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((fn) => fn(time));
  };
  function load() {
    const doc = new DOMParser().parseFromString(html(), "text/html");
    document.body.replaceChildren(
      ...Array.from(doc.body.childNodes).filter((n) => n.nodeName !== "SCRIPT"),
    );
    window.eval(script());
  }
  beforeEach(() => {
    frames = new Map();
    serial = 0;
    reduced = false;
    ack = vi.fn();
    vi.stubGlobal("innerWidth", 240);
    vi.stubGlobal("innerHeight", 120);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = ++serial;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    vi.stubGlobal("bitbotPointer", {
      onPaint: (cb: (cmd: Command) => void) => {
        onPaint = cb;
      },
      painted: ack,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
  it("renders markup literally, clamps label, and acks only on second animation frame", () => {
    load();
    onPaint(show(1, "<script>alert(1)</script>"));
    expect(ack).not.toHaveBeenCalled();
    tick(10);
    expect(document.querySelector("#pointer-label")?.textContent).toBe("<script>alert(1)</script>");
    expect(document.querySelector("#pointer-label script")).toBeNull();
    const box = document.querySelector("#label-bg")!;
    expect(Number(box.getAttribute("x")) + Number(box.getAttribute("width"))).toBeLessThanOrEqual(
      240,
    );
    expect(Number(box.getAttribute("y")) + Number(box.getAttribute("height"))).toBeLessThanOrEqual(
      120,
    );
    expect(ack).not.toHaveBeenCalled();
    tick(26);
    expect(ack).toHaveBeenCalledExactlyOnceWith("cmd-1", 1);
    tick(210);
    expect(document.querySelector("#pointer-tip")?.getAttribute("transform")).toBe(
      "translate(100 60)",
    );
  });
  it("honors reduced motion and clears superseded animation without late ack", () => {
    reduced = true;
    load();
    onPaint(show(1));
    tick(10);
    expect(document.querySelector("#pointer-tip")?.getAttribute("transform")).toBe(
      "translate(100 60)",
    );
    onPaint({ kind: "clear", generation: 1, commandId: "clear-1" });
    tick(26);
    expect(ack).not.toHaveBeenCalled();
    expect(document.querySelector("#pointer-annotation")?.getAttribute("visibility")).toBe(
      "hidden",
    );
    onPaint(show(1));
    tick(42);
    expect(ack).not.toHaveBeenCalled();
    onPaint(show(2));
    tick(58);
    tick(74);
    expect(ack).toHaveBeenCalledExactlyOnceWith("cmd-2", 2);
  });
  it("keeps a label away from the pointer at the bottom-right display edge", () => {
    load();
    const edge = show(1, "Save");
    edge.placement!.tip = { x: 235, y: 115 };
    edge.placement!.ring = { x: 220, y: 100, width: 20, height: 20 };
    onPaint(edge);
    tick(10);
    const box = document.querySelector("#label-bg")!;
    const x = Number(box.getAttribute("x")),
      y = Number(box.getAttribute("y"));
    const w = Number(box.getAttribute("width")),
      h = Number(box.getAttribute("height"));
    expect(x + w <= 220 || y + h <= 100).toBe(true);
    expect(document.querySelector("#pointer-annotation")?.lastElementChild?.id).toBe("pointer-tip");
  });
  it("does not acknowledge a target outside the real viewport", () => {
    load();
    const outside = show(1);
    outside.placement!.tip = { x: 300, y: 60 };
    onPaint(outside);
    tick(10);
    tick(26);
    expect(ack).not.toHaveBeenCalled();
    expect(document.querySelector("#pointer-annotation")?.getAttribute("visibility")).toBe(
      "hidden",
    );
  });
  it("starts a new pointer near its own target, not at the cleared one", () => {
    load();
    onPaint(show(1));
    tick(10);
    tick(26);
    tick(400);
    expect(document.querySelector("#pointer-tip")?.getAttribute("transform")).toBe(
      "translate(100 60)",
    );
    onPaint({ kind: "clear", generation: 2, commandId: "clear-2" });
    const next = show(3);
    next.placement!.tip = { x: 200, y: 30 };
    next.placement!.ring = { x: 190, y: 20, width: 20, height: 20 };
    onPaint(next);
    tick(500);
    expect(document.querySelector("#pointer-tip")?.getAttribute("transform")).toBe(
      "translate(176 54)",
    );
  });
});
