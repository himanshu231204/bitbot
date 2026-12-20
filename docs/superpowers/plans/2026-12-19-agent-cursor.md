# BitBot Agent Cursor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the guide pointer into an arrow cursor with a "BitBot" tag that travels between controls along a curve at three speeds and pulses once on arrival.

**Architecture:** The main-side `PointerOverlay` keeps a painted window visible when the next show is for the same display, so the renderer can move the existing cursor. Every other transition hides the window and clears it as today. The renderer (`overlay/pointer.js`) draws the new glyph, runs curved travel with a duration based on distance, and pulses the ring.

**Tech Stack:** Electron 45 main process (TypeScript), a plain-JS overlay renderer with SVG, `node --test` for main, Vitest + jsdom for the renderer.

**Spec:** `docs/superpowers/specs/2026-12-19-agent-cursor-design.md`

## Global Constraints

- Never click, type or move the system mouse; the overlay stays unwired from the production app and worker.
- Speeds: `"deliberate" | "balanced" | "fast"`, default `"balanced"` when missing. Duration clamps: Deliberate 350–900 ms, Balanced 200–550 ms, Fast 120–300 ms.
- Curve: quadratic, control point about 15% of the distance off the straight line, ease-in-out. Pulse lasts about 300 ms.
- Glyph is about 12×19 DIP with a dark outline, plus a "BitBot" pill tag below and right of it, in BitBot's brand colours (mint `#6ef0b4`, near-black `#08110e`, off-white `#e8f3ef`, from `apps/desktop/renderer/src` and the mascot icon); the overlay's ring and label move to the same colours. It must not copy any other product's look.
- Keep #114/#117 safety: opacity 0 until the current paint is acknowledged (except an in-place same-display update, which is already visible), ack on the second animation frame, generation fencing, 500 ms paint deadline from readiness.
- After a clear, Stop, abort, timeout, failure or a show on another display, the cursor enters fresh from 24 px down-left of its target. It never starts at a stale target.
- Reduced motion: no travel or pulse; the cursor appears at the target.

## Review Focus

- A new show on the same display while the previous show is still waiting for its ack must not travel. It hides and enters fresh (test in Task 1).
- A show after the previous one was aborted or cleared must enter fresh, never from the old target (tests in Tasks 1 and 2).
- A `speed` that is present but not one of the three values is rejected as `invalid_target`, not silently defaulted (test in Task 1).
- Travel near a display edge must keep every frame's tip inside the viewport (test in Task 2).
- Travel of zero distance (the same target again) uses the minimum duration, with no NaN in the transform (test in Task 2).

---

### Task 1: Speed field and in-place same-display updates in the manager

**Files:**

- Modify: `apps/desktop/main/pointer-types.ts`
- Modify: `apps/desktop/main/pointer-overlay.ts`
- Test: `apps/desktop/test/pointer-overlay.test.mjs`

**Interfaces:**

- Produces: `export type CursorSpeed = "deliberate" | "balanced" | "fast";` in `pointer-types.ts`. The show variant of `PaintCommand` gains `speed?: CursorSpeed`. The cleaned command that main sends always carries `speed` (defaulted to `"balanced"`), and the renderer relies on that.
- Produces: `ActivePaint` gains `painted: boolean` (true once `onPainted` succeeded).

- [ ] **Step 1: Write the failing tests** in `pointer-overlay.test.mjs`:
  - `"speed defaults to balanced and only known speeds pass"`: `show(h, command())` sends `speed: "balanced"` (read from `paints(w)[0][1].speed`). `{ ...command(2), speed: "fast" }` sends `"fast"`. `{ ...command(3), speed: "warp" }` resolves `{ ok: false, reason: "invalid_target" }`.
  - `"same_display_after_ack updates in place"`: show `command(1)` on `left`, ack it, then show `command(2)` on `left`. Assert no `["hide"]` call after the first ack, the window's `opacity` stays `1`, no `clear` paint was sent between the two shows, `paints(w).length === 2`, and after acking `command(2)` the result is `{ ok: true }`.
  - `"same_display_before_ack enters fresh"`: show `command(1)` on `left` without acking, then show `command(2)` on `left`. Assert the first resolves `superseded`, a `["hide"]` call came between them, and `opacity` is `0` until `command(2)` is acked.
  - `"other_display or after clear enters fresh"`: after an acked show on `left`, a show on `right` hides `left`. After an acked show on `left`, then `clear(2)` and `show(command(3))`, assert `opacity` is `0` until the ack.
- [ ] **Step 2: Run** `npm run build -w @bitbot/desktop && node --test apps/desktop/test/pointer-overlay.test.mjs`. Expected: the four new tests FAIL.
- [ ] **Step 3: Implement.** In `validCommand`, accept `speed === undefined` or one of the three values. In `show`, copy `speed: command.speed ?? "balanced"` into `clean`. Before `this.endActive("superseded")`, if `this.active` has `painted && settled`, its `entry` is the new command's entry, and the window `isVisible()`, hand over in place: detach the old abort listener, set `this.active = null` without hiding or sending clear, and mark the new paint `inPlace`. On an `inPlace` dispatch, skip `setOpacity(0)` and `showInactive()` but keep every `validWindow` and deadline check. Set `active.painted = true` in `onPainted` just before `finish`.
- [ ] **Step 4: Run** the same command. Expected: all pass, including the existing tests.
- [ ] **Step 5: Commit** `feat(desktop): cursor speed and in-place same-display pointer updates`.

### Task 2: Arrow cursor, tag, curved travel and arrival pulse in the renderer

**Files:**

- Modify: `apps/desktop/overlay/index.html` (new glyph, tag group `#pointer-tag`, pulse rect `#pointer-pulse`)
- Modify: `apps/desktop/overlay/pointer.css` (glyph, tag and pulse styles, plus forced-colors rules for each)
- Modify: `apps/desktop/overlay/pointer.js`
- Test: `apps/desktop/test/renderer/pointer-overlay.test.ts`

**Interfaces:**

- Consumes: the show command's `speed` from Task 1.
- Produces: pure helpers inside the IIFE: `travelDuration(distance, speed) -> ms`, `curvePoint(begin, control, end, t) -> {x, y}`, `controlPoint(begin, end, width, height) -> {x, y}`.

- [ ] **Step 1: Write the failing tests** in `pointer-overlay.test.ts`, extending the existing frame-stepping harness:
  - `"draws the BitBot arrow and tag"`: after the first frame, `#pointer-tag text` reads `"BitBot"` and `#pointer-tip path` exists.
  - `"travels from the previous target when shown again without a clear"`: show gen 1 at (100,60) and finish it. Show gen 2 at (200,30), speed `"balanced"`. At the first frame of gen 2 the tip transform is `translate(100 60)`. At a midpoint frame it is neither endpoint and not on the straight line between them. At ≥550 ms it is `translate(200 30)`. The annotation stays `visible` throughout.
  - `"speeds clamp duration"`: for a distance of 40 px, `"fast"` reaches the target by 120 ms, and `"deliberate"` has not reached it at 300 ms but has by 900 ms.
  - `"edge travel stays inside the viewport"`: travel from (230,110) to (10,110) on the 240×120 viewport; every frame's tip x is in [0,240) and y in [0,120).
  - `"zero distance uses the minimum duration without NaN"`: show the same target twice; no transform contains `NaN`, and the tip sits at the target by 200 ms.
  - `"pulse once on arrival, none in reduced motion"`: `#pointer-pulse` is visible just after arrival and hidden by arrival + 300 ms. With reduced motion it is never visible, and the first frame is already at the target.
  - `"after clear the next show enters fresh"`: keep the existing #117 test. The tip starts at `translate(176 54)`.
- [ ] **Step 2: Run** `cd apps/desktop && npx vitest run --config vitest.config.mts test/renderer/pointer-overlay.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** On a show, travel only when `previous` is set and the annotation is visible; then don't call `hide()`, just update the ring and label on the first frame. Otherwise do the fresh entry as today. Use these per-speed values for the duration:

```js
const SPEEDS = { deliberate: [350, 900, 1.0], balanced: [200, 550, 2.0], fast: [120, 300, 4.0] }; // [min ms, max ms, px per ms]
const travelDuration = (d, s) => {
  const [lo, hi, v] = SPEEDS[s] ?? SPEEDS.balanced;
  return Math.min(hi, Math.max(lo, d / v));
};
```

The control point is the midpoint offset by 0.15 × distance along the perpendicular. Pick the side whose control point lies inside the viewport, else the other side, then clamp it into the viewport. Ease with `t < .5 ? 4t³ : 1 − (−2t + 2)³ / 2`. Keep the second-frame ack unchanged.

- [ ] **Step 4: Run** the same command and `npm test -w @bitbot/desktop`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(desktop): BitBot arrow cursor with curved travel and arrival pulse`.

### Task 3: Docs, smoke and changelog

**Files:**

- Modify: `apps/desktop/overlay/README.md`, `CHANGELOG.md` (Unreleased → Added)
- Modify: `apps/desktop/test/fixtures/pointer-smoke/main.cjs`

**Interfaces:**

- Consumes: Tasks 1–2.

- [ ] **Step 1:** In the smoke fixture, after the first acked show, add a second show on the same display at another target with `speed: "fast"` and no clear in between. Assert `{ ok: true }`, the window stayed visible with opacity 1, and the label updated. Keep the existing clear-then-show check.
- [ ] **Step 2:** Describe the cursor, the speeds, in-place travel and fresh entry in the overlay README, and add one CHANGELOG line.
- [ ] **Step 3: Run** `npm run typecheck -w @bitbot/desktop`, `npm test -w @bitbot/desktop`, `npx prettier --check` on the changed files, and `node --check apps/desktop/test/fixtures/pointer-smoke/main.cjs`. Expected: all clean. The Windows smoke runs in CI.
- [ ] **Step 4: Commit** `docs(desktop): document the agent cursor; extend the Windows smoke`.
