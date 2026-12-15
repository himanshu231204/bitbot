# Bar and canvas UI spec (M1)

This is the behaviour contributors build against for the bar (#14) and the canvas (#15). Colours and sizes are already in `apps/desktop/renderer/styles.css`. A screenshot of the scaffold is in the PR that added this page. A Figma file is not required: change this page in your PR when the design changes.

## The bar

A small, always-available window (560 × 220 by default). Left to right:

| Element | ID | Behaviour |
| --- | --- | --- |
| Logo and title | — | Static |
| Status line | `#status` | One short sentence. `role="status"`, `aria-live="polite"` |
| Start / End session | `#session` | Starts the worker and live capture; ends both |
| Mute | `#mute` | Stops sending mic audio. Screen sharing keeps running. `aria-pressed` reflects the state |
| Stop | `#stop` | Cancels the current task, keeps the session open. Enabled only while a task is running |
| Text box | `#ask-text` | Type a request instead of speaking. Enter sends. Works while BitBot is speaking |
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

- The sharing indicator is visible whenever screen frames or mic audio leave the machine. It never hides while capture runs.
- Before the first session the bar shows once, in plain words, that the screen and microphone go to Google during a session and that listening time is billed. The user must confirm.
- Error text never includes stack traces, API keys, file paths with the user name, or raw model output.

## The canvas

Opens next to the bar when a `diagram` arrives, in its own window or a panel (implementer's choice, note it in the PR).

- Nodes are rounded boxes with a label; edges are arrows. Layout comes from the diagram's positions; if a node has none, place it left-to-right in input order.
- The user can drag nodes. Edges stay attached to their nodes while dragging and after drop.
- The user can rename a node (double-click or F2), delete a node or edge (Delete), and undo (Ctrl+Z).
- A user edit is sent to main as the new diagram (`diagramEdited`). The next model turn sees that version, not the old one.
- A newer diagram from the model for the **same** task replaces the canvas. A diagram from an old task never does (main drops it first).
- An invalid diagram (for example an edge to a missing node) is not drawn. The status line shows a recoverable error and the previous diagram stays.

## Keyboard

| Key | Action |
| --- | --- |
| Esc, Esc within 1 second | Stop the current task (same as the Stop button) |
| Ctrl+Shift+Space | Start or end session (global shortcut, configurable later) |
| Ctrl+M | Mute / unmute |
| Tab / Shift+Tab | Move between controls in a visible order |
| Enter | Send the text box |
| Arrow keys | Move the focused node by 8 px (Shift: 32 px) |

A single Esc does nothing, so it can't stop a task by accident.

## Accessibility

- Every control has a visible label or `aria-label`, and a visible focus ring (`:focus-visible`).
- Text contrast is at least 4.5:1 on the panel colour. The colours in `styles.css` meet this; check new ones.
- Status changes are announced through `#status`. Don't announce every partial transcript, only final ones.
- Respect `prefers-reduced-motion`: no animated pointer trails or pulsing when it is set.
- The UI works at 100%, 150% and 200% Windows display scaling.

## Colours

From the mascot (`assets/bitbot-logo.png`):

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#0b1210` | Window background |
| `--panel` | `#121c19` | Bar and canvas panels |
| `--line` | `#22322d` | Borders, edges |
| `--text` | `#e8f3ef` | Main text |
| `--muted` | `#9db3ab` | Secondary text |
| `--mint` | `#6ef0b4` | Focus ring, sharing dot, selected node |
| `--green` | `#149a5a` | Button hover border. As a fill, put `--bg` text on it (5.2:1), not `--text` (3.2:1) |
| `--danger` | `#ff6b6b` | Stop, errors |

Font: Segoe UI (system font on Windows), falling back to system-ui.
