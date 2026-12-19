# apps/desktop/overlay

Transparent, click-through Windows overlay for pointers, arrows, boxes, labels and the visible action ring. Each annotation refers to a captured frame ID and the current window geometry. Clear temporary annotations on completion, navigation or Stop. Rendering lives here; app editing stays in separate tools.

## Implementation status

The overlay is planned in [#30](https://github.com/himanshu231204/bitbot/issues/30). The first end-to-end guidance check uses the VS Code Terminal menu in [#34](https://github.com/himanshu231204/bitbot/issues/34), with stale-frame rejection tracked in [#33](https://github.com/himanshu231204/bitbot/issues/33). [#78](https://github.com/himanshu231204/bitbot/issues/78) tracks the separate native click acceptance test, including post-click verification and Stop.

## Desktop drawing (first slice)

BitBot draws on the real desktop with this folder's render-only page. It is a small slice that does not include the pointer ring from [#30](https://github.com/himanshu231204/bitbot/issues/30): that stays with the pointer-engine plan (`pointer-overlay.ts`, `overlay/pointer.*`). The two are meant to share the window helper later.

- **What it draws.** Diagrams from `draw_diagram` (boxes and arrows on the monitor the bar is on) and shapes from the `draw_on_screen` tool: `arrow`, `box`, `ellipse`, `highlight`, `stroke` and `text` in six colours, 24 per call and 48 on screen. Shape coordinates are 0 to 1000 across the whole captured frame, so the model never works in pixels.
- **Who decides.** Electron main (`main/desktop-drawing.ts`). The worker's shapes are a proposal: main requires a known frame recorded in the last 15 seconds on the same monitor layout, maps the shapes to physical pixels of the virtual desktop (negative origins are fine), and refuses shapes that fall only in a gap between monitors. The overlay page receives paint commands only. It has no input, network or way to ask main for anything.
- **Windows.** One `BrowserWindow` per monitor that has shapes (`main/desktop-overlay.ts`, `main/overlay-window.ts`): transparent, frameless, non-focusable, always on top, shown with `showInactive()`. Capture protection and click-through are set and checked before the window is placed or shown. If protection cannot be confirmed nothing is shown and the tool reports failure.
- **DPI.** Each window scales physical pixels by its real size (`geometry.js`), not by a guessed scale factor, so 100%, 150% and mixed layouts land on the same spot.
- **Clearing.** Stop, session end or failure, a monitor change, the `clear_annotations` tool, a new `replace` drawing, a 90-second time limit and the `Ctrl+Alt+Shift+C` hotkey, which is registered only while something is drawn.
- **Turn it off.** Set `BITBOT_DESKTOP_DRAW=0`; diagrams then stay in the bar's canvas. It is on by default on Windows, and `BITBOT_DESKTOP_DRAW=1` enables it on other systems for development.
- **Not done.** Anchoring a drawing to a UI Automation element (that is `show_annotation`, planned in #30/#31); dragging or editing nodes on the overlay (click-through means editing stays in the bar canvas); a settings toggle in the bar. Windows hardware checks for 150% scale, a second monitor, hot unplug and capture exclusion are still to be run.
