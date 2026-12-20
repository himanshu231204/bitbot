# Verified Click Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A scripted `click_element` proposal from the worker is gated in Electron main, clicks a real Windows control, and reports `verified` only after a re-read shows the expected change.

**Architecture:** A new `ScreenActions` service in `apps/desktop/main` owns the `UiaReader`, a native `ActionDriver` and the gate. `WorkerBridge` reaches it through optional `screen` hooks, as it reaches memory. The driver is a fixed PowerShell host that reads its request on stdin.

**Tech Stack:** Electron 45 main (TypeScript), node:test, JSON Schema contracts, PowerShell 5.1 with UI Automation and user32.

**Spec:** `docs/superpowers/specs/2026-12-20-verified-click-design.md`

## Global Constraints

- Electron main authorizes, cancels and dispatches; worker output is a proposal.
- No model or renderer text on a native command line; the runtime id never leaves main.
- Off by default: actions need `process.platform === "win32"`, `BITBOT_DESKTOP_ACTIONS=1` and `consent.screen`.
- Snapshot age limit 10 000 ms; verification polls every 150 ms for up to 2 000 ms.
- `expect.name`: 1 to 120 characters. `outcome` ∈ `verified | not_verified | blocked | cancelled | failed`.
- Synthetic inputs only in tests.

## Review Focus

1. Stop arrives while the driver is moving the mouse: answer `cancelled`, never `verified`, and the late answer is dropped for a stopped task.
2. A second `click_element` while one is in flight: `blocked` (busy), no second dispatch.
3. A snapshot from task A used by task B: `blocked`, even when the window is unchanged.
4. The expected name was already on screen before the click: `not_verified`, because only a newly present name counts.
5. `read_screen` while actions are disabled still works as before (refusal), and `click_element` is refused with "not available".

---

### Task 1: Contract

**Files:** `packages/contracts/schema/message.v0.schema.json`, `tests/fixtures/messages/valid.json`, `tests/fixtures/messages/invalid.json`, `apps/desktop/main/worker-bridge.ts` (FROM_WORKER), `apps/desktop/main/timing-log.ts`.

**Produces:** message type `click_element` with payload `{call_id, based_on_frame_id, snapshot_id, target:{ref}, expect:{name}}`; `tool_result.outcome`; timing stages `screen_observed`, `action_proposed`, `input_dispatched`.

- [ ] Add a valid `click_element` and a valid `tool_result` with `outcome` to valid.json; add invalid cases (missing `expect`, empty `expect.name`, 121-char name, unknown `outcome`, null `task_id`) to invalid.json.
- [ ] Run `python3 -m unittest discover -s tests/contracts -p "test_*.py"` and `npm test` (root). Expected: FAIL on the new fixtures.
- [ ] Add the schema entries (type enum, task-bound list, payload rule, `outcome`); update the schema description; add the stages.
- [ ] Same commands. Expected: PASS. Commit.

### Task 2: ScreenActions gate and verification

**Files:** Create `apps/desktop/main/screen-actions.ts`; modify `apps/desktop/main/ui-automation.ts`; test `apps/desktop/test/screen-actions.test.mjs`.

**Consumes:** `UiaReader`. **Produces:**

- `UiaReader.resolveTarget(snapshotId, ref, signal): Promise<NativeTarget | null>` where `NativeTarget = {element: UiaElement, windowId: string, processId: number, runtimeId: string}` (same rules as `resolve`).
- `interface ActionDriver { click(target: NativeTarget, signal: AbortSignal): Promise<{ok: true, method: "invoke" | "mouse"} | {ok: false}> }`
- `class ScreenActions` with `read(taskId, signal): Promise<{ok, detail, snapshot_id?}>`, `click(taskId, payload, signal): Promise<{ok, outcome, detail}>`, `cancel(): void`; options `{reader, driver, enabled: () => boolean, now?, timing?, maxSnapshotAgeMs?, verifyTimeoutMs?, verifyIntervalMs?, sleep?}`.

- [ ] Tests with a fake reader source and fake driver: valid → `verified` and driver called once; disabled → refusal; stale (clock past 10 s) → `blocked`, driver not called; other task's snapshot → `blocked`; window changed on resolve → `blocked`; aborted before dispatch → `cancelled`; aborted during driver → `cancelled`; concurrent click → `blocked`; no change within timeout → `not_verified`; expected name already present and target unchanged → `not_verified`; driver `{ok:false}` → `failed`; detail never contains the runtime id; timings recorded in order.
- [ ] Run `npm test -w @bitbot/desktop`. Expected: FAIL (module missing).
- [ ] Implement. `read` formats one line per element: `e1 Button "Turn on"`. Verification compares against the snapshot taken at `read`.
- [ ] Run again. Expected: PASS. Commit.

### Task 3: Bridge hooks and main wiring

**Files:** `apps/desktop/main/worker-bridge.ts`, `apps/desktop/main/main.ts`, `apps/desktop/test/fixtures/fake-worker.mjs`, `apps/desktop/test/worker-bridge.test.mjs`.

**Consumes:** `ScreenActions` (via `ScreenHooks = Pick<ScreenActions, "read" | "click" | "cancel">`).

- [ ] Fake worker scenario `click`: on `request`, send `read_screen`; on its `tool_result`, send `click_element` with that snapshot id; scenario `click-late`: sends a `click_element` for the previous task after cancel.
- [ ] Bridge tests: hooks receive the task and payload; answer `tool_result` carries `outcome`; Stop calls `cancel()` and aborts the signal, and the late answer is not written; without hooks `click_element` is refused "not available"; a `click_element` for a non-active task is dropped as stale.
- [ ] Run. Expected: FAIL. Implement (`screen?: ScreenHooks` option, one AbortController per task). Run. Expected: PASS.
- [ ] `main.ts`: build `ScreenActions` only on Windows with the flag; `enabled` reads consent; pass hooks to the bridge. Typecheck. Commit.

### Task 4: Native driver and Windows proof

**Files:** Create `apps/desktop/main/action-driver.ts`, `apps/desktop/main/uia-click.ps1`, `apps/desktop/test/fixtures/click-smoke/main.cjs`; modify `apps/desktop/scripts/copy-static.mjs`, `apps/desktop/forge.config.js` (unpack the script next to `uia-snapshot.ps1`), `apps/desktop/test/smoke.mjs`, `apps/desktop/test/action-driver.test.mjs`, READMEs, CHANGELOG.

**Produces:** `class PowerShellActionDriver implements ActionDriver`; `moveDurationMs(distancePx: number): number` (balanced: 200–550 ms).

- [ ] Unit tests (Linux): request JSON goes on stdin, never argv; argv is fixed; non-Windows → `{ok:false}`; malformed stdout → `{ok:false}`; abort kills; duration clamps.
- [ ] Implement driver and script (per-monitor DPI aware, foreground check, find by runtime id, curved move with SetCursorPos, Invoke else SendInput, fixed JSON answer).
- [ ] Windows smoke: valid, stale, focus-changed and Stop cases through real `UiaReader` + driver + `ScreenActions`; print dispatch and verification times separately.
- [ ] Docs: desktop README (flag, what it does, limits), CHANGELOG line. Run all suites. Commit.

## Closing checks

- `npm run typecheck --workspaces --if-present`, `npm test`, `npm test -w @bitbot/desktop`, both Python suites, `xvfb-run -a npm run e2e -w @bitbot/desktop`. Expected: all pass.
