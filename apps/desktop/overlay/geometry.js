// Pure maths for the overlay page, kept free of the DOM so Node tests can run it.
// A classic script (not a module) because pages loaded from file:// cannot use modules.
(function (root) {
  "use strict";

  /**
   * The factors that turn physical virtual-desktop pixels into this window's
   * local units. They come from the real window size, never from a guessed
   * scale factor, so 100%, 150% and mixed layouts all land on the right spot.
   */
  function makeScale(origin, innerWidth, innerHeight) {
    return {
      sx: innerWidth / origin.width,
      sy: innerHeight / origin.height,
      ox: origin.x,
      oy: origin.y,
    };
  }

  function localPoint(scale, x, y) {
    return [(x - scale.ox) * scale.sx, (y - scale.oy) * scale.sy];
  }

  /** Points of an arrow head at (x2, y2) pointing away from (x1, y1), in local units. */
  function arrowHead(x1, y1, x2, y2, size) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const spread = Math.PI / 7;
    return [
      [x2, y2],
      [x2 - size * Math.cos(angle - spread), y2 - size * Math.sin(angle - spread)],
      [x2 - size * Math.cos(angle + spread), y2 - size * Math.sin(angle + spread)],
    ];
  }

  const api = { makeScale, localPoint, arrowHead };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.BitBotGeometry = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
