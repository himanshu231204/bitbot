# Compact BitBot voice bar (#81) — design

## Intent
Make the Windows desktop assistant unobtrusive during voice interaction while retaining typed commands, visible consent state, immediate Stop and the existing editable canvas. Use the interaction pattern of compact listening and expanded typing demonstrated in the official Skydive docs, with a visually distinct BitBot layout, not a copy.

## Approach
- Reuse the existing React `Bar` and Electron window rather than a second renderer or a new desktop shell. This preserves audio, worker lifecycle, existing task/consent gates, and the sandboxed preload.
- A separate voice-only native window would require another IPC surface, focus and state synchronization; reject it for this slice.
- The existing fixed 560 × 280 window has useful controls but shows too much at once; retain their functionality, reorganize into progressive disclosure.

## UI and asset requirements
- Use the **existing original mascot**: `assets/bitbot-logo.png` is the source artwork and `assets/icons/bitbot-64.png` is its generated, already-imported renderer asset. Use that local PNG in both views (24 DIP compact, 32 DIP expanded); no generic replacement, remote asset, new generated image, or modified logo.
- Compact view: original mascot, readable session status, separate microphone and screen-sharing status, Start/End, Mute, Pause/Resume sharing, Stop and an Expand control. Keep these controls accessible and visible while capture or speech is active; no hidden background listening by default.
- Expanded view: the same controls plus typed input, transcript, optional settings (memory, credential management) and editable canvas. Open typing on demand; automatically expand for a required key or incoming diagram. Preserve draft, transcript and canvas edits when switching views. An explicit keyboard-accessible Collapse button returns to compact.
- Status represents real state: idle, connecting/listening, working, speaking, paused sharing and recoverable error. Separate sharing and mic labels remain truthful even while working or speaking. Do not present fictional review/takeover as available.
- Keep BitBot's black/mint palette, original mascot, Segoe UI and clear focus rings. Avoid a visually identical proprietary UI.
- Electron main owns position, size, visibility and global shortcut. Prefer an unobtrusive top-of-work-area position on the active display, constrain bounds to available work area, keep focus in the user's app unless the user explicitly invokes BitBot. Do not let renderer specify coordinates or arbitrary sizes.
- Default shortcut `Ctrl+Shift+Space`: reveal/focus BitBot from other apps; when already focused and idle, hide it; during an active/pending session, retain the visible compact surface. Register only for this process, handle a registration conflict without disabling normal controls, unregister on quit. The user can always end capture explicitly.
- Keep local double-Escape and Stop semantics unchanged. Preserve capture protection and origin checks. No permission changes or native action authorization changes.

## Boundary
Main already includes a pointer overlay foundation and desktop actions. #30 and #33 own trusted live pointer activation and stale observations, #34 owns the VS Code Windows guidance acceptance, #98 owns global emergency Stop, and #37–39 own takeover/review behavior. Do not wire an unvalidated pointer, duplicate the overlay, or bypass these owners. Reserve the bar status area for those results once a trusted lifecycle exists. #18 is the real-provider acceptance dependency; no claim of Windows/Gemini verification from synthetic tests.

## Acceptance
- Verify compact/expanded keyboard operation and focus, distinct mic/screen status, Stop while working/speaking, and honest recoverable errors.
- Keep credentials only in the existing form/main storage: required key forces expanded, key is never displayed after save.
- Diagram expands automatically; collapsing/reopening retains local edits and draft, and stale task result cannot reopen old guidance.
- Test shortcut reveal, hidden idle, active-session visibility, unavailable accelerator and cleanup; keep main window capture protected.
- Run existing root, Python, desktop/renderer and E2E suites; attach synthetic compact and expanded screenshots if a display is available. Real Windows physical scaling at 100%, 150%, 200%, screen-reader, mixed monitors and VS Code acceptance remain explicit manual checks.

This document scopes the UI slice of #81; do not close #81 until dependent acceptance is complete.
