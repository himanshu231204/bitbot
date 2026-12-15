# BitBot bar: live transcript view + renderer control tests (#14)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a live transcript of user and BitBot lines to the bar, add Ctrl+M mute, and add renderer tests covering every control (Start/End, Mute, Stop, typed input, double Escape, transcript rendering, sharing indicator), all pinned to the same message protocol (#9 already built).

**Architecture:** `renderer/src/transcript.tsx` accumulates `TranscriptEvent`s by task/role, renders user vs BitBot lines, keeps partial lines dimmed and `aria-hidden` until `final`, and clears on new session. `Bar.tsx` mounts it beside the existing single-line caption and adds a `Ctrl+M` keydown handler guarded against firing while typing. Renderer tests run under Vitest + React Testing Library + jsdom with a mocked `window.bitbot`. Main creates the bar window with `setContentProtection(true)` (already true), asserted by a preload/bridge test.

**Tech Stack:** TypeScript, React 19, Vite, Tailwind/shadcn/ui (existing), plus Vitest, React Testing Library, jsdom (new dev deps in `apps/desktop/package.json`).

**Spec:** `docs/m1/ui-spec.md` (bar + keyboard + accessibility), `docs/m1/architecture.md` (IPC surface), `apps/desktop/shared/ipc.ts` (channel names/types), `docs/design.md` issue #14 acceptance.

## Global Constraints

- Node >= 22.13; Electron renderer sandboxed — `contextIsolation`, `nodeIntegration: false`, CSP `script-src 'self'`, `connect-src 'none'`; renderer never holds the API key or makes network requests.
- IPC channels and method names in `shared/ipc.ts` are the single source of truth; preload repeats channel strings; `test/bridge.test.mjs` keeps the two lists in step.
- Do not commit real recordings, screenshots of real desktops, account data, or API keys; tests use synthetic input only.
- `Bar.tsx` existing controls keep their IDs (`#session`, `#mute`, `#stop`, `#ask-text`, `#status`, `#reply`, `#notice`).
- Transcript partials are not announced (`role="status"` + `aria-live="polite"` only for final lines — `docs/m1/ui-spec.md` accessibility rule).
- A single Esc does nothing; two Esc presses within 1 s call `stopTask()`.

## Review Focus

| Input / condition | Expected behavior | Pinned in task |
|---|---|---|
| `onTranscript` user partial line (`final: false`) | Rendered dimmed, not announced | Transcript |
| `onTranscript` model final line | Rendered normal, announced via `role="status"` | Transcript |
| New `startSession` while transcript exists | Transcript cleared | Transcript |
| Stop while text box has unsent text | Text box stays usable; typed text preserved while in flight | Bar |
| Single Esc | No stop call | Bar (double Escape) |
| Double Esc within 1 s | `stopTask()` called once | Bar (double Escape) |
| Ctrl+M while focused in text input | Mute does not fire | Bar (Ctrl+M) |
| `mic.state === "off"` | Mute button reads "Mic off", disabled | Bar (Mute) |
| `setContentProtection(true)` on bar window | Bar excluded from screen capture | Main/capture |

---

### Task 1: Add renderer test tooling (Vitest + RTL + jsdom)

**Files:**
- Modify: `apps/desktop/package.json` — add devDependencies `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@vitejs/plugin-vitest`
- Modify: `apps/desktop/package.json` — add `test:renderer` script
- Create: `apps/desktop/vitest.config.mts`
- Create: `apps/desktop/renderer/src/setupTests.ts`

**Interfaces:** Produces nothing consumed by later tasks; enables all renderer tests.

- [ ] Step 1: Write `vitest.config.mts` pointing at `renderer/src` with jsdom environment and RTL + jest-dom globals.
- [ ] Step 2: Run `npm run test:renderer -w @bitbot/desktop` → fails (no test files yet).
- [ ] Step 3: Commit.

### Task 2: Transcript component

**Files:**
- Create: `apps/desktop/renderer/src/transcript.tsx` — `Transcript({ events })` accumulator/renderer
- Modify: `apps/desktop/renderer/src/Bar.tsx` — mount `<Transcript />` beside `#reply`, clear on new session

**Interfaces:**
- Consumes `TranscriptEvent[]` from `shared/ipc.ts`; produces JSX only.

- [ ] Step 1: Write failing test `apps/desktop/test/renderer/transcript.test.mjs`: user partial (`final:false`) appears dimmed/`aria-hidden`, model final line announced, multiple roles ordered, cleared on new session.
- [ ] Step 2: Run → FAIL (component missing).
- [ ] Step 3: Implement `Transcript` grouping by role, `aria-live="polite"` only on final lines, partials dimmed + `aria-hidden`, `clear()` method.
- [ ] Step 4: Mount in `Bar.tsx`, clear on session start.
- [ ] Step 5: Run → PASS; commit.

### Task 3: Ctrl+M mute shortcut

**Files:**
- Modify: `apps/desktop/renderer/src/Bar.tsx`

**Interfaces:** Consumes `window.bitbot.micStatus()`/`setMuted()`; toggles `muted` ref + calls `setMuted`. Guards against firing when `document.activeElement` is the text input or a button.

- [ ] Step 1: Write failing test: keydown `Ctrl+M` calls `setMuted(!muted)`; keydown `Ctrl+M` while focused in `#ask-text` does not call `setMuted`.
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement keydown listener in `Bar.tsx`.
- [ ] Step 4: Run → PASS; commit.

### Task 4: Bar control tests (Start/End, Mute, Stop, typed input, double Escape, sharing indicator)

**Files:**
- Create: `apps/desktop/test/renderer/bar.test.mjs`

**Interfaces:** Mocks `window.bitbot` with `onState/onMicStatus/onScreenSharing/onTranscript/onSpeech/onDiagram/onError`, `startSession/endSession/stopTask/sendText/setMuted/micStatus`.

- [ ] Step 1: Write failing tests: Start → state listening, buttons reflect session; End → idle; Mute toggles `aria-pressed` and calls `setMuted`; Mute disabled + reads "Mic off" when `mic.state === "off"`; Stop disabled unless working, click calls `stopTask`; typed input submits request and clears (preserves text typed while in flight); single Esc does nothing; double Esc within 1 s calls `stopTask` once; sharing line text for `gemini`/`local`/`null` and mic live/muted.
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: `Bar.tsx` already implements most; adjust any assertion gaps (e.g. expose transcript events so tests can drive it).
- [ ] Step 4: Run → PASS; commit.

### Task 5: Capture exclusion assertion

**Files:**
- Modify: `apps/desktop/test/security.test.mjs` (or bridge) — assert `createBar` calls `setContentProtection(true)`

**Interfaces:** None new; uses existing `security.ts`/`createBar`.

- [ ] Step 1: Write failing test: bar window created with `setContentProtection(true)`.
- [ ] Step 2: Run → FAIL (main not yet imported in test).
- [ ] Step 3: Add test; commit. (Implementation already exists; this pins it.)
- [ ] Step 4: Run → PASS; commit.

### Task 6: Docs and test-plan status

**Files:**
- Modify: `apps/desktop/README.md` — document renderer test command
- Modify: `docs/m1/test-plan.md` — tick "Double Esc … renderer control tests #14" row; add transcript row

**Interfaces:** None.

- [ ] Step 1: Update README test table and test-plan rows.
- [ ] Step 2: Run `npm run typecheck -w @bitbot/desktop` and `npm run test:renderer -w @bitbot/desktop`; commit.

---

Plan complete and saved to `docs/superpowers/plans/2026-12-16-bar-transcript.md`. Please review the plan. Does it capture what you want?

Which execution approach should we use?

- **Native** (recommended) — I implement every task myself in this session, then one fresh reviewer checks the whole branch at the end. Cheapest and fastest; the six tasks share the same mock `window.bitbot` and `Bar.tsx`, so a subagent-per-task split adds context-switch cost with little benefit.
- **Subagent-driven** — fresh subagent per task with a fresh reviewer between each; most thorough but slower here.

I recommend **Native** for this plan because all six tasks touch the same `Bar.tsx`/mock surface and each is small and independently testable.

<response>
<header>Decision needed</header>
Should I proceed with Native execution (me, in this session)?
</response>