# Windows Native Input Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a bounded Windows-native typing, navigation-key and scroll pilot to BitBot.

**Architecture:** Add an additive desktop_input proposal and preserve the read_screen snapshot, trusted main consent, one-attempt gate, native focused-control verification and original-call result. Use a fixed PowerShell native host reading JSON stdin; no arbitrary shell or clipboard.

**Tech Stack:** Existing TypeScript/Electron, Python ADK, JSON Schema, PowerShell/UIA and Win32 input.

**Spec:** docs/superpowers/specs/2026-12-20-windows-native-input-design.md

## Global Constraints
- Windows 11 opt-in preview; no new dependencies, elevation, clipboard, shell strings or arbitrary keys.
- Protocol v0; task/snapshot correlation, 10-second expiry, one attempt per snapshot, default-deny consent.
- Initial pilot only explicitly supported local editor surfaces; no password, read-only or unsupported focus; no raw private content or native identities to the worker.
- type_text 1–256 code points, no controls/bidi controls/CR/LF; press_key enum Tab, Shift+Tab, Left, Right, Up, Down, Home, End; scroll direction up/down and 1–3 pages.
- No automatic retry; uncertain input is not verified. Keep #37 open.

## Review Focus
- Focus can move within the same window while a host starts: check the focused runtime ID just before dispatch.
- A window can be reused by a different process: check HWND and PID independently.
- Password/read-only/unknown control and unsupported process must never dispatch.
- A Stop, pause, superseding task or simultaneous click/input must invalidate or serialize queued work.
- Accepted input is not proof it reached its intended destination; no retry of an ambiguous outcome and no sensitive payload in logs.

### Task 1: Wire the protocol and worker tool

**Files:**
- Modify: `packages/contracts/schema/message.v0.schema.json`, `tests/fixtures/messages/valid.json`, `tests/fixtures/messages/invalid.json`, `workers/agent/bitbot_worker/worker.py`, `workers/agent/bitbot_worker/gemini_live.py`
- Test: `workers/agent/tests/test_worker.py`, `workers/agent/tests/test_gemini_live.py`

**Interfaces:** desktop_input payload: call_id, based_on_frame_id, snapshot_id, input (one of {kind:"type_text",text}, {kind:"press_key",key}, {kind:"scroll",direction,pages}). The worker's _desktop_input(args, frame_id) builds it; ADK desktop_input(snapshot_id, input, tool_context) uses _ask_desktop and observes its correlated result. Use an explicit typed tool schema consistent with existing ADK tool patterns.

- [ ] Test first: valid variants pass schema and round-trip; empty or excessive text, newlines, unsafe shortcuts, unknown keys, extra fields, noninteger pages, absent snapshot and stale task are rejected. Worker tool calls produce desktop_input tied to the frame; result returns to original call ID.
- [ ] Run Node contract tests and Python contract/worker tests; see the new cases fail for missing desktop_input.
- [ ] Add the schema and mirrored validations; register the worker tool and blocking ADK tool to await dispatch result before further actions.
- [ ] Run `npm test`, `python -m unittest discover -s tests/contracts -p "test_*.py"`, and `cd workers/agent && python -m unittest discover -s tests -t .`. Expect exit 0; report optional ADK skips rather than claiming they ran.
- [ ] Commit: `feat(contracts): add bounded desktop input proposals`.

### Task 2: Gate and native input driver

**Files:**
- Modify: `apps/desktop/main/actions/ui-automation.ts`, `apps/desktop/main/actions/uia-snapshot.ps1`, `apps/desktop/main/actions/screen-actions.ts`, `apps/desktop/main/actions/action-driver.ts`
- Create: `apps/desktop/main/actions/uia-input.ps1`
- Test: `apps/desktop/test/ui-automation.test.mjs`, `apps/desktop/test/screen-actions.test.mjs`, `apps/desktop/test/action-driver.test.mjs` (reuse existing test files if present).

**Interfaces:** NativeInput union mirrors schema. UiaReader retains main-private FocusedInputTarget {windowId,processId,runtimeId} only after validated supported focus; resolveInputTarget(snapshotId, signal) compares fresh identity and eligibility; public snapshot includes only a boolean eligibility hint. ActionDriver.input(target, input, signal) returns {ok:boolean}; optional in unit-test fakes or implement all existing fakes. ScreenActions.input(taskId, proposal, callerSignal) uses existing task gate, busy lock and cancellation, returns ClickResult-shaped result.

- [ ] Write failing tests for an eligible focused target, process/focus changes, password/read-only/unknown control, invalid host result, denied consent and stale/foreign/consumed snapshot; assert zero driver calls when blocked. Add tests for abort, pause while resolving, concurrent click/input, and accepted dispatch returning not_verified without retransmission.
- [ ] Run build and targeted Node tests; expect fail for missing input method/eligibility.
- [ ] Add focused control metadata with no value reads, strict parser and fresh verification. Implement the fixed host with a bounded allowlist and Win32 input batches; native identity and text travel only by stdin. Recheck focus and policy immediately before any input; reject unsafe payload again at host. Use existing fixed host environment and timeout. Validate packaging of the new script.
- [ ] Extend ScreenActions with a single busy gate shared with clicks, one-use snapshot, signal checks before/after resolution and host dispatch, fixed result text and timing stages without payload content.
- [ ] Run `npm run typecheck -w @bitbot/desktop` and `npm test -w @bitbot/desktop`; expect exit 0.
- [ ] Commit: `feat(desktop): gate native keyboard and scroll input`.

### Task 3: Desktop wiring, acceptance and docs

**Files:**
- Modify: `apps/desktop/main/session/worker-bridge.ts`, `apps/desktop/main/main.ts`, consent code, `README.md`, `apps/desktop/main/README.md`, `workers/agent/README.md`, `CHANGELOG.md`.
- Test: `apps/desktop/test/worker-bridge.test.mjs`, `apps/desktop/test/fixtures/fake-worker.mjs`, Windows synthetic smoke fixture and relevant consent/packaging tests.

**Interfaces:** screen.input(taskId, proposal, signal) wired using the existing screen-hook pattern with original call_id. Explicit native input permission copy must reflect scope; old deny remains deny.

- [ ] Add failing bridge test dispatching valid input through the fake worker, then Stop/new task and late result; assert stale input cannot run and stale result is dropped. Add consent copy/default-deny and package tests. Add a Windows-only smoke case on an isolated synthetic editor that types a synthetic phrase and validates text locally, then exercises one navigation/scroll command and changed-focus rejection.
- [ ] Run relevant test commands and observe missing wiring fail.
- [ ] Connect the tool in main/bridge and update consent, docs and changelog, retaining existing click and screen sharing behavior.
- [ ] Run `npm test`, Python contract and worker suites, desktop typecheck, desktop tests, smoke and e2e where supported. Record exact commands, OS, counts, skips and limitations. Windows-only fixture is pending until Windows CI runs.
- [ ] Commit: `feat(desktop): expose native input to the live worker`.

## Final review and delivery
Review the complete branch against the design, fix issues test-first, run pinned OCR in delegated mode if no provider key, then open one PR against main with its verified summary. Do not fabricate tests or OCR output; leave draft or pause if required verification cannot be completed. Do not merge or close #37. Clearly distinguish Windows CI from a physical Windows run.
