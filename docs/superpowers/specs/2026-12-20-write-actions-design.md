# Write Actions: Read, Point, Open, and Edit (#31, #30, then bounded actions)

Status: builder-checked 2026-12-20 (6 resolutions folded in, §6); awaiting user approval (Option C — hybrid staged).

## 1. Intent and Why

The 2026-12-20 live test of #80 proved the continuous voice/screen session works on
Windows 11 hardware, but the user found the obvious limit: BitBot can talk about the
screen and draw in its own canvas, yet it has no write permission — it cannot open an
app or edit a file. That is by design so far, not a missing setting:

- The worker's tool registry has exactly four tools (`draw_diagram`, `read_screen`,
  `show_annotation`, `clear_annotations`, `workers/agent/bitbot_worker/worker.py`),
  and the Gemini Live prompt tells the model "You cannot click or type yet."
- Electron main refuses every screen request with `ok: false` ("not available yet",
  `apps/desktop/main/worker-bridge.ts` `onScreenRequest`).
- The read-only Windows UI Automation reader merged in #102
  (`apps/desktop/main/ui-automation.ts`) is a standalone foundation: not connected to
  the worker, the bridge, or the renderer.

This change gives BitBot a staged, safe path from observing to acting: first it can
read the foreground window's controls for real, then point at them, then — under
separate, revocable permission — open allowlisted apps and edit files inside one
user-chosen folder after a visible confirmation. Electron main remains the only
process that authorizes, dispatches, or writes anything (per `AGENTS.md`); worker
output stays a proposal, validated against the active task and target.

## 2. Scope: Goals, Non-Goals, and Anti-Goals

### Goals (staged, each stage independently mergeable and live-testable)

1. **Stage 1 — Real `read_screen` (#31 wiring).** Main runs the existing `UiaReader`
   under the active-task + screen-consent gate and answers the model's `read_screen`
   tool call with the snapshot (element refs `e1…`, names, types, bounds,
   `snapshot_id`). Stop, a new task, Pause sharing, consent revocation, or session
   end invalidates the reader and aborts in-flight reads.
2. **Stage 2 — Real pointing (#30 overlay).** `show_annotation` resolves the ref
   against a fresh UIA read (`UiaReader.resolve`) and draws a click-through ring +
   label at the element's current bounds; stale or changed targets are refused.
   Annotations clear on Stop, completion, new task, or when the target no longer
   resolves. This stage changes no permissions — pointing is not clicking.
3. **Stage 3 — Bounded direct actions (the write permission).** Two new tool
   proposals, executed only by main under a separate actions consent:
   - `open_app`: the model names an app in words ("notepad", "brave"). Main resolves
     the name against an allowlist it builds itself (installed-app shortcuts) and
     launches the resolved target with no model-supplied path, arguments, or
     environment. Ambiguous or unknown names are refused with a speakable reason.
     After launch, main verifies a matching window reaches the foreground within a
     short timeout and the tool result says verified vs. unverified.
   - `edit_file`: the model proposes a relative path inside the one workspace folder
     the user picked for the session plus the full new text content (bounded size).
     Main checks the resolved real path stays inside that folder, shows a native
     confirmation naming the file and the size of the change, and only on explicit
     Apply writes the file (existing text files only). Discard, dialog dismissal,
     Stop, or a superseding task means no write.
4. **Measurements.** Emit the already-reserved timing stages where they apply
   (`overlay_display` for Stage 2, `verified_action` for Stage 3) through the same
   opt-in `BITBOT_TIMING_LOG` path with its privacy allowlist. Latency claims stay
   separate from targets, per repo rules.

### Non-Goals (explicitly deferred)

- Synthetic click/typing input and post-click verification (#78, #33, #36, #37):
  Stage 2 points without clicking; Stage 3 opens/edits without synthesized input.
- A shell/PowerShell tool, arbitrary commands, paths, or arguments from the model.
- Creating, deleting, moving, or renaming files; editing outside the chosen folder.
- Browser automation (Playwright/Brave) and connectors/MCP plugins.
- Persisting the actions consent or workspace folder across sessions (the
  credential-store/permissions UI is #17 territory).
- A diff _editor_ UI: Stage 3 confirmation is a native dialog summary (file, lines
  or bytes changed), not a visual diff view. A visual diff is a follow-up.

### Anti-Goals

- The worker or model never mints task IDs, never resolves filesystem paths, and
  never executes or writes anything itself; main is sole authority.
- No model string is ever used as an executable path, command argument, or file
  path without main-side resolution and containment checks.
- A proposal from a stopped, superseded, or completed task can never dispatch,
  confirm, or write — including a confirmation dialog answered after Stop.
- No file contents, snapshots, element values, keys, or absolute user paths in logs
  or timing records (the UIA host already strips values/passwords and edit subtrees;
  Stage 3 adds count/length-only reporting).
- No permission is bundled: screen/mic consent, actions consent, and workspace
  choice are separate asks, each revocable by ending the session.

## 3. Constraints

- **Main owns authorization, cancellation, dispatch (`AGENTS.md`):** new bridge
  handlers are injected options with fail-closed defaults (absent handler = the
  current refusal), mirroring the existing `canAcceptVoiceTurn` gate pattern.
- **Contracts first (`CONTRIBUTING.md`):** Stage 3 adds `open_app` and `edit_file`
  message types to `packages/contracts/schema/message.v0.schema.json` in the same
  change, with valid/invalid fixtures in `tests/fixtures/messages/` checked by both
  Node and Python tests, plus matching updates in worker `protocol.py` and the
  bridge `FROM_WORKER` set. Stage 1 reuses the existing `read_screen` message and
  the reserved `snapshot_id` tool-result field; no schema change is expected there.
- **Offline CI testability:** all automated tests use synthetic inputs — fake UIA
  sources (the `UiaReader` constructor already accepts one), fake dialog/launcher
  injections, `StubRunner`, loopback media. No test needs a key, mic, display, or
  the real filesystem outside a temp directory.
- **Renderer sandbox unchanged:** bar stays sandboxed with `contextIsolation`;
  new main→renderer surface is limited to status/notice events over the existing
  preload pattern (channel literals re-checked by tests). Dialogs are native main
  dialogs, not renderer prompts.
- **Repo conventions:** Conventional Commits with issue refs, Prettier/Ruff,
  gitleaks-clean fixtures (synthetic content only), README/docs updated when the
  interface changes, OCR review before the PR.

## 4. Approaches Considered

1. **Roadmap-first (read → point → UIA click):** finish grounding and arrive at
   actions only via real control clicks (#31 → #30 → #33/#36/#37 → #78).
   _Rejected as the whole plan:_ safest and most aligned with the design notes, but
   the literal user ask (open an app, edit a file) stays weeks away behind the
   click-verification chain, and file editing through synthetic typing is the
   least safe way to write.
2. **Direct tools first:** `open_app`/`edit_file` up front with an allowlist and
   confirmation, before any screen grounding. _Rejected:_ the model names targets
   it cannot verify on screen, the security surface lands before the consent/UI
   patterns are proven, and it fights the repo rule that proposals are validated
   against the active task _and target_.
3. **Hybrid staged (chosen):** Stage 1 read + Stage 2 point build the grounding and
   invalidation machinery; Stage 3 adds the two bounded direct tools — allowlist
   resolution by main, folder containment, native confirmation, verified-open
   reporting — while UIA click/typing waits for #78. _Tradeoff:_ two action
   mechanisms eventually coexist (direct tools now, control clicks later), but
   each stage is independently useful, testable offline, and live-testable by the
   user on Windows hardware after every stage.

## 5. Design Specification

### 5.1 Stage 1 — Wire `read_screen` (#31)

- `main.ts` constructs one `UiaReader` per app run (or per session) and passes a
  screen-tools handler into `WorkerBridge` options. The bridge's `onScreenRequest`
  keeps its fail-closed default; when a handler is injected it awaits the handler
  and answers with the returned `tool_result` instead of the refusal. Validation
  of task currency stays in the bridge.
- The main-side handler checks, in order: session is live, the task is still the
  bridge's active task, `consent.screen` is true, and screen sharing is not
  paused. Any failure returns the same speakable refusal shape as today.
- It calls `reader.capture(signal)` with an `AbortController` the handler aborts
  on Stop/new task/session end; `reader.invalidate()` is called on those same
  transitions (and on Pause sharing / consent revocation), matching the reader's
  documented caller contract in `ui-automation.ts`.
- The snapshot reaches the model through the existing `tool_result` channel:
  element list (`ref`, `name`, `type`, `bounds`) serialized in `detail`, with
  `snapshot_id` in the schema's reserved field so refs stay bound to the snapshot
  (exact serialization is a builder decision, §6, but it must round-trip through
  the worker's `_ask_desktop` result handling and the contract fixtures).
- Gemini Live system prompt: `read_screen` is now available; still state plainly
  that clicking/typing is not available yet (Stage 2/3 wording updated per stage).

### 5.2 Stage 2 — Overlay pointing (#30)

- Main owns a transparent, click-through overlay window (new work in
  `apps/desktop/overlay/`, per that README's plan). `show_annotation` resolves
  `(snapshot_id, ref)` via `UiaReader.resolve` against a fresh read; failure
  (stale, moved, capped name, window changed) returns `ok: false` and invalidates
  the snapshot. Success positions a ring + label at the returned physical-pixel
  bounds on the correct display (`UiaBounds` are physical pixels, monitors may be
  negative) and emits `overlay_display` timing.
- The ring is **static** at its display-time bounds (builder-check resolution,
  §6): it does not continuously track the element. Continuous tracking would need
  periodic re-resolution and is deferred; a static ring is safe here because it
  authorizes nothing — guidance only, never a click target.
- `clear_annotations` always succeeds (idempotent) and hides the ring. Annotations
  also clear on Stop, new task, completion, Pause sharing, and session end, and
  when a later `read_screen`/`show_annotation` supersedes them.
- Overlay bounds are re-resolved at display time only — nothing here authorizes a
  future click at those coordinates without the #78 revalidation chain.

### 5.3 Stage 3 — Bounded `open_app` and `edit_file`

**Contracts.** New worker→desktop message types mirroring `read_screen`'s shape:

| Message     | Payload                                                                                     | Notes                                                     |
| ----------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `open_app`  | `{ "call_id": string, "app": string (1–60 chars) }`                                         | Name only; no path/args ever.                             |
| `edit_file` | `{ "call_id": string, "path": string (relative, ≤260 chars), "content": string (≤64 KiB) }` | Relative to the session workspace; main does containment. |

Both answer through the existing `tool_result` (`ok`, speakable `detail` with
counts/reasons only). Worker validates argument shapes in its tool registry
(exactly as `_show_annotation` does today) before proposing; main re-validates
everything under the contract schema as the authority.

**Consent.** `Consent` gains a separate, default-off actions grant, asked in its
own dialog step after the existing mic/screen consent (buttons like "No actions" /
"Allow actions this session"). When actions are granted, the workspace folder is
chosen with a native folder dialog at grant time (avoiding mid-task dialogs), and
**cancelling that picker leaves actions enabled for `open_app` only** with no
workspace: `edit_file` then refuses with a "no folder chosen" reason until a folder
is picked in a later session (user decision at builder check, 2026-12-20). Nothing
persists beyond the session. `main.ts` tracks
`actionsConsent` + `workspaceRoot` (absolute, main-only, never sent to the
renderer, worker, or logs).

**`open_app` dispatch (main).** At grant time main builds an in-memory allowlist:
Start Menu shortcuts (user + all-users) parsed for display name and target path,
plus a short built-in table of well-known apps (Notepad, Calculator, Paint,
Explorer, VS Code, Brave, …) resolved via `where`-style lookup in main. Matching
is case-insensitive on the display name; zero or multiple _distinct-target_
matches refuse. V1 eligibility is plain `.exe` targets only: shortcuts carrying
embedded arguments, working-directory requirements, non-`.exe` targets, or
packaged-app activation entries are excluded from the allowlist rather than
launched with altered semantics (builder-check resolution, §6). Launch is a fixed,
detached `execFile` spawn of the resolved target with an empty argument list,
working directory = the target's folder, and a cleaned environment (user
environment minus provider keys and `BITBOT_*` variables) — the model's string
never touches the command line. Verification: poll for up to ~5 s for a window
owned by the launched process (matched by PID, or by expected image name for
singleton/hosted processes); an already-running singleton that simply focuses its
existing window counts as verified when that window's process matches. Both
outcomes return `ok: true` — `opened and verified` vs.
`opened but could not verify` — so the model never retries into duplicate
launches on an unverified report. A per-session cap (e.g. 10 launches) bounds
runaway loops; Stop during verification cancels reporting for the old task.

**`edit_file` dispatch (main).** Validation chain, all in main: actions consent
on and a workspace folder chosen; task still active; path is relative, contains
no absolute drive/UNC root; `realpath` of the parent stays inside
`workspaceRoot` (symlink escapes refuse); target exists, is a regular file, is
not itself a symlink, and has no other hard links (rename would silently split
them); existing content and proposed content both decode as strict UTF-8
consistent with the file's detected BOM (a UTF-8 BOM present on the file is
preserved; non-UTF-8 files are refused, never converted); proposed content
≤ 64 KiB; line endings are written as proposed. Then a native confirmation
(`dialog.showMessageBox`, attached to the bar): file name (basename only),
approximate lines changed, buttons **Apply edits** / **Discard**. After the
dialog resolves, main re-checks the task epoch (Stop/new task during the dialog
discards silently — the native dialog cannot be force-closed, so its eventual
answer is simply ignored) and re-stats the file (mtime/size changed since
proposal ⇒ refuse as changed-underneath). Apply writes atomically: temp file in
the same directory carrying the target's mode bits, then rename over the target.
Result detail carries only counts (bytes written, lines) — never content.

**One action at a time.** While an `edit_file` confirmation is pending, further
action proposals (`open_app`/`edit_file`) are refused as busy rather than queued;
the model can retry after the user answers. This avoids stacked dialogs and
ambiguous ordering (builder-check resolution, §6).

**Cancellation.** Stop/new-task/session-end must: invalidate the reader, clear
annotations, cancel pending verification loops, and make any in-flight
confirmation a no-write. The bridge already drops late worker events per task;
dispatch-side epoch checks are the second line, mirroring #21's isolation.

### 5.4 Worker and prompt changes

- Tool registry gains `open_app`/`edit_file` validators (Stage 3) emitting the new
  messages; `FakeLiveSession` script fixtures gain scenarios for each stage so
  offline end-to-end tests exercise proposal → result.
- Gemini Live instructions updated per stage: after Stage 1 the model may read
  controls; after Stage 2 it may point; after Stage 3 it may ask to open an app or
  edit a file _in the shared folder_, and must expect the user to confirm edits.
  The "cannot click or type yet" line remains until #78.

### 5.5 Timing

Reuse `TimingLog` allowlist; add stages only through its existing extension
pattern with tests: `overlay_display` (desktop domain, Stage 2),
`verified_action` (desktop domain, Stage 3 open-app verification and applied
edits). No new log destinations; `scripts/timing-summary.mjs` gains the spans only
if offline fixtures prove the extension point insufficient (builder decision, §6).

## 6. Decisions Left to the Builder (with defaults)

- Exact `tool_result.detail` serialization for the Stage 1 snapshot (default:
  compact JSON string; must fit `maxBuffer`-style caps and existing schema).
- Handler injection shape in `BridgeOptions` (default: one optional
  `screenTools`/`actions` handler object; absent = fail-closed refusal as today).
- Workspace-folder picking at grant time vs. first-edit time (default: grant
  time, in the same consent flow).
- Start Menu enumeration details and the built-in app table contents (default:
  `.lnk` name/target scan, no registry parsing; table only for apps the scan
  commonly misses, each entry plainly listed in code).
- Overlay implementation: one window spanning the virtual screen vs. one per
  display (default: single-origin virtual-screen window if it stays reliable on
  mixed DPI; per-display if coordinates misbehave — decide by live test).
- Whether `timing-summary.mjs` needs changes for the new stages (default: no —
  reuse generic per-stage reporting if present, else minimal addition with tests).

### Resolved at builder check (2026-12-20)

Settled as the builder's calls and folded into §5 above; the user picked item 1.

1. **Folder picker cancelled** → actions stay enabled for `open_app` only; no
   workspace, `edit_file` refuses until a folder is chosen. _(User's decision.)_
2. **Verified `open_app`** → PID/image-matched window within ~5 s, including
   already-running singletons that focus; unverified launches still return
   `ok: true` ("opened but could not verify") so the model never retries into
   duplicates.
3. **Shortcut eligibility** → v1 allowlist takes plain `.exe` targets only;
   embedded arguments, working-directory dependence, non-`.exe` targets, and
   packaged-app activation entries are excluded (refused as "not in allowlist"),
   never launched with altered semantics. Cleaned launch environment strips
   provider keys and `BITBOT_*` only.
4. **Concurrent proposals** → one action at a time; proposals during a pending
   `edit_file` confirmation are refused as busy. Stop cannot force-close the
   native dialog, so its answer is discarded by epoch check — no write.
5. **Annotation tracking** → static ring at display-time bounds, cleared on
   lifecycle events/superseding reads; no periodic re-resolution in Stage 2.
6. **Write fidelity** → strict UTF-8 both sides, BOM preserved, non-UTF-8
   refused (never converted); symlink targets and hardlinked files refused;
   target mode copied to the temp file before rename; line endings as proposed.

## 7. Verification and PR Evidence

Per repo rules, each stage's PR reports exact commands, OS, and remaining hardware
checks; measured latency is reported separately from targets.

- **Contracts:** `npm test` (root) and Python contract tests with new valid/
  invalid fixtures for `open_app`/`edit_file`.
- **Worker:** `python -m unittest discover -s tests -t .` in `workers/agent`
  (tool validators, fake-session stage scenarios). Note: one pre-existing flaky
  timing test (`test_mute_purges_queued_audio…`) was observed on unmodified
  `main` during setup — flakes there are not regressions from this work.
- **Desktop:** `npm run build -w @bitbot/desktop` + desktop test suite with
  injected fake UIA sources, fake dialogs, and fake launchers covering: refusal
  when consent/pause/task gates fail, snapshot invalidation on Stop, stale-ref
  refusal, path-containment escapes (including symlinks), confirmation discarded
  by Stop, changed-underneath refusal, allowlist ambiguity refusal.
- **Live (user-run on Windows 11, gemini_live):** after each stage — Stage 1:
  "what buttons are in this window?" answered from `read_screen`; Stage 2: "show
  me Play" rings the real control and clears on Stop; Stage 3: "open Notepad"
  launches and verifies, "edit notes.txt …" shows the confirmation, Apply writes,
  Discard/Stop writes nothing. Timing log summarized with
  `scripts/timing-summary.mjs` and attached as evidence, hardware checks called
  out explicitly.
- **Review:** OCR (`npm run review`, delegate mode if no provider key) run on the
  committed branch before the PR, findings addressed or explained in the PR.

Related issues: #31 (reader wiring), #30 (overlay), #34 (VS Code guidance test),
#33/#36/#37 (stale-frame/action revalidation), #78 (native click acceptance),
#80 (live session this builds on). Stage 3's direct tools are the new surface;
no existing issue numbers them yet.
