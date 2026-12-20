# Windows native input design

Refs #37. First implementation slice of the Vani feature-gap roadmap.

## Intent
A user who has explicitly allowed desktop input can ask BitBot to type a short text into the focused editor, navigate with a limited keyboard shortcut, or scroll, without leaving the existing continuous Gemini Live session. Electron main remains the authority; the model never has arbitrary OS input, PowerShell, or access to a native identity.

## Approaches
- Extend the existing read_screen -> typed proposal -> ScreenActions -> fixed PowerShell host pattern (selected). Reuses main-owned snapshot, consent, cancellation, fresh UIA resolution, and the bridge result path.
- Inject through an arbitrary Python keyboard/mouse package. Rejected because it bypasses the established trusted main gate and complicates cancellation.
- Browser-only keyboard actions. Rejected for this Windows-native slice; dedicated browser integration belongs in #40.

## Scope and constraints
- Windows 11 opt-in preview. Existing separate actions and click permission must not be broadened silently: update the native input consent copy to clearly cover clicking, typing, navigation and scrolling; default deny. No extra dependency, elevation, new provider, clipboard use, or shell strings.
- Keep the worker protocol version 0 additive; validate every proposal in Python and Node. One precise schema message, desktop_input, uses a discriminated input variant: type_text (1–256 Unicode code points, no control characters, CR/LF or bidi controls), press_key (Tab, Shift+Tab, Left, Right, Up, Down, Home, End), scroll (up/down, 1–3 page increments). No Enter, deletion, modifier combinations beyond Shift+Tab, or submission shortcuts in this slice.
- read_screen returns a generic indication of whether a supported focused edit control is available, bound to the same snapshot ID. Keep native identity and control values inside main; do not expose them in the model-facing detail or timing/logs. Capture focused-control identity separately from the existing read-only UIA tree; never read ValuePattern.Value or document text.
- For the initial pilot, allow only explicitly supported local editor surfaces (Notepad and a synthetic Windows fixture); fail closed when process identity or target type cannot be verified. Other apps and browsers can be evaluated later. Reject password/protected/disabled/read-only/unknown controls and unsupported focus, not merely fields with suspicious names. Focused target may be an Edit or supported Document with independently verifiable writable state.
- Every proposal binds call_id, active task, based_on_frame_id (as in existing click contract), and latest snapshot_id; one snapshot permits one attempt. Reject stale/foreign IDs, superseded read, expired snapshot, changed window/control, paused sharing, denied consent, busy action, or Stop.
- The fixed native host receives JSON over stdin, rechecks foreground HWND/PID and focused runtime ID, process allowlist, writable/non-password state before dispatch. Use UIA SetValue only when exact semantics are safe, or bounded Unicode SendInput with explicit key-up pairs; prefer insertion without reading existing text. Do not paste or emit a command. Recheck focus immediately before any input batch. Scroll means page navigation by safe PageUp/PageDown on the same supported focused target. Abort cancels the host; already-dispatched input cannot be undone. Never claim cancellation rolled it back.
- Return tool_result on original call ID. Distinguish dispatch accepted by Windows from verified goal completion; use not_verified when no independent evidence exists, blocked when no input occurred, cancelled or failed on abort/error. Do not retry ambiguous input.
- Keep global Stop, subsequent request and sharing revocation behavior, existing click/draw, and fake session compatible. Hardware validation on a disposable Windows Notepad/fixture and no private content.

## Non-goals
Full control of arbitrary apps, passwords, shell, keyboard submission, unsafe shortcuts, drag, browser automation, task parallelism, physical takeover hooks, or finishing all of #37. Do not close #37 for this slice.

## Acceptance
- Schema valid/invalid fixtures pass in Node and Python; worker rejects malformed variants and correlates results; ADK exposes the tool with correct description and no new tool authority.
- Unit tests show valid input dispatch once, denied consent, stale snapshot, wrong task, changed foreground/focus, blocked control, unsafe keys/text, double use of snapshot, concurrent click/input and cancellation with no stale dispatch. Unknown outcome is never retried or labeled verified.
- Windows smoke verifies synthetic text and navigation; document physical hardware checks separately. No payload text, credentials, window identity or raw control values in status/timing logs.
- One focused implementation PR based on main; include CHANGELOG, docs, test commands/results and honest remaining checks.
