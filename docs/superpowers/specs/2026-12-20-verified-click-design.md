# Verified click: the first slice of #78

## Why

BitBot can point at a control, but it cannot act. Issue #78 is the end-to-end
test that proves the click path: a scripted proposal from the worker, a gate in
Electron main, a real Windows click, and success only when the screen shows the
change. This is the first time BitBot moves the user's real mouse, so the
safety rules matter more than the speed.

## Goals

- The worker can propose a click on one control from its latest screen read,
  tied to the active task, the snapshot and the frame it was based on.
- Electron main decides. Right before acting it checks that the task is still
  active, the snapshot belongs to that task and is recent, the same window is
  still in front, and the same control is still there. Any doubt means no click.
- Stop cancels a queued or moving click. A late proposal from a stopped task
  never runs under the next one.
- The real mouse moves to the control along a gentle curve, then clicks. When
  Windows lets BitBot press the control directly (UI Automation Invoke), it
  does that instead of a raw mouse click.
- BitBot reads the screen again and reports success only if the expected change
  shows up. Otherwise it reports "not verified".
- Local monotonic timings for observation, proposal, dispatch and verified
  change, recorded with the existing timing log. No frames or transcripts.

## Non-goals

- The model-facing tool in the Python worker. The scripted fake worker drives
  this slice; the Gemini tool declaration comes in a later change.
- Yielding when the user grabs the mouse (#38), the extra checks for send,
  delete and purchase (#36), typing and scrolling (#37).
- Showing the drawn BitBot cursor beside the real one. The overlay is not yet
  wired into the app.
- Wiring `show_annotation`; it keeps its "not available yet" answer.

## Anti-goals

- A click that lands on a different window or control than the one read.
- A success report without a re-read of the screen.
- Any model or renderer text on a native command line.

## Approaches

1. **Thin slice for #78 (chosen by the user).** One new message, one gate and
   one driver, enough for #78's four cases. Leaves #36's richer policy and
   #37's other actions for later.
2. Build #35, #36 and #37 in order first, then #78. Each piece reviewed on its
   own, but about four PRs before anything clicks.
3. Raw mouse clicks only, no UI Automation Invoke. Simpler, but a click lands
   wherever the pixels are, so a moved window could take it.

## Design

**Contract.** New worker message `click_element` (task-bound):
`call_id`, `based_on_frame_id`, `snapshot_id`, `target.ref`, and
`expect.name`, the name of a control that should be on screen after the
click (1 to 120 characters). `tool_result` gains an optional `outcome`:
`verified`, `not_verified`, `blocked`, `cancelled` or `failed`.

**Main.** A `ScreenActions` service owns the reader, the driver and the gate.
The bridge calls it through optional hooks, the way memory works:
`read_screen` returns the compact control list and a `snapshot_id`;
`click_element` runs the gate, the driver and the verification. Without the
hooks, both keep the "not available yet" answer. The bridge aborts the
in-flight action on Stop or a new task and drops any answer for a task that is
no longer active.

**Gate, in order:** actions enabled (Windows, `BITBOT_DESKTOP_ACTIONS=1`,
screen consent) → no other click in flight → snapshot is the latest, from this
task, at most 10 s old → fresh UI Automation read finds the same window,
process and control (the existing `UiaReader.resolve` rules) → not cancelled.
Failing any step answers `blocked` (or `cancelled`) with a reason the model can
say, and nothing moves.

**Driver.** A fixed PowerShell host (`uia-click.ps1`) reads one JSON request on
stdin: window id, process id, the control's runtime id, name and type, and a
move duration. It confirms the window is still in front, finds the control by
runtime id, moves the cursor along a curve to its centre, then uses Invoke if
the control supports it, or a left click at the centre if not. It answers with
a fixed result, never native error text. The runtime id stays in main.

**Verification.** Main re-reads the window every 150 ms for up to 2 s. A control
named `expect.name` that was not in the snapshot the click was based on →
`verified`. Otherwise `not_verified`, so a name that was already showing never
counts as proof.

**Timings.** New stages `screen_observed`, `action_proposed`,
`input_dispatched`; the existing `verified_action` marks the verified change.

**Proof.** Linux unit tests cover the gate, the bridge path and the contract.
A Windows-only smoke (`test/fixtures/click-smoke`) opens a window whose button
"Turn on" renames itself "Turn off", and runs the valid, stale, focus-changed
and Stop cases through the real reader and driver on GitHub's Windows runner.

## Left to the builder

File layout inside `apps/desktop/main`, the exact curve, the fixed reason
texts, and test names.

## Hardware checks that stay with the user

Mixed-DPI monitors (the click host is per-monitor DPI aware; the reader is
not yet), and real apps other than the fixture.
