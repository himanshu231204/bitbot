# Windows Semantic Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax.

**Goal:** Enable state-aware native Windows controls using existing Gemini tools.

**Architecture:** Extend the desktop_input contract and main-side UiaReader/ScreenActions gate; the fixed PowerShell host dispatches UIA patterns, then main independently re-reads the target.

**Tech Stack:** Electron, TypeScript, Windows UI Automation, PowerShell, Gemini ADK, Python, JSON Schema.

**Spec:** docs/superpowers/specs/2026-12-21-windows-uia-controls-design.md

## Global constraints

Windows foreground only, task-bound consent, one fresh snapshot per attempt. No editable values, raw scripts, or generic fallback. Keep old input kinds unchanged.

## Review focus

- Unknown/incorrect state or unsupported pattern must not dispatch.
- Same identity with changed state is stale; recheck it immediately before dispatch.
- Expired, replaced or foreign snapshots cannot dispatch.
- Stop and loss of consent cancel verification and invalidate reads.
- Host reports dispatch only; return verified only after independent state read.

## Task 1: Contract and main gate

- [ ] Tests first: worker args, UIA state sanitization, one-shot dispatch and independent verification.
- [ ] Run red tests.
- [ ] Extend schema, Gemini DesktopInput, tool validation, UIA snapshot state, driver and ScreenActions.
- [ ] Run green tests and all suites.

## Task 2: Windows pattern host and documentation

- [ ] Pin host state checks and supported patterns in tests; observe failure.
- [ ] Implement fixed UIA pattern dispatch with no raw fallback for semantic requests; add state observation.
- [ ] Format, run tests and review committed diff; document manual Windows verification.
