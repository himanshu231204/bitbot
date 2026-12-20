# Compact BitBot voice bar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox syntax.

**Goal:** Deliver the compact desktop interaction slice of #81 using the original BitBot logo and existing session controls.

**Architecture:** One existing Electron main window with a bounded presentation mode, one sandboxed renderer and a fixed typed IPC surface. Main remains responsible for consent, capture, task cancellation and native actions; the renderer never commands actions directly.

**Tech Stack:** TypeScript, Electron, React, Vite, Tailwind, Vitest, Node test runner, Playwright.

**Spec:** [2026-12-20-compact-voice-bar-design.md](../specs/2026-12-20-compact-voice-bar-design.md)

## Global Constraints
- Branch from main; do not modify main or change dependencies or worker contracts for this slice.
- Preserve `assets/bitbot-logo.png` and generated `assets/icons/bitbot-64.png` artwork. Keep its existing Vite import in Bar.tsx.
- Keep independent mic/screen labels, immediate Stop, separate end-session behavior, capture protection and secure preload. No hidden ongoing capture when the user dismisses an active bar.
- No new pointer or review dispatch: #30/#33/#34, #37–39, #98 and #18 retain their acceptance responsibilities.
- Real provider and physical Windows/DPI evidence must be distinguished from mocked tests.

## Review Focus
- Required API-key form must be reachable even when default compact; add a required-key auto-expansion test.
- A user collapses a locally edited diagram: reopening retains the mounted canvas and its local state; add collapse/reopen canvas test.
- Speech outlasts completed model turn: Stop remains enabled; preserve existing regression and add compact-mode assertion.
- Shortcut already owned by another Windows app: no crash, no invisible idle window; test false registration result.
- Pending consent, capture, speech or task: shortcut must not hide privacy indicators; test all blocked-hide states with a fake window.

### Task 1: Compact and expanded renderer

**Files:** Modify `apps/desktop/renderer/src/Bar.tsx`, `apps/desktop/renderer/src/styles.css`, `apps/desktop/test/renderer/bar.test.tsx`.

**Interfaces:** Existing `BitBotApi` and existing `Bar` event handlers; expose one renderer `BarView = "compact" | "expanded"` state. Task 2 will add a narrowly typed `setBarView(view): Promise<void>` main IPC; Task 1 does not require it.

- [ ] RED: add tests using the existing `render(<Bar />)`/fake API harness: default compact shows original logo (nonempty local `img.src` and no generic replacement), visible mic and screen status, Start/End and Stop, Expand; expanded exposes the request textbox, transcript and settings; collapse hides panels (not unmounting canvas) while preserving draft. Test required key auto-expands and that a new diagram auto-expands; collapse/reopen a moved node without losing its position. Test that compact mode retains enabled Stop during working and speaking. Update setup of existing panel-specific tests to explicitly expand when needed; retain their assertions.
- [ ] Run `npm run test:renderer -w @bitbot/desktop -- test/renderer/bar.test.tsx`. Expected: new assertions fail for absent state/controls; existing unrelated tests pass.
- [ ] GREEN: reuse local logo import, with 24/32 DIP sizes and existing BitBot palette. Place compact controls and privacy indicators outside the expandable panel; add a labelled button with `aria-expanded` and `aria-controls`. Keep hidden expanded content mounted, while hiding it from keyboard/accessibility navigation using the native hidden attribute; protect focused fields by moving focus to the toggle when collapsing. Auto-expand key/diagram on their meaningful state transitions, not every render. Keep user draft and diagram edits; no new live action or review logic. Use actual state and existing notices; render speaking without replacing independent mic/screen labels.
- [ ] Re-run renderer tests and `npm run typecheck -w @bitbot/desktop`. Expected: pass.
- [ ] Commit `feat(desktop): add compact and expanded BitBot voice bar`.

### Task 2: Window presentation and global shortcut

**Files:** Create `apps/desktop/main/bar-window.ts`, `apps/desktop/test/bar-window.test.mjs`; modify `apps/desktop/main/main.ts`, `apps/desktop/shared/ipc.ts`, `apps/desktop/preload/preload.ts`, `apps/desktop/renderer/src/Bar.tsx`, renderer fake API test setup.

**Interfaces:** `BarView = "compact" | "expanded"` in shared IPC; `setBarView(view: BarView): Promise<void>` on BitBotApi and matching explicit channel; main rejects any other value or non-bar sender. A pure `barBounds(workArea: Rectangle, view: BarView, current?: Rectangle): Rectangle` clamps dimensions/position; a testable `toggleBarShortcut(window, mayHide: boolean): void` operates only on show/focus/hide/restore and checks destruction. The main caller computes mayHide using current session, pending consent and playback; when uncertain it must reveal/focus rather than hide.

- [ ] RED: add node tests for compact 520×180 DIP and expanded 720×640 DIP (bounded by work area), negative-origin displays, small work area, and preserved clamped user position; mock window with destroyed/minimized/visible/focused states and assert shortcut reveals/restores and focuses when necessary, hides only visible focused idle windows, and never hides active/pending consent/speech. Test shortcut register failure/unregister through injected register/unregister callbacks. Cover valid/invalid presentation messages through the same main authorization pattern as existing IPC; test preload channel parity.
- [ ] Build and run `node --test apps/desktop/test/bar-window.test.mjs`. Expected: failure because new helper/tests have not been implemented.
- [ ] GREEN: implement geometry and shortcut helper; use main's fixed view dimensions, chosen display work area, existing createBar Window security and local asset bundling. Main sets always-on-top without making the bar nonfocusable, positions initially on the active/cursor display, clamps to work area, exposes only view enum to renderer, never accepts requested arbitrary bounds. Register `Control+Shift+Space` on Windows/Linux and `Control+Space` on macOS at readiness; register false is a recoverable availability notice/log, avoid hiding if registration failed; unregister only this accelerator on quit. Keep current second-instance restoration and worker shutdown. Preserve active consent privacy by deriving safe hide status in main; if pending work is not conclusively idle, keep the bar visible. Preserve local Escape and all worker task gates.
- [ ] Replace the existing canvas-only main resizing with shared view sizing; renderer requests compact/expanded via typed preload after state change and preserves other event behavior. Verify local key and diagram automatic expansion. Ensure test mocks implement only the narrow API; avoid changing worker protocol.
- [ ] Run `npm run build -w @bitbot/desktop && node --test apps/desktop/test/bar-window.test.mjs apps/desktop/test/bridge.test.mjs`, `npm run test:renderer -w @bitbot/desktop`, and typecheck. Expected: all pass.
- [ ] Commit `feat(desktop): add safe floating bar presentation and shortcut`.

### Task 3: E2E, docs, and review

**Files:** Modify `apps/desktop/test/e2e/` existing milestone cases as needed, `docs/m1/ui-spec.md`, `apps/desktop/README.md`, root `README.md`, `CHANGELOG.md`.

**Interfaces:** Task 1/2 renderer controls and IPC. Keep the existing worker fake fixture and desktop drawing-disabled E2E setup.

- [ ] RED: extend an existing Playwright fake-worker case to assert compact → expanded input interactions, independent statuses, typed request, Stop while active; verify automatic canvas expansion and late stopped result does not restore old content. Capture compact/expanded screenshots from deterministic fake session; no real user data. Run the E2E case to confirm any new behavior missing.
- [ ] GREEN: correct only demonstrated behavior gaps; document default compact, controls, shortcuts, settings, asset path and safety boundaries. Add changelog entry under Unreleased and update README status without implying full live pointer integration.
- [ ] Full verification from repo root:
  - `npm ci`
  - `python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt`
  - `npm test`
  - `python -m unittest discover -s tests/contracts -p "test_*.py"`
  - `cd workers/agent && python -m unittest discover -s tests -t .`
  - `npm run typecheck -w @bitbot/desktop`
  - `npm test -w @bitbot/desktop`
  - `npm run smoke -w @bitbot/desktop`, `npm run e2e -w @bitbot/desktop` (use Xvfb on headless Linux).
  - `pre-commit run --all-files` if available.
  Expected: zero failures; report skips and any network/environment constraint explicitly, no unearned pass.
- [ ] Commit and run repository OCR in delegation mode `npm run review -- --delegate`; perform actual review, fix findings, use genuine summary in PR; do not invent checks. Open a draft PR if remote CI is required to verify unavailable local dependencies; leave it draft and document unverified checks.
- [ ] Final review against spec and full suite. Open PR targeting main, use "Refs #81" rather than closing until live integration and Windows acceptance; include reviewed screenshot evidence when actually captured, CI links, remaining physical 100/150/200% DPI and #18/#30/#33/#34/#98 dependencies. Do not merge automatically.
