# BitBot agent cursor (look and move)

Status: approved 2026-12-19; updated 2026-12-21 to use the tag-free dark classic arrow cursor. Builds on the pointer overlay foundation (#114, #117), part of #30.

## Intent

The user wants BitBot's guide pointer to feel like a real cursor, the way Skydive's does: a pointer that travels across the screen to the control it means, rather than a static highlight. This change is only about how the pointer looks and moves. It never clicks. Clicking stays with #78, which will reuse this cursor so its look does not change when it starts acting.

## Goals

- An arrow cursor about the size of the Windows default pointer, in BitBot's brand green (mint `#6ef0b4` on near-black `#08110e`), with a small "BitBot" tag beside it so it is never mistaken for the user's own mouse.
- When BitBot points again while its cursor is still showing, the cursor travels from where it last pointed to the new control along a gentle curve.
- Three travel speeds, Deliberate, Balanced (default) and Fast, matching the speeds in [docs/design.md](../../design.md#visible-cursor-and-user-takeover).
- One pulse around the control when the cursor arrives.
- Reduced motion: no travel or pulse; the cursor appears at the target.

## Non-goals

- Clicking, typing or moving the system mouse (#78).
- A settings screen for speed. The speed travels in the paint command, and callers pass the default for now.
- Wiring to the worker or the production app. The overlay stays unwired, as in #114.

## Anti-goals

- A cursor the user could confuse with their own pointer.
- Copying Skydive's or another product's look.
- A cursor that starts at a stale target after Stop or a clear. #117 fixed this, and it must stay fixed.

## Constraints

- Keep #114's safety model: content-protected, click-through, non-focusable windows; generation fencing; paint acknowledged on the second animation frame; opacity zero until the current paint is acknowledged; the 500 ms paint deadline from readiness.
- Travel only while the cursor is visibly showing on the same display. After a clear, Stop, timeout, failure or a show on another display, the cursor enters fresh near its target.
- Label and ring placement keep their current rules.

## Approaches

1. **Overlay-drawn cursor that persists between steps (chosen).** Main keeps a painted window visible when the next show is for the same display. The renderer moves the existing cursor along a curve. This is a contained change to the overlay and its manager, and it reuses all of #114's fencing.
2. **Move the real system pointer without clicking.** This looks the most real, but it takes the user's mouse away. That is exactly the takeover problem #78 must solve first, so it is out for now.
3. **Restart from an offset on every show.** This is what the overlay does today. It never shows travel between controls, so it misses the point of the request.

## Design

- **Paint command:** add `speed: "deliberate" | "balanced" | "fast"` to the show command. Main validates it and defaults to `"balanced"` if it is missing.
- **Manager (main):** a show that supersedes a settled, visible show on the same display updates the window in place. It does not hide the window or send a clear, and it keeps opacity at 1, so the renderer may travel. Every other supersede, and every clear, abort, timeout or failure, hides the window and clears it as today.
- **Renderer:** a standard dark arrow glyph (~13×21 DIP, near-black `#0b0d12` with a crisp white outer rim and soft drop shadow) with no tag beside it. Travel follows a quadratic curve whose control point sits about 15% of the distance off the straight line, with ease-in-out. Duration scales with distance and is clamped per speed: Deliberate 350–900 ms, Balanced 200–550 ms, Fast 120–300 ms. On arrival the ring pulses once: its stroke grows and fades over about 300 ms. Reduced motion places the cursor at the target with no pulse.
- **Fresh entry:** with no visible previous cursor, it enters from 24 px down-left of the target, as today.

## Left to the builder

The exact glyph path and tag styling within the mint palette, the curve side (pick the side away from the screen edge), and the test split between manager and renderer tests.
