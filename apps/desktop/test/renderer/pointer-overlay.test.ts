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
  speed?: "deliberate" | "balanced" | "fast";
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

function at(generation: number, x: number, y: number, speed?: Command["speed"]): Command {
  const command = show(generation);
  command.placement!.tip = { x, y };
  command.placement!.ring = {
    x: Math.min(Math.max(0, x - 10), 220),
    y: Math.min(Math.max(0, y - 10), 100),
    width: 20,
    height: 20,
  };
  if (speed) command.speed = speed;
  return command;
}
const tipPoint = () => {
  const value = document.querySelector("#pointer-tip")?.getAttribute("transform") ?? "";
  const match = /^translate\((\S+) (\S+)\)$/.exec(value);
  return { value, x: Number(match?.[1]), y: Number(match?.[2]) };
};
const visibility = (id: string) => document.querySelector(id)?.getAttribute("visibility");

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

  // Shows gen 1 at (100,60) and lets it arrive and finish its pulse.
  function settle() {
    onPaint(at(1, 100, 60));
    tick(10);
    tick(26);
    tick(400);
    tick(700);
    expect(tipPoint().value).toBe("translate(100 60)");
  }
  it("draws the standard arrow cursor without a BitBot tag", () => {
    load();
    onPaint(show(1));
    tick(10);
    expect(document.querySelector("#pointer-tag")).toBeNull();
    const arrow = document.querySelector("#pointer-tip path");
    expect(arrow).not.toBeNull();
    expect(arrow?.getAttribute("d")?.startsWith("M 0 0 ")).toBe(true);
    expect(arrow?.getAttribute("filter")).toBe("url(#pointer-shadow)");
    expect(document.querySelector("filter#pointer-shadow")).not.toBeNull();
  });
  it("travels from the previous target when shown again without a clear", () => {
    load();
    settle();
    onPaint(at(2, 200, 30, "balanced"));
    tick(1000);
    expect(tipPoint().value).toBe("translate(100 60)");
    expect(visibility("#pointer-annotation")).toBe("visible");
    tick(1016);
    expect(ack).toHaveBeenLastCalledWith("cmd-2", 2);
    tick(1100);
    const mid = tipPoint();
    expect(mid.value).not.toBe("translate(100 60)");
    expect(mid.value).not.toBe("translate(200 30)");
    // Distance from the straight line between (100,60) and (200,30).
    const off = Math.abs(-30 * (mid.x - 100) - 100 * (mid.y - 60)) / Math.hypot(100, 30);
    expect(off).toBeGreaterThan(1);
    expect(visibility("#pointer-annotation")).toBe("visible");
    tick(1550);
    expect(tipPoint().value).toBe("translate(200 30)");
    expect(visibility("#pointer-annotation")).toBe("visible");
  });
  it("speeds clamp duration", () => {
    load();
    settle();
    onPaint(at(2, 140, 60, "fast"));
    tick(1000);
    tick(1060);
    expect(tipPoint().value).not.toBe("translate(140 60)");
    tick(1120);
    expect(tipPoint().value).toBe("translate(140 60)");
    onPaint(at(3, 100, 60, "deliberate"));
    tick(2000);
    tick(2300);
    expect(tipPoint().value).not.toBe("translate(100 60)");
    tick(2900);
    expect(tipPoint().value).toBe("translate(100 60)");
  });
  it("edge travel stays inside the viewport", () => {
    load();
    const seen: { x: number; y: number }[] = [];
    onPaint(at(1, 230, 110));
    for (let t = 10; t <= 700; t += 16) {
      tick(t);
      seen.push(tipPoint());
    }
    expect(tipPoint().value).toBe("translate(230 110)");
    onPaint(at(2, 10, 110, "deliberate"));
    for (let t = 1000; t <= 2000; t += 16) {
      tick(t);
      seen.push(tipPoint());
    }
    expect(tipPoint().value).toBe("translate(10 110)");
    for (const point of seen) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThan(240);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThan(120);
    }
  });
  it("zero distance uses the minimum duration without NaN", () => {
    load();
    settle();
    onPaint(at(2, 100, 60));
    for (const t of [1000, 1016, 1100]) {
      tick(t);
      expect(tipPoint().value).not.toContain("NaN");
    }
    tick(1200);
    expect(tipPoint().value).toBe("translate(100 60)");
    const transforms = Array.from(document.querySelectorAll("[transform]")).map((e) =>
      e.getAttribute("transform"),
    );
    expect(transforms.join(" ")).not.toContain("NaN");
  });
  it("pulse once on arrival, none in reduced motion", () => {
    load();
    onPaint(show(1));
    tick(10);
    tick(26);
    expect(visibility("#pointer-pulse")).toBe("hidden");
    tick(210);
    expect(tipPoint().value).toBe("translate(100 60)");
    expect(visibility("#pointer-pulse")).toBe("visible");
    tick(500);
    expect(visibility("#pointer-pulse")).toBe("hidden");
    tick(800);
    expect(visibility("#pointer-pulse")).toBe("hidden");
    expect(frames.size).toBe(0);
  });
  it("shows no pulse and no travel in reduced motion", () => {
    reduced = true;
    load();
    onPaint(show(1));
    tick(10);
    expect(tipPoint().value).toBe("translate(100 60)");
    onPaint(at(2, 200, 30));
    tick(1000);
    expect(tipPoint().value).toBe("translate(200 30)");
    for (const t of [1016, 1100, 1400]) {
      tick(t);
      expect(visibility("#pointer-pulse")).not.toBe("visible");
    }
  });
  it("hides the pulse when cleared mid-pulse", () => {
    load();
    onPaint(show(1));
    tick(10);
    tick(26);
    tick(210);
    expect(visibility("#pointer-pulse")).toBe("visible");
    onPaint({ kind: "clear", generation: 1, commandId: "clear-1" });
    expect(visibility("#pointer-pulse")).toBe("hidden");
    expect(visibility("#pointer-annotation")).toBe("hidden");
  });
  it("keeps the label clear of the target ring", () => {
    load();
    onPaint(show(1));
    tick(10);
    const box = document.querySelector("#label-bg")!;
    const label = {
      x: Number(box.getAttribute("x")),
      y: Number(box.getAttribute("y")),
      w: Number(box.getAttribute("width")),
      h: Number(box.getAttribute("height")),
    };
    const ring = { x: 80, y: 40, w: 40, h: 40 };
    const overlap =
      label.x < ring.x + ring.w &&
      ring.x < label.x + label.w &&
      label.y < ring.y + ring.h &&
      ring.y < label.y + label.h;
    expect(overlap).toBe(false);
    expect(label.x + label.w).toBeLessThanOrEqual(240);
    expect(label.y + label.h).toBeLessThanOrEqual(120);
  });
});
