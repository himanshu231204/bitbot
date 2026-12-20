# Bar and canvas UI spec (M1)

This is the behaviour contributors build against for the bar (#14) and the canvas (#15). Colours are already in `apps/desktop/renderer/src/styles.css`. Components come from shadcn/ui and the other open-source tools in [ui-stack.md](ui-stack.md). A screenshot of the scaffold is in the PR that added this page. A Figma file is not required: change this page in your PR when the design changes.

## The bar

A floating, always-on-top BitBot window starts compact (520 × 180 DIP), with the original local mascot. Expand reveals typed requests, memory, key settings, transcript and canvas (720 × 640 DIP); both modes are bounded by the display work area. The core controls and privacy indicators remain at the top. Required key setup and a new diagram automatically expand the view, unless the diagram is already drawn on the desktop overlay. Collapse keeps drafts and canvas edits.

| Element | ID | Behaviour |
| --- | --- | --- |
| Logo and title | — | Static |
| Status line | `#status` | One short sentence. `role="status"`, `aria-live="polite"` |
| Screen status | `#screen-status` | Independent `role="status"` indicator: `"Sharing all displays with Gemini"` / `"Sharing all displays with the local test worker"`, `"Screen sharing paused"`, or `"Screen off"` |
| Mic status | `#mic-status` | Independent `role="status"` indicator: `"Mic live · Gemini"` / `"Mic live · the local test worker"`, `"Mic muted"`, or `"Mic off"` |
| Start / End session | `#session` | Starts the worker and live capture; ends both |
| Pause / Resume sharing | `#share` | Toggles screen capture without muting the mic or blocking typed input. Reads `"Pause sharing"` when active, `"Resume sharing"` when paused (`aria-pressed="true"`), or `"Screen off"` (disabled) when off |
| Mute | `#mute` | Stops sending mic audio and drains queued audio. Screen sharing keeps running. `aria-pressed` reflects the state. In a session without the mic it reads `"Mic off"` and is disabled |
| Stop | `#stop` | Cancels the current task, keeps the session open. Enabled while a task is running or speech is playing |
| Expand / Collapse | `#bar-expand` | Switch presentation; required key setup remains expanded |
| Text box | `#ask-text` | Type a request instead of speaking. Enter sends. Works while BitBot is speaking or screen sharing is paused |
| Notice line | `#notice` | `role="alert"` for errors and safe fixed-string media notices (reconnect state, dropped chunk/frame counts, discontinuity resets). Never renders raw model or payload text |
| Footer | `#about` | Version, Electron version, platform |

### Status line states

| State | Text | Indicators |
| --- | --- | --- |
| Idle | "Not sharing. Start a session to talk to BitBot." | Session button says Start |
| Starting | "Connecting…" | Buttons disabled except End |
| Listening | "Listening · sharing your screen" | Green sharing dot visible, mic level shown when not muted |
| Muted | "Muted · sharing your screen" | Mute pressed |
| Working | "Drawing…" or the model's short action | Stop enabled |
| Speaking | Live caption of BitBot's speech | Stop enabled |
| Error (recoverable) | Plain cause and next step, e.g. "Gemini key missing. Add it in Settings." | Red text, the session can be retried |

Rules:

- Screen and mic sharing status are shown in separate indicators (`#screen-status` and `#mic-status`) so Pause sharing, Mute, and mic failures stay unambiguous. Neither hides while capture runs.
- Before the first session the bar shows once, in plain words, that the screen and microphone go to Google during a session and that listening time is billed. The user must confirm.
- Error and media notice text uses fixed sentences with sanitized counts only: it never includes stack traces, API keys, file paths with the user name, or raw model/media output.

## The canvas

Opens as a panel under the bar's controls when a `diagram` arrives; the expanded presentation is bounded by the display work area. Built with React Flow (`@xyflow/react`), which handles dragging and keeps edges attached. Code: `apps/desktop/renderer/src/canvas/`.

- Nodes are rounded boxes with a label; edges are arrows. The v0 diagram schema has no node positions (only `id` and `label`), so the canvas lays nodes out itself, left to right in input order, and keeps the user's moves locally. Sending positions to the model and back needs a schema change in `diagram.v0.schema.json` and both validators (Node and Python), with fixtures; do that in its own PR.
- The user can drag nodes. Edges stay attached to their nodes while dragging and after drop.
- The user can rename a node (double-click or F2; Enter keeps the name, Escape cancels, an empty name keeps the old one). Arrow keys move the focused node.
- Not built yet: delete a node or edge (Delete), undo (Ctrl+Z), and sending a user edit to main as the new diagram (`diagramEdited`) so the next model turn sees that version. Sending edits to the worker needs a contract change in `message.v0.schema.json` and both validators, with fixtures; do it in its own PR. Until then edits stay on the canvas.
- A newer diagram from the model for the **same** task replaces the canvas. A diagram from an old task never does (main drops it first).
- An invalid diagram (for example an edge to a missing node) is not drawn. The status line shows a recoverable error and the previous diagram stays.
- A new session clears the canvas.

## Keyboard

| Key | Action |
| --- | --- |
| Esc, Esc within 1 second | Stop the current task (same as the Stop button) |
| Ctrl+Shift+Space | Reveal/focus BitBot; hide only when focused and idle (global shortcut; macOS Control+Space) |
| Ctrl+M | Mute / unmute |
| Tab / Shift+Tab | Move between controls in a visible order |
| Enter | Send the text box |
| Arrow keys | Move the focused node by 8 px (Shift: 32 px) |

A single Esc does nothing, so it can't stop a task by accident.

## Accessibility

- Every control has a visible label or `aria-label`, and a visible focus ring (`:focus-visible`).
- Text contrast is at least 4.5:1 on the panel colour. The colours in `styles.css` meet this, including the button fills; check new ones.
- Status changes are announced through `#status`. Don't announce every partial transcript, only final ones.
- Respect `prefers-reduced-motion`: no animated pointer trails or pulsing when it is set.
- The UI works at 100%, 150% and 200% Windows display scaling.

## Colours

Black background, with accents from the mascot (`assets/bitbot-logo.png`):

| Token | Value | Use |
| --- | --- | --- |
| `--background` | `#000000` | Window background (black) |
| `--card` | `#000000` | Bar and canvas panels (black) |
| `--border` | `#262626` | Borders, edges |
| `--input` | `#666666` | Text box and outline button borders (3.7:1 on black) |
| `--foreground` | `#e8f3ef` | Main text |
| `--muted-foreground` | `#9db3ab` | Secondary text, placeholders |
| `--primary` / `--ring` / `--mint` | `#6ef0b4` | Primary buttons (black text on it, 14.8:1), focus ring, sharing dot, selected node |
| `--secondary` / `--accent` | `#141414` / `#1c1c1c` | Quiet buttons and hover |
| `--destructive` | `#ff6b6b` | Stop (white text on a 60% fill, 6.6:1), errors |

Font: Segoe UI (system font on Windows), falling back to system-ui.
