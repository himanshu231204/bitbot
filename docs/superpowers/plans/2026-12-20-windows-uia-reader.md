# Windows UI Automation Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a bounded, read-only foreground UIA adapter for #31, independently of PR #93.

**Architecture:** Main-owned TypeScript observation service calls a fixed Windows PowerShell script. The script returns a compact local-only tree; main validates it, issues snapshot-local references and re-reads the foreground window before resolving a referenced control.

**Tech Stack:** Electron/TypeScript, Node child_process, Windows PowerShell/.NET UIAutomationClient.

**Spec:** `docs/superpowers/specs/2026-12-20-windows-uia-reader-design.md`

## Global Constraints
Read-only; no untrusted commands, UI writes, worker integration, raw data logs or new dependencies. Native acceptance remains open. Max 80 controls, 400 visited nodes, 120 characters per label; timeout 5 s; max output 256 KiB.

## Review Focus
- Password/edit fields and malformed host output must never become observations.
- Window/focus changes or disappeared/reused references must fail closed.
- Fresh bounds must resolve after a window move; previous snapshots must not resolve after invalidation.
- Aborted or overlapping captures and resolutions must never publish stale data.
- Unsupported OS or host failures must not crash main or leak process output.

## Task 1: Read-only main-side adapter and Windows host

**Files:** `apps/desktop/main/ui-automation.ts`, `apps/desktop/main/uia-snapshot.ps1`, `apps/desktop/test/ui-automation.test.mjs`, `apps/desktop/scripts/copy-static.mjs`, main README, CHANGELOG.

**Interfaces:** `new UiaReader(source?: (signal?: AbortSignal) => Promise<unknown>)`; `capture(signal?) => Promise<UiaSnapshot | null>`; `resolve(snapshotId, ref, signal?) => Promise<UiaElement | null>`; `invalidate(): void`; `readWindowsUia(signal?) => Promise<unknown>`.

- [x] Write Node tests for valid snapshot, redacted controls, caps, invalid response, window move, focus changes, stale refs, cancellation, concurrent reads, unsupported platform.
- [x] Run `npm run build -w @bitbot/desktop && node --test apps/desktop/test/ui-automation.test.mjs`; expect missing module / red.
- [x] Implement adapter, static script, copy-static entry and Forge unpack rule; document physical pixel geometry and limitations.
- [x] Repeat test command; expect all focused tests pass.
- [x] Run main test suite, desktop typecheck and desktop tests. Record exact results and review diff.
- [ ] Commit on feature branch; Open Code Review delegation, then draft PR without closing #31.
