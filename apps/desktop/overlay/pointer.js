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
  const pulse = document.getElementById("pointer-pulse");
  // The "BitBot" tag rides with the tip; the label keeps clear of it.
  const tagBox = { x: 11, y: 18, width: 40, height: 15 };
  const ENTRY_MS = 180;
  const PULSE_MS = 300;
  // [min ms, max ms, px per ms]
  const SPEEDS = {
    deliberate: [350, 900, 1.0],
    balanced: [200, 550, 2.0],
    fast: [120, 300, 4.0],
  };
  let generation = -1;
  let pending = 0;
  let previous = null;

  const clamp = (value, max) => Math.max(0, Math.min(value, Math.max(0, max)));
  const rect = (element, bounds) => {
    for (const key of ["x", "y", "width", "height"]) element.setAttribute(key, String(bounds[key]));
  };
  const travelDuration = (distance, speed) => {
    const [lo, hi, rate] = SPEEDS[speed] ?? SPEEDS.balanced;
    return Math.min(hi, Math.max(lo, distance / rate));
  };
  const curvePoint = (begin, control, end, t) => {
    const u = 1 - t;
    return {
      x: u * u * begin.x + 2 * u * t * control.x + t * t * end.x,
      y: u * u * begin.y + 2 * u * t * control.y + t * t * end.y,
    };
  };
  // Midpoint pushed 15% of the distance off the line, on a side inside the viewport.
  // With all three points inside, the whole curve stays inside.
  const controlPoint = (begin, end, width, height) => {
    const mid = { x: (begin.x + end.x) / 2, y: (begin.y + end.y) / 2 };
    const dx = end.x - begin.x;
    const dy = end.y - begin.y;
    const distance = Math.hypot(dx, dy);
    if (!(distance > 0)) return mid;
    const offset = 0.15 * distance;
    const sides = [1, -1].map((side) => ({
      x: mid.x - (side * dy * offset) / distance,
      y: mid.y + (side * dx * offset) / distance,
    }));
    const inside = (p) => p.x >= 0 && p.y >= 0 && p.x < width && p.y < height;
    const chosen = sides.find(inside) ?? sides[0];
    return { x: clamp(chosen.x, width - 1), y: clamp(chosen.y, height - 1) };
  };
  const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
  const placeTip = (point) => {
    tip.setAttribute("transform", `translate(${point.x} ${point.y})`);
    previous = point;
  };
  function hide() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    annotation.setAttribute("visibility", "hidden");
    pulse.setAttribute("visibility", "hidden");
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
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Main keeps the window up only for a same-display update of a painted cursor;
    // then the cursor travels from where it is. Anything else enters fresh.
    const travels = !!previous && annotation.getAttribute("visibility") === "visible";
    if (travels) {
      if (pending) cancelAnimationFrame(pending);
      pending = 0;
      pulse.setAttribute("visibility", "hidden");
    } else {
      hide();
      previous = null;
    }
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
    ) {
      hide();
      previous = null;
      return;
    }
    const begin = reduce
      ? target
      : (previous ?? { x: clamp(target.x - 24, width - 1), y: clamp(target.y + 24, height - 1) });
    const distance = Math.hypot(target.x - begin.x, target.y - begin.y);
    const duration = travels ? travelDuration(distance, command.speed) : ENTRY_MS;
    const control = travels ? controlPoint(begin, target, width, height) : null;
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
        const tag = {
          x: target.x + tagBox.x,
          y: target.y + tagBox.y,
          width: tagBox.width,
          height: tagBox.height,
        };
        const clearOfTag = (p) =>
          p.x >= tag.x + tag.width ||
          tag.x >= p.x + boxWidth ||
          p.y >= tag.y + tag.height ||
          tag.y >= p.y + boxHeight;
        const fits = (p) =>
          p.x >= 0 && p.y >= 0 && p.x + boxWidth <= width && p.y + boxHeight <= height;
        candidates.push(
          { x: bounds.x + bounds.width + 8, y: clamp(tag.y + tag.height + 4, height - boxHeight) },
          { x: bounds.x - boxWidth - 8, y: clamp(tag.y + tag.height + 4, height - boxHeight) },
        );
        const position = candidates.find((p) => fits(p) && clearOfTag(p)) ??
          candidates.find(fits) ?? {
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
      const progress = reduce ? 1 : Math.min(1, Math.max(0, (now - started) / duration));
      if (progress < 1) {
        if (control) {
          placeTip(curvePoint(begin, control, target, easeInOut(progress)));
        } else {
          const eased = 1 - (1 - progress) ** 3;
          placeTip({
            x: begin.x + (target.x - begin.x) * eased,
            y: begin.y + (target.y - begin.y) * eased,
          });
        }
        schedule();
        return;
      }
      placeTip(target);
      // One soft pulse around the target on arrival; none with reduced motion.
      const pulsing = reduce ? PULSE_MS : now - (started + duration);
      if (pulsing >= PULSE_MS) {
        pulse.setAttribute("visibility", "hidden");
        pending = 0;
        return;
      }
      const grow = 2 + 6 * (pulsing / PULSE_MS);
      rect(pulse, {
        x: bounds.x - grow,
        y: bounds.y - grow,
        width: bounds.width + 2 * grow,
        height: bounds.height + 2 * grow,
      });
      pulse.setAttribute("opacity", String(Math.max(0, 0.8 * (1 - pulsing / PULSE_MS))));
      pulse.setAttribute("visibility", "visible");
      schedule();
    }
    schedule();
  }
  bridge.onPaint(paint);
})();
