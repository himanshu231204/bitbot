// Local, render-only view. No network, native input, or worker API.
(() => {
  const bridge = window.bitbotPointer;
  if (!bridge) return;
  const canvas = document.getElementById("pointer-canvas");
  const annotation = document.getElementById("pointer-annotation");
  const ring = document.getElementById("pointer-ring");
  const tip = document.getElementById("pointer-tip");
  const label = document.getElementById("pointer-label");
  const labelBg = document.getElementById("label-bg");
  let generation = -1;
  let pending = 0;
  let previous = null;

  const clamp = (value, max) => Math.max(0, Math.min(value, Math.max(0, max)));
  const rect = (element, bounds) => {
    for (const key of ["x", "y", "width", "height"]) element.setAttribute(key, String(bounds[key]));
  };
  const placeTip = (point) => {
    tip.setAttribute("transform", `translate(${point.x} ${point.y})`);
    previous = point;
  };
  function hide() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    annotation.setAttribute("visibility", "hidden");
    label.textContent = "";
  }
  function paint(command) {
    if (!command || !Number.isSafeInteger(command.generation) || command.generation < generation)
      return;
    if (command.kind === "clear") {
      generation = command.generation;
      hide();
      // A cleared marker is gone; the next one must not start from its stale target.
      previous = null;
      return;
    }
    if (command.kind !== "show" || command.generation <= generation) return;
    generation = command.generation;
    hide();
    const current = generation;
    const target = command.placement?.tip;
    const bounds = command.placement?.ring;
    if (
      !target ||
      !bounds ||
      ![target.x, target.y, bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
    )
      return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (
      width <= 0 ||
      height <= 0 ||
      target.x < 0 ||
      target.y < 0 ||
      target.x >= width ||
      target.y >= height ||
      bounds.x < 0 ||
      bounds.y < 0 ||
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      bounds.x + bounds.width > width + 1e-6 ||
      bounds.y + bounds.height > height + 1e-6
    )
      return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const begin = reduce
      ? target
      : (previous ?? { x: clamp(target.x - 24, width - 1), y: clamp(target.y + 24, height - 1) });
    let started;
    let first = true;
    let acknowledged = false;
    const schedule = () => {
      pending = requestAnimationFrame(draw);
    };
    function draw(now) {
      if (generation !== current || !pending) return;
      if (first) {
        first = false;
        started = now;
        canvas.setAttribute("viewBox", `0 0 ${width} ${height}`);
        rect(ring, bounds);
        label.textContent = String(command.label).slice(0, 60);
        label.removeAttribute("textLength");
        label.removeAttribute("lengthAdjust");
        // Measure the plain text on real Chromium; fallback is bounded (e.g. jsdom).
        let measured = label.textContent.length * 8;
        if (typeof label.getComputedTextLength === "function") {
          const actual = label.getComputedTextLength();
          if (Number.isFinite(actual) && actual > 0) measured = actual;
        }
        const boxWidth = Math.min(width, Math.max(1, measured + 16));
        const boxHeight = Math.min(height, 26);
        // Prefer a quadrant outside the target; at an edge, switch sides.
        const candidates = [
          { x: bounds.x + bounds.width + 8, y: clamp(target.y + 14, height - boxHeight) },
          { x: bounds.x - boxWidth - 8, y: clamp(target.y + 14, height - boxHeight) },
          { x: clamp(target.x + 14, width - boxWidth), y: bounds.y + bounds.height + 8 },
          { x: clamp(target.x + 14, width - boxWidth), y: bounds.y - boxHeight - 8 },
        ];
        const position = candidates.find(
          (p) => p.x >= 0 && p.y >= 0 && p.x + boxWidth <= width && p.y + boxHeight <= height,
        ) ?? {
          x: clamp(target.x + 14, width - boxWidth),
          y: clamp(target.y + 14, height - boxHeight),
        };
        const { x, y } = position;
        rect(labelBg, { x, y, width: boxWidth, height: boxHeight });
        label.setAttribute("x", String(x + Math.min(8, boxWidth / 2)));
        label.setAttribute("y", String(y + boxHeight / 2));
        if (measured > boxWidth - 16) {
          label.setAttribute("textLength", String(Math.max(1, boxWidth - 16)));
          label.setAttribute("lengthAdjust", "spacingAndGlyphs");
        } else {
          label.removeAttribute("textLength");
          label.removeAttribute("lengthAdjust");
        }
        annotation.setAttribute("visibility", "visible");
        placeTip(begin);
        schedule();
        return;
      }
      // A second rAF acknowledges a paint opportunity, not proven hardware presentation.
      if (!acknowledged) {
        acknowledged = true;
        bridge.painted(command.commandId, current);
      }
      const progress = reduce ? 1 : Math.min(1, Math.max(0, (now - started) / 180));
      const eased = 1 - (1 - progress) ** 3;
      placeTip(
        progress === 1
          ? target
          : {
              x: begin.x + (target.x - begin.x) * eased,
              y: begin.y + (target.y - begin.y) * eased,
            },
      );
      if (progress < 1) schedule();
      else pending = 0;
    }
    schedule();
  }
  bridge.onPaint(paint);
})();
