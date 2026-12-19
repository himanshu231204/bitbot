# BitBot AI Pointer Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship original, smooth, click-through pointer guidance in M2 and a separately gated, cancelable Windows visible-click driver in M3.

**Architecture:** Keep existing live ADK tools/media and Electron main authority. Add a pure coordinate mapper, render-only per-display overlays, and main-owned frame/target/lifecycle controller. After the independently tested guidance release and safety prerequisites, add a restricted local action driver; never send native input from the renderer or worker.

**Tech Stack:** TypeScript/Node, Electron BrowserWindow + isolated preload, local SVG/CSS/JS and requestAnimationFrame, Windows UI Automation (#102), existing JSON schema and Python ADK; M3 extends the merged PowerShell/.NET UIA host (pattern-first, fixed command set), with a persistent host or compiled helper decided in the Task 6 spike.

**Spec:** [2026-12-20-ai-pointer-engine-design.md](../specs/2026-12-20-ai-pointer-engine-design.md)

## Global constraints

- Windows 11 first; no new runtime dependencies for M2; no Skydive/Vani source or proprietary visuals copied. No changes to existing live video or audio pacing.
- Renderer/worker proposals are untrusted. Main validates task, session, screen consent, target, frame, topology/foreground generations and epoch; no HTML/SVG/script/command input from the model.
- One active annotation; 1–60 character label (matches the merged `show_annotation` contract), 180 ms guide travel, max 10s TTL; 60 FPS target, reduced motion supported (read by the overlay renderer). Main-side read/resolve deadline 2,500 ms, paint ack 500 ms, tool result right after the ack (worst case 3,000 ms inside a 5s show budget). The 1,500 ms minimum visible dwell is enforced in main by delaying the clear on normal turn completion, not by holding the tool result; Stop, new turn, clear and invalidation never wait. Metadata ring max 8; admission age ≤2,500 ms.
- Guide only UIA refs in current protocol; physical screen pixel geometry, per-display local DIP conversion; no OS mouse/keyboard from guidance. Clear rather than follow invalidated geometry in v1.
- M3 first action is a harmless Invoke (or center click when no pattern) in a synthetic test window, using the UIA host from docs/design.md; separately enabled action permission, #35/#36 policy and #38 hooks required before exposing any worker action. Proposed speeds Deliberate 550 ms, Balanced 250 ms default, Fast 80 ms. Resume only after physical input stops and the target is revalidated; never replay a pending click.
- Zero stale dispatches after cancellation in deterministic tests. Actual OS races must be measured and bounded; do not claim a previously dispatched click can be undone. No raw screen/audio/label/keystroke logs.

## Review focus

- Monitor gaps, negative origins, mixed DPI, overlapping/changed topology: exact local mapping or reject (Task 1).
- Navigation, overlay protection failure, inaccessible display, malicious label/incorrect sender and late ack after Stop: hide, no successful result (Tasks 2–4).
- Frame dedup/backpressure, unknown or superseded IDs, paused screen plus late host result, timeout shorter than worker deadline: no stale observation/result (Tasks 3–4).
- Physical takeover during movement vs host's own injected events, hook loss, PID/foreground/hit-test change immediately before click: no pending click dispatched (Tasks 6–7).
- Partial native input or unverified postcondition: report accurately and never retry automatically (Tasks 7–8).

## Dependencies and delivery slices

| Slice | Tasks | Dependency / merge gate | Issues |
|---|---|---|---|
| A — renderer foundation | 1–2 | Current main, synthetic input only, no worker integration | #30 |
| B — live guidance | 3–5 (incl. 4b) | PR #102 (merged) plus its cold-start deadline measured; #29 observation/provenance aligned, #32 worker tools (PR #93 merged), #33 stale checks and #34 native acceptance | #29–34, #70 |
| C — native action | 6–8 | A/B accepted on Windows; #35 contracts, #36 policy and #38 takeover reviewed before any public action path | #35–38, #78 |

Start on latest `main` (which now includes #102). Slice A does not touch the UIA reader. If prerequisites change, update this plan and keep each PR narrowly scoped. Do not close issues by reference until their full acceptance criteria are verified. Slice A can start immediately and stays unwired to the worker until Task 5 passes; Slice C is explicitly blocked on the above gates. No feature implementation belongs in the spec/plan PR.

## Planned file/interface map

Names below are new implementation files unless marked existing. They are proposal-level API boundaries, not claims that they exist today.

- `apps/desktop/main/pointer-geometry.ts`: pure physical → overlay DIP mapping, display validation/clipping.
- `apps/desktop/main/pointer-types.ts`: typed paint commands and result/rejection reasons; no Electron dependency.
- `apps/desktop/main/pointer-overlay.ts`: main window manager; receives resolved geometry only.
- `apps/desktop/preload/pointer-overlay.ts`: narrow command/paint ack bridge (not the bar preload).
- `apps/desktop/overlay/{index.html,pointer.css,pointer.js}`: local static SVG renderer and CSS; use the existing copy-static script, preserve packaging.
- `apps/desktop/main/pointer-frames.ts`, `foreground-provenance.ts`: local bounded frame store and trusted foreground identity/geometry source; integrate capture.
- `apps/desktop/main/pointer-controller.ts`: main-only async observation/resolve/paint lifecycle and cancellation.
- Existing `apps/desktop/main/{desktop-capture.ts,main.ts,worker-bridge.ts,security.ts,timing-log.ts}`: capture provenance, lifecycle, bridge results, secure options and bounded timing.
- Existing `apps/desktop/main/ui-automation.ts` and `uia-snapshot.ps1` (merged in #102): extend internal target/window verification and abort handling as needed; never expose raw identity to worker.
- M3: `apps/desktop/main/pointer-action.ts`, `pointer-input-host.ts`, a fixed action script next to `uia-snapshot.ps1` (or a compiled helper only if the Task 6 spike and its own decision approve it), `apps/desktop/shared/ipc.ts` and existing bar settings/consent, existing schema and worker files. Use #35/#36 implementation names if they land first rather than creating competing APIs.
- Tests in existing `apps/desktop/test` and `apps/desktop/test/renderer`; existing Node/Python contract/worker fixtures. Document each accepted slice in `apps/desktop/overlay/README.md`, main README, CHANGELOG and Windows test evidence.

### Task 1: Pure geometry and typed paint contract (#30)

**Files:** Create `apps/desktop/main/pointer-geometry.ts`, `pointer-types.ts`; Test `apps/desktop/test/pointer-geometry.test.mjs`.

**Interfaces:**
- `Rect = { x: number; y: number; width: number; height: number }`; `Point = { x: number; y: number }`.
- `PointerDisplay = { id: string; physical: Rect; dip: Rect; scaleFactor: number }`.
- `PointerPlacement = { displayId: string; tip: Point; ring: Rect }` (local DIP, clipped ring).
- `mapTarget(target: Rect, displays: readonly PointerDisplay[]): PointerPlacement | null`.
- `PaintCommand = { kind: "show"; generation: number; commandId: string; placement: PointerPlacement; label: string } | { kind: "clear"; generation: number; commandId: string }`. No executable markup or input action.
- `PointerResult = { ok: true } | { ok: false; reason: "unavailable" | "invalid_target" | "stale_frame" | "stale_target" | "not_authorized" | "superseded" | "timeout" }`.

- [ ] Write tests `negative_origin_mixed_dpi`: physical `{-1920,0,1920,1080}`, DIP size `1280×720`, target center `(-1770,150)` yields tip `(100,100)`; assert display ID and clipped positive ring.
- [ ] Test `portrait_and_boundaries` (half-open right edge selects adjacent display), `gap_and_overlap_rejected`, `invalid_target` (NaN/infinity/zero/negative width), `span_two_displays` (center display, clipped ring); no global scale math.
- [ ] Red: `npm run build -w @bitbot/desktop && node --test apps/desktop/test/pointer-geometry.test.mjs`; expect missing module or assertions fail.
- [ ] Implement `mapTarget`: validate unique display IDs/finite rects, choose unique center owner, clip target, transform relative offsets with actual physical/DIP width/height ratios. No Electron or side effects.
- [ ] Green: same command; all geometry tests pass. Commit `feat(desktop): map physical pointer targets to display-local coordinates`.

### Task 2: Render-only per-display overlay (#30)

**Files:** Create `apps/desktop/main/pointer-overlay.ts`, `apps/desktop/preload/pointer-overlay.ts`, `apps/desktop/overlay/index.html`, `pointer.css`, `pointer.js`; Modify `apps/desktop/scripts/copy-static.mjs` and `apps/desktop/overlay/README.md`; Test `apps/desktop/test/pointer-overlay.test.mjs`, `apps/desktop/test/renderer/pointer-overlay.test.ts`.

**Interfaces:** consumes Task 1 types. Reduced motion is read inside the overlay renderer (`matchMedia('(prefers-reduced-motion: reduce)')`). `PointerOverlay.show(command: Extract<PaintCommand,{kind:"show"}>, signal: AbortSignal): Promise<PointerResult>`; `clear(generation: number): void`; `rebuild(displays: readonly PointerDisplay[], generation: number): void`; `dispose(): void`. Inject window factory/clock for Node tests. Preload exposes only `onPaint(callback)` and `painted(commandId,generation)`; main validates actual sender, both IDs and epoch. Fixed channel names `pointer:paint`, `pointer:painted` stay overlay-only.

- [ ] Test `protected_before_show`, `click_through_non_focusable`, `no_unprotected_or_unready_show`, `display_removed_clears` with fake windows; assert protection and mouse ignore called before showInactive, no show/focus on other displays, one active overlay.
- [ ] Test `wrong_sender_or_old_generation_ack_ignored`, `clear_during_ready_wait`, `paint_timeout_500ms` (fake clock), `dispose_cleans_listeners`, `display_metrics_changed_while_command_in_flight` (rebuild invalidates the command, no late paint). Renderer tests assert label literal text for markup, clipped label, reduced motion and superseded animation cannot re-paint.
- [ ] Red: build + `node --test apps/desktop/test/pointer-overlay.test.mjs`; `npm run test:renderer -w @bitbot/desktop`. Expect unavailable implementation/failing tests.
- [ ] Implement per-display BrowserWindow manager using `secureWebPreferences`, local CSP and navigation deny. Set protected/click-through/hidden before use, `showInactive()` only with current authorized command; hide other windows; fail closed if protection/readiness/ack fails. Dedicated sandboxed preload; no OS input APIs.
- [ ] Implement local SVG with original mint tip/ring, label via textContent, 180 ms local rAF ease-out (or instant reduced motion). Show inactive first; apply DOM in the first rAF and acknowledge the current paint opportunity in the second rAF (not proof of hardware presentation); cancel animation on clear/new generation. Use static bundle copy to `dist/overlay`, compiled preload under `dist/preload`; check Forge package excludes source, not dist.
- [ ] Green: targeted node+renderer commands and typecheck. Verify assets copied into dist; add smoke probe on Windows with synthetic paint only (no worker, no consent bypass in production). `npm run smoke -w @bitbot/desktop` builds and runs `test/smoke.mjs`; extend that script, and say in the PR what it covers. Leave `PointerOverlay` unwired from `main.ts` until Task 5 passes. Capture protection and click-through need physical acceptance Task 5. Commit `feat(desktop): add capture-protected guide pointer overlays`.

### Task 3: Frame provenance, foreground validity and UIA deadline (#29, #31, #33)

**Entry gate:** #102 is merged; align the #29 observation contract. The merged `ui-automation.ts` uses a one-shot PowerShell host with a 5s timeout, above the worker's 3s `read_screen` deadline: measure cold-start p50/p95 on Windows first. If it cannot meet 2.5s, either keep a warm host or change `READ_SCREEN_TIMEOUT_S` in a separate reviewed change. Keep raw IDs in main. If required foreground probe cannot be obtained without slow full-tree traversal, implement a lightweight read-only probe in the reviewed UIA host, not by capturing again or changing provider FPS.

**Files:** Create `apps/desktop/main/foreground-provenance.ts`, `pointer-frames.ts`; Modify `desktop-capture.ts`, `main.ts`, `ui-automation.ts` and its fixed host as needed. Test `apps/desktop/test/pointer-frames.test.mjs`, existing `desktop-capture.test.mjs`, `ui-automation.test.mjs`. If #29 requires a wire message, implement/reuse the reviewed schema and fixtures in both runtimes rather than parallel messages.

**Interfaces:** `Foreground = { windowId: string; processId: number; bounds: Rect }` (main-only); `readForeground(signal: AbortSignal): Promise<Foreground | null>`; `FrameContext = { sessionId: string; frame: FrameMetadata; foreground: Foreground | null; topologyGeneration: number; foregroundGeneration: number }`. `PointerFrames.recordSent(context: FrameContext): void`; `getCompatible(frameId: string, sessionId: string, nowMs: number, topologyGeneration: number, foregroundGeneration: number): (FrameContext & { foreground: Foreground }) | null`; `clear(): void`. `PointerFrames` requires exact adapter-reported frame ID, latest sent context with compatible identity/geometry/generations, current session and ≤2,500 ms age. Newer compatible context does not supersede a still-fresh model-seen frame; unknown/null provenance never falls back to latest. Record an invalid latest context when a sent frame has no trusted provenance. A render-only controller builds on the merged `UiaReader.capture(signal)` and `resolve(snapshotId, ref, signal)`; add main-only `captureForPointer(signal): Promise<{snapshot: UiaSnapshot; foreground: Foreground} | null>`, `resolveForPointer(snapshotId, ref, signal): Promise<{element: UiaElement; foreground: Foreground; targetIdentity: string} | null> (runtime identity for trusted main/host only)` from the same internal parsed UIA observations. Preserve original public API and never use window DPI as display scale.

- [ ] Test `sent_not_captured` (failed media send cannot register frame), `eight_entry_cap`, `exact_frame_or_reject` (known older but still fresh compatible frame accepted, unknown/null/invalid-latest rejected), `age_boundary` (2,500 allowed; 2,501 rejected), `different_session_or_topology`, `focus_changed_during_capture`, `invalidate_during_capture`, `old_dedup_frame_refresh`. Missing provenance still permits normal authorized capture but is not usable for guidance.
- [ ] Test `host_abort_before_worker_deadline` (fake never/late host, abort at 2,500ms and no late cached snapshot); verify foreground identity/capped UIA ref not exposed.
- [ ] Red: build + `node --test apps/desktop/test/pointer-frames.test.mjs apps/desktop/test/desktop-capture.test.mjs apps/desktop/test/ui-automation.test.mjs`.
- [ ] Implement bounded `PointerFrames`, trusted lightweight foreground sample before/after image acquisition, exact geometry match, foreground and topology generations, current session stamp. Reject own BitBot windows/PIDs; use #31 focus/structure events to record meaningful changes even if original identity returns. Register context only if existing `bridge.sendFrame` succeeds; mark latest unusable if sent without provenance; if no usable recently sent frame, call `DesktopCapture.refresh()` on rejection. Never hold media send while waiting for a full UIA tree. Invalidate on pause, end, topology and new session; preserve existing video/audio pipeline. Add a deadline wrapper (the reader already takes an `AbortSignal`) to capture/resolve without weakening fail-closed behavior; use focus/structure invalidation supplied by #31, or explicitly block live rollout until a trusted invalidator exists.
- [ ] Green: targeted Node tests; for any schema change run `npm test` and `python -m unittest discover -s tests/contracts -p "test_*.py"`; maintain existing messages and no raw HWND/PID wire data. Commit `feat(desktop): track trusted pointer observation provenance`.

### Task 4: Main-owned Guide Controller and bridge wiring (#30, #32, #33)

**Files:** Create `apps/desktop/main/pointer-controller.ts`; Modify existing `worker-bridge.ts`, `main.ts`, `timing-log.ts`; Test `apps/desktop/test/pointer-controller.test.mjs`, existing `worker-bridge.test.mjs`, `sharing.test.mjs`. This task is main-only; the worker change is Task 4b. Only reuse #93 `read_screen/show_annotation/clear_annotations`; no native click or worker action registration.

**Interfaces:** `PointerRequestContext = { sessionId: string; taskId: string; callId: string; basedOnFrameId: string | null }`; `read(ctx): Promise<PointerResult | { ok:true; detail:string; snapshotId:string }>`; `show(ctx, snapshotId:string, ref:string, label:string): Promise<PointerResult>`; `clear(taskId:string): PointerResult`; `invalidate(reason): void` where reason is a fixed lifecycle enum (stop/supersede/interrupted/complete/pause/end/failure/focus/structure/topology). Inject `PointerFrames`, UIA source, overlay, clock and callbacks for active task, consent, current foreground and topology. Main stores snapshot association; bridge maps result to existing `tool_result` with original call_id, optional snapshot_id and bounded human-readable detail. If #29 adds observation fields, use its approved names.

- [ ] Test `guide_never_moves_system_mouse`; `valid_read_and_show` returns original call ID/snapshot, verified compatible frame/snapshot foreground, mapped ring and one ack; add `newer_compatible_model_frame` (accepted despite different source frame ID), `frame_before_snapshot` (reject), `no_fallback_frame_on_screen_tools` (main rejects a null or unknown frame; the worker side is Task 4b); `clear_idempotent_with_screen_paused`.
- [ ] Test `unknown_stale_frame` refresh + reject; `changed_window_ref_or_topology` and `target_removed` reject/clear; `screen_pause_revokes_active_and_pending`, `stop_while_resolving`, `newer_show_supersedes`, `stop_after_paint_request`, `late_ready_after_completion`, `wrong_session`: assert no late paint/success and at most one result per active call. Test `interrupted_or_worker_exit_clears`, `read_timeout_2500ms`, `show_timeout_5s`, TTL at 10s; `turn_complete_keeps_pointer_for_min_dwell` (normal completion schedules the clear at ack + 1,500 ms, fake clock), `stop_new_turn_or_clear_during_dwell` (immediate clear, scheduled clear cancelled, no success after cancel), `turn_complete_without_pointer` (unchanged), `tool_result_not_held_for_dwell` (result returned right after ack, worst case 3,000 ms); controls sanitized and no identity/values in result.
- [ ] Red: build + `node --test apps/desktop/test/pointer-controller.test.mjs apps/desktop/test/worker-bridge.test.mjs apps/desktop/test/sharing.test.mjs`.
- [ ] Implement controller, per-command generation/AbortController and in-memory active snapshot association. Validate task, consent and frame before any UIA call; recheck after read/resolve/ack. For read, ensure current foreground and UIA snapshot geometry match before returning compact tree. For show, require existing snapshot association, fresh actual model frame at or newer than snapshot source with matching foreground/bounds/generations, and unchanged verified target; map, paint and ack within deadlines. Return the successful tool result right after the paint ack. Enforce the 1,500 ms minimum visible time in main by delaying the clear that a normal turn completion triggers; Stop, new speech turn, clear and invalidation clear immediately. No worker or speech-guard change is part of this task. No fallback latest frame for read_screen/show_annotation (Task 4b). Ignore new calls after logical completion. Clear instead of following invalid geometry. Tie TTL/foreground/structure watcher to generation and dispose cleanly. Never let an old clear destroy a newer command.
- [ ] Replace `onScreenRequest` refusal only when controller exists and is authorized in `createBridge`. On Stop, supersede, interruption, completion, screen pause/revoke, end, failure, focus/meaningful structure and display changes, invalidate synchronously before awaiting anything. Keep existing speech/media lifecycle. Late/canceled completions cannot write success or recreate overlay. Add opt-in timing stages for resolve/paint using fixed enum in schema/fixtures if sent cross-runtime; no raw labels.
- [ ] Green: targeted tests, `(cd workers/agent && python -m unittest tests.test_worker)` and full CI-equivalent commands in Task 5. Commit `feat(desktop): wire consent-gated guide annotations to ADK tools`.

### Task 4b: Worker rejects screen tools without a model-reported frame ID (#32, #33)

Separate from Task 4 because it touches the worker. `worker.py` currently uses `event.frame_id` if present, otherwise `self.latest_frame_id`, when building tool payloads. The spec forbids that fallback for `read_screen` and `show_annotation`.

**Files:** Modify `workers/agent/bitbot_worker/worker.py` (only the frame ID choice for those two tools; `draw_diagram` keeps its behavior); Test `workers/agent/tests/test_worker.py`. No schema change if `based_on_frame_id` may already be null; otherwise add the schema change with Node and Python fixtures.

- [ ] First verify that Gemini Live reports the frame ID on tool calls on current main (read `gemini_live.py` and the fake-session tests). If it does not, stop and raise it: without an actual frame ID, freshness (#33) cannot work and Slice B needs a different design.
- [ ] Test `screen_tools_without_frame_id_are_rejected` (null/unknown ID returns a typed failure, no fallback to latest), `diagram_unchanged`, `clear_annotations_needs_no_frame`.
- [ ] Red: `(cd workers/agent && python -m unittest tests.test_worker)`; expect failures. Implement; Green: same, then `python -m unittest discover -s tests/contracts -p "test_*.py"` from the repo root. Commit `fix(worker): require a model-reported frame for screen tools`.

### Task 5: M2 Windows acceptance and release evidence (#34, #70)

**Files:** Modify `apps/desktop/overlay/README.md`, `apps/desktop/main/README.md`, `CHANGELOG.md`; Create `docs/m2/pointer-acceptance.md` if absent (otherwise append to existing checklist). No feature enablement before successful physical tests.

- [ ] Add/extend deterministic synthetic Windows fixture with a labeled harmless button, no accounts or external apps; use local fake worker to exercise read/show/clear and cancellation independently of Gemini.
- [ ] Verify baseline: `npm ci`; `npm run typecheck -w @bitbot/desktop`; `npm test`; `npm test -w @bitbot/desktop`; `python -m unittest discover -s tests/contracts -p "test_*.py"`; `cd workers/agent && python -m unittest discover -s tests -t .` (install documented live/dev deps for full run); `npm run smoke -w @bitbot/desktop` on supported environment. Record actual OS, failed/skipped cases.
- [ ] Windows 11 packaged app: two physical monitors 100%+150%, one left of primary, plus portrait/rotation and hot unplug. Verify ring and tip land on correct UIA control, user click reaches app, focus/OS cursor unchanged, overlay not in shared JPEG, pause/Stop/focus/navigation/window move invalidate and speech/stream continue appropriately. Ask "VS Code mein Run button kahan hai?" without clicking. Run repeatable tests in Notepad/Explorer/VS Code; report data without personal screenshots. If unavailable, draft only.
- [ ] Measure p50/p95 accepted resolve→first paint, local Stop→clear, observed frame→resolve separately; 60 FPS visual animation, ≤100ms paint and <100ms cancel targets are not guarantees. No privacy-bearing logs.
- [ ] Record results in README/CHANGELOG/acceptance doc, run OCR per AGENTS.md, open implementation PR(s); link #30/#33/#34 and close only satisfied issues. Commit `docs(desktop): document guide pointer acceptance`.

### Task 6: Restricted host and takeover foundation (M3, #35–38; blocked)

**Entry gate:** M2 accepted; existing #35 typed action contract and #36 dispatch/review policy available for integration. This task is a spike first: on Windows, with a harmless synthetic target, compare (a) a persistent PowerShell/.NET host extending the merged `uia-snapshot.ps1` approach and (b) a small compiled helper, on startup time, hook liveness, cancellation latency, packaging (outside ASAR) and signing (#54). Default to (a). Choosing (b) needs its own reviewed decision and issue before any code. No public worker-callable action yet.

**Files:** Create `apps/desktop/main/pointer-input-host.ts` and a fixed action script beside `uia-snapshot.ps1` (or the helper project, only if approved by the spike); modify Forge unpack list/copy-static only after the chosen path is fixed and reviewed; Test `apps/desktop/test/pointer-input-host.test.mjs`. If #38 supplies a host API, reuse it.

**Interfaces:** `ActionToken = { sessionId:string; taskId:string; generation:number; target:Foreground; targetBounds:Rect; targetIdentity:string; topologyGeneration:number }` scoped main-only; `PointerInputHost.start(onTakeover: () => void): Promise<boolean>`; `position(): Promise<Point | null>`; `move(point:Point, token:ActionToken, signal:AbortSignal): Promise<boolean>`; `click(point:Point, token:ActionToken, signal:AbortSignal): Promise<"dispatched"|"rejected"|"uncertain">`; `cancel(generation:number): void`; `dispose(): void`. Restricted host command protocol uses fixed operation enum, monotonic generation, bounded request/response IDs and no user string/command. Each dispatch observes host-local cancellation/foreground/hit-test/input gate; cancel cannot sit behind movement jobs.

- [ ] Test unsupported OS, absent hooks, malformed command, wrong generation, blocked foreground, off-screen or obscured point, same HWND/rectangle with a replacement UIA runtime ID, native IPC crash, hook liveness loss, Stop received just before commit vs after an already committed batch, partial down/up cleanup (release owned pressed button only, uncertain result); assert no input. Test physical mouse/keyboard events cancel before next click while own injected+marker events do not; foreign injected events take over.
- [ ] Red: build + `node --test apps/desktop/test/pointer-input-host.test.mjs` and native test runner chosen in reviewed spike. Native tests on Windows require synthetic window, not user's live app.
- [ ] Implement restricted persistent host and typed transport, immediate host-side hook generation invalidation, no elevation/no key logging, fixed command protocol, exact return count/error classification, owned-button-up cleanup after partial down/up (no extra click), and idempotent abort/disposal. Package the script or executable outside ASAR with an explicit trusted path and scrubbed environment (as `uiaScriptPath` does); no fallback to shell. If hook/host can queue stale inputs, stop and revise design instead of enabling.
- [ ] Green: mock host tests on Linux + native Windows synthetic hook/cancel/packaging tests, verify actual gate/hit-test before click. Review #38 takeover functionality before exposure, include explicit user resume behavior. Commit `feat(desktop): add restricted pointer input and takeover host`.

### Task 7: Authorized local movement and verified harmless click (#36/#37/#38; blocked)

**Entry gate:** Task 6 native checks; #35/#36 contract and dispatch/review gate integrated; #38 takeover enabled. Do not implement duplicate gate or add general action support. Keep disabled by default.

**Files:** Create `apps/desktop/main/pointer-action.ts`; Modify `worker-bridge.ts`, `main.ts`, `apps/desktop/shared/ipc.ts`, existing bar settings and #35-approved schema/fixtures/worker tools as required; Test `apps/desktop/test/pointer-action.test.mjs` and bridge/renderer/contract tests.

**Interfaces:** `ActionSpeed = "deliberate" | "balanced" | "fast"`; `motionDuration(speed:ActionSpeed): number` (550/250/80); `ActionOutcome = "verified" | "unverified" | "rejected" | "interrupted"`; `PointerAction.execute(token:ActionToken, targetRef:{snapshotId:string;ref:string}, speed:ActionSpeed, signal:AbortSignal): Promise<ActionOutcome>`; `cancel(): void`; resume requires a new token and fresh target. Consumes Task 6 host, pointer coordinates/frames, UIA resolver, #36 gate and a synthetic postcondition verifier.

- [ ] Test speed values/default; eased endpoint/monotonic time/local-only movement and no monitor gap path; fake clock verifies that movement never schedules an autonomous click. Tests `guide_consent_cannot_click`, `risk_gate_must_allow`, `stale_task_frame_or_ref_rejected`, `changed_foreground_or_obscured_target_before_click`, `same_hwnd_rect_replaced_element_no_click`, `stop_mid_movement_no_click`, `physical_input_before_click_no_click`, `hook_loss_no_click`, `explicit_resume_new_epoch_only`. Verify partial/uncertain dispatch returns unverified with no retry; a successful SendInput without postcondition is unverified; only observed synthetic postcondition is verified.
- [ ] Red: build + `node --test apps/desktop/test/pointer-action.test.mjs apps/desktop/test/worker-bridge.test.mjs`; if #35 schema changes run Node/Python contract tests and fake-session worker tests.
- [ ] Implement explicit action authorization separate from screen sharing. Reuse #36 typed gate at start and final dispatch; resolve current target, local easing on bounded steps, re-check epoch/consent/task/target before host call. After movement re-resolve UIA ref and require the same runtime identity and unchanged bounds. Prefer the control's Invoke/Toggle/Value pattern (per docs/design.md); use a center click only when no pattern fits. The host rechecks foreground, exact same-element UIA hit-test and takeovers immediately before injection; reject ambiguous/unavailable element identity. No click at a model- or frame-derived point. On physical input invalidate and notify worker via #35 messages; resume only after input stops and the target is revalidated, never replaying a pending action. Dispatch a single harmless Invoke or click only in the synthetic opt-in target, no other actions; show ripple only for dispatched action. Observe benign postcondition; never retry uncertain actions or claim success before verification.
- [ ] Green: targeted tests plus complete regression; no new tool enabled until Task 8 physical acceptance. Commit `feat(desktop): gate and animate verified native pointer clicks`.

### Task 8: M3 native acceptance and staged release (#78)

- [ ] Run Task 5 regression commands, Node/Python #35 action fixture tests, native host tests from Task 6 and packaged Windows smoke; attach exact setup, OS, results and skips.
- [ ] On two physical mixed-DPI monitors, test all three speeds on synthetic button. Verify correct native pointer path and click/postcondition, zero additional click on takeover/Stop/permission loss/focus change during movement and before click. Simulate unavailable hook, host crash, partial input and ambiguous outcome. Verify no key logging or capture feedback, voice/video still active as permitted.
- [ ] Record p50/p95 movement/dispatch/verify and local takeover→invalidation; zero stale dispatch in deterministic race tests. Review actual host limitations and any residual native races; if gate cannot be enforced keep action mode off. No claim of Skydive speed parity.
- [ ] Update README/CHANGELOG and `docs/m2/pointer-acceptance.md` (or separate M3 acceptance doc); run OCR and independent review before opening the narrow M3 implementation PR; keep broader #37 typing and other actions open for future approved plans.

## Handoff

Review this documentation PR first. Recommended next action is **Slice A (Tasks 1–2)** using test-first implementation in a separate branch; parallel work on #102/native UIA and #29/#33 can proceed without editing the overlay in the same PR. After approval, choose native execution or subagent-driven execution. Never begin native action implementation merely because the guide renderer passes. All checkboxes are intentionally unchecked: this PR is a proposal, not runtime code.
