// Paints the shapes main sends. Render only: no input, no network, no way to
// ask main for anything. Text goes in through textContent, never as markup.
(function () {
  "use strict";
  const SVG = "http://www.w3.org/2000/svg";
  const COLORS = {
    mint: "#3ee6b0",
    red: "#ff5c6c",
    yellow: "#ffd23f",
    blue: "#5aa9ff",
    white: "#f4f6f8",
  };
  const MAX_SHAPES = 64;
  const root = document.getElementById("canvas");
  const geometry = globalThis.BitBotGeometry;

  function el(name, attrs) {
    const node = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    return node;
  }

  function label(text, x, y, color, anchor) {
    const t = el("text", {
      x,
      y,
      fill: color,
      "text-anchor": anchor || "start",
      "font-size": 18,
      "font-family": "Segoe UI, system-ui, sans-serif",
      "font-weight": 600,
      stroke: "#000000",
      "stroke-opacity": 0.55,
      "stroke-width": 4,
      "paint-order": "stroke",
    });
    t.textContent = String(text)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .slice(0, 60);
    return t;
  }

  function paint(payload) {
    if (!payload || !payload.origin || !Array.isArray(payload.shapes)) return;
    const o = payload.origin;
    if (!(o.width > 0 && o.height > 0)) return;
    const scale = geometry.makeScale(o, window.innerWidth, window.innerHeight);
    const strokeWidth = Math.max(
      3,
      4 * Math.min(scale.sx, scale.sy) * (window.devicePixelRatio || 1),
    );
    root.replaceChildren();
    const point = (x, y) => geometry.localPoint(scale, x, y);
    for (const s of payload.shapes.slice(0, MAX_SHAPES)) {
      const color = COLORS[s.color] || COLORS.mint;
      const g = el("g");
      if (s.kind === "box" || s.kind === "ellipse" || s.kind === "highlight") {
        const [x, y] = point(s.x, s.y);
        const w = s.w * scale.sx;
        const h = s.h * scale.sy;
        if (s.kind === "ellipse") {
          g.append(
            el("ellipse", {
              cx: x + w / 2,
              cy: y + h / 2,
              rx: w / 2,
              ry: h / 2,
              fill: "none",
              stroke: color,
              "stroke-width": strokeWidth,
            }),
          );
        } else if (s.kind === "highlight") {
          g.append(
            el("rect", {
              x,
              y,
              width: w,
              height: h,
              rx: 6,
              fill: color,
              "fill-opacity": 0.3,
              stroke: "none",
            }),
          );
        } else {
          g.append(
            el("rect", {
              x,
              y,
              width: w,
              height: h,
              rx: 10,
              fill: s.inside ? "#0b1013" : "none",
              "fill-opacity": s.inside ? 0.82 : 1,
              stroke: color,
              "stroke-width": strokeWidth,
            }),
          );
        }
        if (s.label) {
          g.append(
            s.inside
              ? label(s.label, x + w / 2, y + h / 2 + 6, "#f4f6f8", "middle")
              : label(s.label, x, Math.max(18, y - 8), color),
          );
        }
      } else if (s.kind === "arrow") {
        const [x1, y1] = point(s.x1, s.y1);
        const [x2, y2] = point(s.x2, s.y2);
        const head = geometry.arrowHead(x1, y1, x2, y2, 14 + strokeWidth * 2);
        g.append(
          el("line", {
            x1,
            y1,
            x2: (head[1][0] + head[2][0]) / 2,
            y2: (head[1][1] + head[2][1]) / 2,
            stroke: color,
            "stroke-width": strokeWidth,
            "stroke-linecap": "round",
          }),
        );
        g.append(el("polygon", { points: head.map((p) => p.join(",")).join(" "), fill: color }));
        if (s.label) g.append(label(s.label, (x1 + x2) / 2, (y1 + y2) / 2 - 10, color, "middle"));
      } else if (s.kind === "stroke") {
        const pts = s.points.map(([x, y]) => point(x, y).join(",")).join(" ");
        g.append(
          el("polyline", {
            points: pts,
            fill: "none",
            stroke: color,
            "stroke-width": strokeWidth,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );
      } else if (s.kind === "text") {
        const [x, y] = point(s.x, s.y);
        g.append(label(s.text, x, y, color));
      } else {
        continue;
      }
      root.append(g);
    }
  }

  if (window.bitbotOverlay) window.bitbotOverlay.onPaint(paint);
})();
