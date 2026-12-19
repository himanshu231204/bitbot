# apps/desktop/overlay

Transparent, click-through Windows overlay for pointers, arrows, boxes, labels and the visible action ring. Each annotation refers to a captured frame ID and the current window geometry. Clear temporary annotations on completion, navigation or Stop. Rendering lives here; app editing stays in separate tools.

## Implementation status

The overlay foundation is implemented; live integration and acceptance remain planned in [#30](https://github.com/himanshu231204/bitbot/issues/30). The first end-to-end guidance check uses the VS Code Terminal menu in [#34](https://github.com/himanshu231204/bitbot/issues/34), with stale-frame rejection tracked in [#33](https://github.com/himanshu231204/bitbot/issues/33). [#78](https://github.com/himanshu231204/bitbot/issues/78) tracks the separate native click acceptance test, including post-click verification and Stop.

## Pointer engine foundation (PR #104, Slice A)

This folder now contains the original BitBot mint guide pointer, clipped ring and plain text label. The bundled renderer receives only paint/clear commands over its isolated preload. It uses local DIP coordinates, a 180 ms animation (or instant reduced motion) and a second animation-frame paint acknowledgment. The main-side `PointerOverlay` creates capture-protected, non-focusable, click-through windows through an injected Electron factory; callers provide validated physical-to-local geometry from `mapTarget`. Caller generations increase on every show/rebuild/clear; an equal or newer clear cancels the active generation. A fresh show requires a strictly newer generation. The manager bounds readiness + paint at 500 ms; stale commands, wrong sender and late acknowledgments do not show or revive an overlay. A window is opacity-zero while awaiting a current paint acknowledgment, then revealed without focus; this is designed to avoid flashing a previously painted marker (native composition remains unverified). The manager rejects navigation, native content-bounds/zoom mismatches, and acknowledgments beyond the monotonic deadline. Unsupported opacity/protection fails closed.

The pure geometry and overlay manager are **not connected to the production app or worker**. Task 3/4 will add trusted provenance and consent/task lifecycle after the foundation, and Task 5 requires Windows acceptance before enabling the feature. No pointer output or OS input is available to the model yet.

Verify with `npm test -w @bitbot/desktop` and `npm run typecheck -w @bitbot/desktop`. On Windows, `npm run smoke -w @bitbot/desktop` also launches a separate synthetic-pointer Electron fixture, checks one protected non-focused window, actual bounds/viewport, rendered CSS/text, repeated paint acknowledgment and clear, and exits without worker or screen capture. It does not prove actual capture exclusion, hardware click-through, screen reader behavior, or mixed-DPI placement; those remain physical acceptance cases (#30/#34/#70).
