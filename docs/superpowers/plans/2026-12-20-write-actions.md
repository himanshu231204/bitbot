# Write Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give BitBot a staged write path — real `read_screen`, overlay pointing, then bounded `open_app`/`edit_file` dispatched only by Electron main under separate revocable consent.

**Architecture:** A new main-side `ScreenTools` service owns the `UiaReader`, consent/pause gates, overlay, and (Stage 3) the app allowlist launcher and workspace file editor. `WorkerBridge` gains one injected, fail-closed screen-tools handler; the existing bridge refusal stays the default when no handler is injected. Contracts gain `open_app`/`edit_file` only in Stage 3, schema-first.

**Tech Stack:** TypeScript/Electron main (Node test runner, injected fakes), Python worker (ADK `StubRunner` tests, fake Live session), JSON Schema contracts checked in Node and Python, Windows PowerShell hosts in the existing bounded `execFile` pattern.

**Spec:** `docs/superpowers/specs/2026-12-20-write-actions-design.md`

## Global Constraints

- Electron main is the sole authority for authorization, cancellation, and dispatch; worker output is a proposal validated against the active task and target before applying (`AGENTS.md`).
- Renderer stays sandboxed; model strings are never used as executable paths, command arguments, or file paths without main-side resolution and containment.
- No file contents, snapshots, control values, absolute user paths, or keys in logs/timing; report counts and fixed-enum reasons only.
- Synthetic inputs only in tests; no real home-directory files, recordings, or credentials in fixtures.
- Pre-existing flake on `main`: `test_mute_purges_queued_audio_and_sends_audio_stream_end_while_screen_continues` (workers/agent) intermittently fails on unmodified code (fails ~1 in 3 runs, 2026-12-20). A single re-run passing means flake, not regression; do not fix it in this plan unless it blocks a stage gate.
- Format with Prettier (JS/TS/JSON/MD) before committing; conventional commits, issue refs where they exist (`#31`, `#30`), no AI attribution; OCR review (`npm run review -- --delegate` acceptable) before the PR.
- Test commands used below: root `npm test`; Python contracts `python -m unittest discover -s tests/contracts -p "test_*.py"` (repo root, venv active); worker `python -m unittest discover -s tests -t .` (in `workers/agent`, venv active); desktop targeted `npm run build -w @bitbot/desktop && node --test "apps/desktop/test/<file>.test.mjs"`, full `npm test -w @bitbot/desktop` at each stage end.

## Review Focus

1. **Shortcut-supplied arguments/quoting tricks** aim to smuggle command lines through an app name — expect: only plain `.exe` shortcut targets with empty arguments are ever eligible (Task 7 parser test).
2. **Symlinked/junctioned paths escaping the workspace folder** aim to overwrite files outside it — expect: `realpath` containment of the parent, and refusal for symlink/hardlinked targets (Task 8 tests).
3. **A confirmation answered after Stop** must never write — expect: epoch re-check after the dialog discards the answer, pinned by a flips-mid-dialog fake (Task 8).
4. **A same-named replacement control in a new window** must not inherit an old snapshot ref — expect: `resolve()` identity checks refuse, pinned through `show_annotation` (Task 2).
5. **Already-running singleton apps** (Brave, VS Code) must verify without launching duplicates — expect: foreground image match counts as verified, unverified still returns `ok: true` (Task 7 fake-foreground test).

## File Structure

- Create: `apps/desktop/main/screen-tools.ts` — consent/pause-gated service over `UiaReader` + overlay; returns bridge tool results; owns invalidation.
- Create: `apps/desktop/main/overlay.ts` — transparent click-through ring window; pure virtual-screen geometry helper for tests.
- Modify: `apps/desktop/main/worker-bridge.ts` — optional `screenTools` handler in `BridgeOptions`; async dispatch with per-task abort; fail-closed refusal retained.
- Modify: `apps/desktop/main/main.ts` — construct reader/overlay/tools; wire consent, pause, Stop/new-task/session-end invalidation; Stage 3 actions consent + workspace state.
- Modify: `apps/desktop/main/consent.ts` — Stage 3 actions prompt (separate dialog, default off).
- Create: `apps/desktop/main/app-shortcuts.ps1` + `apps/desktop/main/foreground-process.ps1` — bounded fixed hosts returning shortcut name/target/arguments and foreground process image name (Stage 3).
- Create: `apps/desktop/main/app-launcher.ts` — allowlist parse/resolve, fixed detached launch, foreground verification, per-session launch cap.
- Create: `apps/desktop/main/file-editor.ts` — containment, encoding/BOM/symlink/hardlink rules, confirmation, atomic write.
- Modify: `packages/contracts/schema/message.v0.schema.json`, `tests/fixtures/messages/*`, `workers/agent/bitbot_worker/protocol.py`, `worker.py`, `gemini_live.py` — Stage 3 messages, tool validators, prompt text.
- Test: `apps/desktop/test/screen-tools.test.mjs`, `overlay.test.mjs`, `worker-bridge.test.mjs` (extend), `app-launcher.test.mjs`, `file-editor.test.mjs`, `consent.test.mjs` (extend); worker `tests/test_worker.py` + `tests/test_gemini_live.py` (extend); fake script `tests/fixtures/live/write-actions-flow.json`.

---

### Task 1: `read_screen` wired through a fail-closed bridge handler (Stage 1)

**Files:**

- Create: `apps/desktop/main/screen-tools.ts`
- Modify: `apps/desktop/main/worker-bridge.ts`, `apps/desktop/main/main.ts`, `workers/agent/bitbot_worker/gemini_live.py` (prompt line only)
- Test: `apps/desktop/test/screen-tools.test.mjs`, extend `apps/desktop/test/worker-bridge.test.mjs`

**Interfaces:**

- Consumes: `UiaReader.capture(signal?)` / `invalidate()` from `ui-automation.ts`; existing refusal path in `onScreenRequest`.
- Produces:
  - `ScreenToolRequest { taskId: string; type: "read_screen" | "show_annotation" | "clear_annotations"; payload: Record<string, unknown>; signal: AbortSignal }`
  - `ScreenToolResult { ok: boolean; detail: string; snapshotId?: string }`
  - `BridgeOptions.screenTools?: (req: ScreenToolRequest) => Promise<ScreenToolResult>` — absent = today's refusal, unchanged.
  - `class ScreenTools { constructor(deps: { reader: UiaReader; canRead: () => boolean }); readScreen(): Promise<ScreenToolResult>; invalidate(): void }`
  - Snapshot encoding (decided here): `tool_result.detail` for `read_screen` is a JSON string `{"elements":[{"ref","name","type","bounds"}...],"truncated":boolean}`; `snapshotId` rides the schema's existing reserved field. Worker forwards `detail`/`snapshot_id` to the model unchanged via its existing `_ask_desktop`/`send_tool_result` path — verify against `worker.py` `_on_tool_call` before coding, adjust only the encoding step if the plumbing differs.

- [ ] **Step 1: Write failing tests** — bridge: no handler ⇒ refusal `ok:false` "not available yet" (existing behavior pinned); handler injected ⇒ `read_screen` result written back `ok:true` with `snapshot_id`. ScreenTools with a fake reader + `canRead: () => false` ⇒ refusal, reader untouched; `canRead: () => true` ⇒ `ok:true`, detail parses to the fake elements, `snapshotId` set.
- [ ] **Step 2: Run targeted tests; expect FAIL** (handler option/handler type missing).
- [ ] **Step 3: Implement** — bridge: make the `read_screen`/`show_annotation`/`clear_annotations` dispatch async; maintain one `AbortController` for the active task, aborting it wherever the active task is cleared/replaced/cancelled/shutdown (existing code paths); call the injected handler and write its result; keep the refusal when absent. ScreenTools: gate on `canRead()`, call `reader.capture(req.signal)`, encode per Interfaces; `invalidate()` delegates to the reader.
- [ ] **Step 4: Main wiring** — construct `UiaReader` + `ScreenTools` with `canRead: () => consent.screen && !screenPaused && sessionLive`; pass as `screenTools`. Call `screenTools.invalidate()` on session end and Pause sharing (Stop/new-task reach the reader via bridge abort + reader epoch, but main also calls it wherever it already handles those transitions — do not duplicate state, call sites only).
- [ ] **Step 5: Prompt** — in `gemini_live.py` replace "You cannot click or type yet." with wording that `read_screen` is available now and clicking/typing is still not.
- [ ] **Step 6: Run targeted tests, then `npm test -w @bitbot/desktop` and root `npm test`; expect PASS.** (Windows-only reader paths stay behind the fake source; no live run yet.)
- [ ] **Step 7: Commit** — `feat(desktop): answer read_screen from the UI Automation reader (#31)`.

### Task 2: Overlay pointing for `show_annotation` (Stage 2)

**Files:**

- Create: `apps/desktop/main/overlay.ts`
- Modify: `apps/desktop/main/screen-tools.ts`, `apps/desktop/main/main.ts`, `apps/desktop/overlay/README.md`
- Test: `apps/desktop/test/overlay.test.mjs`, extend `apps/desktop/test/screen-tools.test.mjs`

**Interfaces:**

- Consumes: Task 1 `ScreenTools`/`ScreenToolResult`; `UiaReader.resolve(snapshotId, ref, signal?)`.
- Produces:
  - `OverlayLike { show(bounds: UiaBounds, label: string): void; clear(): void; destroy(): void }`
  - `class ScreenTools.showAnnotation(snapshotId: string, ref: string, label: string): Promise<ScreenToolResult>` and `clearAnnotations(): ScreenToolResult` (always `ok:true`).
  - `virtualScreenBounds(displays: { bounds: UiaBounds }[]): UiaBounds` (pure, exported for tests) in `overlay.ts`.

- [ ] **Step 1: Write failing tests** — fake reader whose `resolve` returns null (stale/changed/window replaced) ⇒ `showAnnotation` returns `ok:false`, overlay never shown, reader invalidated; resolve returns element ⇒ overlay `show` called once with those bounds + label, `ok:true`; `clearAnnotations` ⇒ overlay cleared, `ok:true` even when nothing shown. `virtualScreenBounds` with negative-origin secondary display ⇒ union includes negative x/y.
- [ ] **Step 2: Run targeted tests; expect FAIL.**
- [ ] **Step 3: Implement** — `ScreenTools.showAnnotation` validates ref shape (`e<digits>`, label 1–80 chars after trim — worker already enforces ≤ its max; main re-checks), resolves fresh, shows the ring, returns result. Overlay window: `BrowserWindow` transparent, `focusable:false`, `setIgnoreMouseEvents(true)`, `skipTaskbar`, positioned over the virtual screen; ring rendered as an absolutely-positioned div via `loadURL` data page or `loadFile` of a static asset in `apps/desktop/overlay/` (no remote content). `main.ts` clears the overlay on Stop/new-task/completion/pause/session-end alongside Task 1 invalidation calls.
- [ ] **Step 4: Timing** — check `timing-log.ts`'s stage allowlist for `overlay_display`; if absent, add it (with its test) and record it from the show path via the existing injected `TimingLog`. Run `timing-log.test.mjs`.
- [ ] **Step 5: Run targeted tests, full desktop suite, root `npm test`; expect PASS.** Format touched files with Prettier.
- [ ] **Step 6: Commit** — `feat(desktop): point at controls with the click-through overlay (#30)`. Update `overlay/README.md` status lines for what landed.

### Task 3: Stage 1+2 docs and live-check handoff

**Files:**

- Modify: `apps/desktop/main/README.md`, `CHANGELOG.md` (Unreleased), `docs/m1/architecture.md` (env/reader wiring lines only where they now lie)

- [ ] **Step 1:** Document `screenTools` fail-closed default, invalidation triggers, and the static-ring limitation; changelog entries under Unreleased referencing `#31`/`#30`. No behavior changes.
- [ ] **Step 2: Verify** — root `npm test` PASS (repo tests include changelog/skills checks).
- [ ] **Step 3: Commit** — `docs(desktop): document screen reading and pointing (#31, #30)`.

> Live check after Tasks 1–2 (user-run, Windows 11, `gemini_live`): "what controls are in this window?" via `read_screen`; "show me the Play button" rings the real control; Stop clears it. Record results for the PR; do not start Stage 3 tasks until this check is reported.

### Task 4: Contracts for `open_app` and `edit_file` (Stage 3)

**Files:**

- Modify: `packages/contracts/schema/message.v0.schema.json`
- Modify: `tests/fixtures/messages/valid.json`, `tests/fixtures/messages/invalid.json` (mirror the existing `read_screen` entries' shape/location)
- Test: existing contract suites in both languages (fixtures are the tests)

**Interfaces:**

- Produces message types `open_app` payload `{call_id: string, app: string 1–60 chars}` and `edit_file` payload `{call_id: string, path: string ≤260 chars, content: string ≤65536 chars}` (worker→desktop, `task_id: string`), each with an `if/then` payload block following the `read_screen` pattern; add both names to the two type enums that list `read_screen`/`show_annotation`/`clear_annotations`.

- [ ] **Step 1: Add fixtures first** — valid `open_app` ("notepad") and `edit_file` (relative path, small content); invalid: `open_app` with an extra `path` field, `edit_file` with absolute path `C:\…`, `edit_file` content over limit, unknown type typo.
- [ ] **Step 2: Run `npm test` and Python contract tests; expect FAIL** on the new valid fixtures (schema rejects unknown types).
- [ ] **Step 3: Implement schema changes** exactly per Interfaces; keep descriptions in the existing voice ("Electron main resolves…", "only Electron main can answer").
- [ ] **Step 4: Run both contract suites; expect PASS.**
- [ ] **Step 5: Commit** — `feat(contracts): add open_app and edit_file proposals`.

### Task 5: Worker tools, validators, and prompt for the new actions

**Files:**

- Modify: `workers/agent/bitbot_worker/protocol.py` (type sets), `worker.py` (registry), `gemini_live.py` (tool methods + registration + prompt)
- Test: extend `workers/agent/tests/test_worker.py` and `tests/test_gemini_live.py`

**Interfaces:**

- Consumes: Task 4 message types.
- Produces: `_TOOLS` entries `open_app`/`edit_file` with validators — `open_app`: `app` string 1–60 chars after trim; `edit_file`: `path` string 1–260 chars, not absolute (no drive/UNC/rooted form), `content` string ≤ 65536 chars. Gemini tool methods `open_app(app)` / `edit_file(path, content)` following the existing `read_screen` `_ask_desktop` pattern, registered as `NON_BLOCKING` (not in the blocking set).

- [ ] **Step 1: Write failing tests** — registry: valid args map to new messages; absolute path, empty app, oversized content raise `_BadArguments` with `invalid_arguments`; Gemini stub-runner test: tool call reaches `_ask_desktop` with the new type name and returns the desktop's result dict.
- [ ] **Step 2: Run worker tests filtered to the new cases (`python -m unittest tests.test_worker tests.test_gemini_live -v`); expect FAIL.**
- [ ] **Step 3: Implement** protocol type-set additions, validators, Gemini methods/registration. Prompt: model may ask to open an app by name or edit a file _in the shared folder_; edits need the user's confirmation, so it should say what it is about to change before calling.
- [ ] **Step 4: Run full worker suite; expect PASS** (known flake aside, §Global Constraints).
- [ ] **Step 5: Commit** — `feat(worker): propose open_app and edit_file tool calls`.

### Task 6: Actions consent and workspace folder in main

**Files:**

- Modify: `apps/desktop/main/consent.ts`, `apps/desktop/main/main.ts`, `apps/desktop/shared/ipc.ts` (only if a new status must reach the bar — prefer none in this task)
- Test: extend `apps/desktop/test/consent.test.mjs`

**Interfaces:**

- Produces: `Consent` gains `actions: boolean`; new `actionsPrompt(): ConsentPrompt`-shaped value with buttons `["No actions", "Allow open apps only", "Allow actions and choose a folder"]` and choices mapping to `{actions:false}` / `{actions:true, workspace:false}` / `{actions:true, workspace:true}` (extend the `Consent` type with an optional `workspace` flag rather than overloading existing fields; keep existing prompt tests green by keeping `consentPrompt` untouched).
- Main state: `actionsConsent: boolean`, `workspaceRoot: string | null` (absolute; main-only; never sent to renderer/worker/logs). Folder picked via `dialog.showOpenDialog({properties:["openDirectory","createDirectory"]})` immediately after the actions grant; cancelling ⇒ `workspaceRoot = null`, actions stay on for `open_app` only.

- [ ] **Step 1: Write failing tests** for `actionsPrompt` button/choice parity (every button maps to a choice; cancel-equivalent is first) and for the main-side state outcomes using the existing consent-flow test fakes: grant+folder ⇒ both set; grant+cancel folder ⇒ `actionsConsent=true, workspaceRoot=null`; no-actions ⇒ both off.
- [ ] **Step 2: Run targeted tests; expect FAIL.**
- [ ] **Step 3: Implement** consent additions and the start-session flow: existing mic/screen dialog first; only if a session actually starts, show the actions dialog before `ready`/media start; then the folder dialog when chosen. End Session resets both fields.
- [ ] **Step 4: Run targeted + full desktop tests; expect PASS.**
- [ ] **Step 5: Commit** — `feat(desktop): ask separately for actions consent and workspace folder`.

### Task 7: `open_app` allowlist, launch, and verification in main

**Files:**

- Create: `apps/desktop/main/app-shortcuts.ps1`, `apps/desktop/main/foreground-process.ps1`, `apps/desktop/main/app-launcher.ts`
- Modify: `apps/desktop/main/screen-tools.ts` (add `openApp` via injected `AppLauncherLike`), `apps/desktop/main/main.ts` (wire, gated on `actionsConsent`)
- Test: `apps/desktop/test/app-launcher.test.mjs`, extend `apps/desktop/test/screen-tools.test.mjs`

**Interfaces:**

- Produces:
  - `InstalledApp { name: string; targetPath: string }`
  - `parseAppShortcuts(input: unknown, builtins: InstalledApp[], exists: (p: string) => boolean): InstalledApp[]` — pure; keeps only entries whose target ends `.exe` (case-insensitive), whose `arguments` trim to empty, and whose target exists; packaged/activation entries (no plain target path) dropped.
  - `class AppLauncher { constructor(deps: { listApps(): Promise<InstalledApp[]>; spawn: typeof execFile-ish; foregroundImage(): Promise<string | null>; timeoutMs?: number }); resolve(name: string): { kind: "one"; app: InstalledApp } | { kind: "none" } | { kind: "ambiguous" }; launch(app: InstalledApp): Promise<{ verified: boolean }> }`
  - `ScreenTools.openApp(appName: string): Promise<ScreenToolResult>` — gate `canActions()`; results: verified ⇒ `ok:true, detail:"opened <name> and verified it is in front"`-style fixed text (name echo is the model's own word, fine); unverified ⇒ `ok:true` with "could not verify" wording; none/ambiguous/over-cap ⇒ `ok:false` speakable detail. Launch environment: parent env minus `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and keys starting `BITBOT_`; `detached:true`, `windowsHide:false`, stdio ignored.

- [ ] **Step 1: Write failing tests** — parser: drops args-carrying, non-exe, missing-target, and packaged entries; keeps plain exes + existing builtins. Launcher with fakes: launches resolved path with empty argv and cleaned env; ambiguous name ⇒ no spawn; already-running singleton (fake `foregroundImage` returns the image name, spawned PID exits fast) ⇒ `verified:true`, exactly one spawn; foreground never matches ⇒ `verified:false` but still `ok:true` at ScreenTools level; 11th launch in a session ⇒ refused over-cap.
- [ ] **Step 2: Run targeted tests; expect FAIL.**
- [ ] **Step 3: Implement hosts** — `app-shortcuts.ps1`: bounded (timeout 5 s, maxBuffer 256 KiB, cleaned env like `readWindowsUia`), enumerates user + all-users Start Menu `.lnk` via `WScript.Shell` COM, emitting `{name, targetPath, arguments}` JSON; fixed path via the same `app.asar.unpacked` handling as `uiaScriptPath` (export a sibling `appShortcutsScriptPath` or generalize). `foreground-process.ps1`: returns the foreground window's process image name or null, same bounds. `app-launcher.ts`: builtin table (Notepad, Calculator-classic stub only if a plain exe exists, Paint, Explorer, VS Code, Brave — each a plain exe path main checks with `fs.existsSync`), `listApps` merges host output + builtins through the pure parser, `resolve` case-insensitive exact-then-unique-prefix match, `launch` spawns then polls `foregroundImage` every 250 ms up to `timeoutMs` (default 5000) comparing base image names case-insensitively.
- [ ] **Step 4: Wire** ScreenTools `openApp` behind `canActions: () => actionsConsent` plus the bridge active-task guarantee from Task 1; busy/one-at-a-time enforcement lives in Task 8's wrapper — here just sequential awaits.
- [ ] **Step 5: Run targeted + full desktop tests; expect PASS.** Format with Prettier.
- [ ] **Step 6: Commit** — `feat(desktop): open allowlisted apps by name and verify the window`.

### Task 8: `edit_file` containment, confirmation, and atomic write in main

**Files:**

- Create: `apps/desktop/main/file-editor.ts`
- Modify: `apps/desktop/main/screen-tools.ts` (add `editFile`, busy guard), `apps/desktop/main/main.ts` (wire with workspace + native confirm)
- Test: `apps/desktop/test/file-editor.test.mjs`

**Interfaces:**

- Produces:
  - `class FileEditor { constructor(deps: { workspaceRoot: () => string | null; confirm: (summary: { basename: string; oldLines: number; newLines: number }) => Promise<boolean>; isCurrentTask: () => boolean }) }`
  - `editFile(relPath: string, content: string): Promise<ScreenToolResult>` — `ok:false` details are fixed speakable reasons (no folder chosen; outside the shared folder; file not found; not a plain text file; changed while confirming; busy right now); `ok:true` detail carries byte/line counts only.
  - ScreenTools busy guard: while any action (`openApp`/`editFile`) is in flight, further action calls return `ok:false` "busy" immediately (checked before dispatch, released in `finally`).

- [ ] **Step 1: Write failing tests** (temp dirs only): `../escape.txt` and absolute path refused; symlinked parent escaping the workspace refused (skip-if-privilege-denied guard); target is a symlink ⇒ refused; target with `nlink > 1` ⇒ refused (create hardlink); non-UTF-8 existing file ⇒ refused, file byte-identical after; UTF-8 BOM file ⇒ BOM preserved, content replaced; confirm ⇒ false ⇒ byte-identical; `isCurrentTask` flips false during confirm ⇒ no write; file modified between proposal and confirm-answer ⇒ refused changed-underneath; success ⇒ atomic content present, mode bits preserved, no temp file left behind; second concurrent `editFile` ⇒ busy refusal, first still completes.
- [ ] **Step 2: Run targeted tests; expect FAIL.**
- [ ] **Step 3: Implement** per spec §5.3/§6 item 6 exactly: strict `TextDecoder("utf-8", {fatal:true})` both sides with BOM handling, `realpath` parent containment, `lstat` regular-file/symlink checks, stat snapshot (mtimeMs+size) re-checked after confirm alongside `isCurrentTask()`, temp file `<dir>/.bitbot-edit-<uuid>.tmp` with target mode applied, `renameSync`, temp cleanup on every failure path.
- [ ] **Step 4: Wire** main: `confirm` = `dialog.showMessageBox(bar, …)` with basename + old/new line counts, buttons `["Discard", "Apply edits"]`, default Discard (button index 0); `isCurrentTask` from the bridge's active-task state via Task 1's request context (pass the task's validity closure through `ScreenToolRequest` — extend the interface in this task and its Task 1 tests).
- [ ] **Step 5: Run targeted + full desktop tests; expect PASS.**
- [ ] **Step 6: Commit** — `feat(desktop): edit files in the chosen folder only after confirmation`.

### Task 9: Fake-session end-to-end, docs, and final verification

**Files:**

- Create: `tests/fixtures/live/write-actions-flow.json` (fake script: `open_app` then `edit_file` proposals with scripted `tool_result`s)
- Modify: `CHANGELOG.md` (Unreleased), `README.md` (one honest line on actions where capabilities are described), `apps/desktop/main/README.md` (launcher/editor hosts), `workers/agent/README.md` (new tools)
- Test: extend worker tests to run the new fixture through `FakeLiveSession` if the existing harness pattern supports it (mirror the diagram-flow test), else a focused script-shape test.

- [ ] **Step 1: Write the failing test/fixture**, run it, expect FAIL (unknown tool/message).
- [ ] **Step 2: Wire the fixture** through the existing fake-session plumbing only (no new harness), run worker tests, expect PASS.
- [ ] **Step 3: Docs/changelog updates** per spec §7; keep README claims exactly as implemented (allowlist, folder, confirmation).
- [ ] **Step 4: Full verification** — root `npm test`, Python contracts, worker suite, `npm test -w @bitbot/desktop`; then `git status` clean except intended files. Record exact commands + OS (Windows 11, Node/Python versions used) for the PR body.
- [ ] **Step 5: Commit** — `test(worker): cover the write-actions fake flow` and docs commit `docs: document bounded write actions`.
- [ ] **Step 6: PR readiness (not in this plan's commits)** — run OCR (`npm run review -- --delegate` if no provider key), address findings, paste the OCR summary block into the PR template; list remaining live checks (Stage 3 user run: open Notepad verified, edit with Apply writes/Stop writes nothing, timing summary attached).

> Live check after Tasks 4–8 (user-run, Windows 11, `gemini_live`): "open Notepad" launches and verifies; "edit <file in chosen folder>" shows the confirmation, Apply writes, Discard and Stop-during-dialog write nothing; "open some unknown app" refuses speakably. Attach `scripts/timing-summary.mjs` output to the PR.
