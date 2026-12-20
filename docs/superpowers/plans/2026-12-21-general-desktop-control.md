# General-purpose Desktop Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** A direct, consent-gated visual desktop control foundation for Gemini.

**Architecture:** One typed desktop_action contract, frame/task/foreground gated main controller, RobotJS SDK and fixed Windows context host for identity and native window/range actions.

**Tech Stack:** Electron, RobotJS, Windows UI Automation, PowerShell, TypeScript, Gemini ADK.

**Spec:** docs/superpowers/specs/2026-12-21-general-desktop-control-design.md

## Global constraints

Windows only, default off, explicit session consent and action confirmation; no arbitrary scripts or credential entry. One operation per observation. Stop and pause invalidate pending work. Do not report dispatched actions as verified.

## Review focus

- Unknown or stale frames, task or window must refuse.
- Points outside foreground window or monitor must refuse.
- Malformed or extraneous arguments must refuse across contract, Python and main.
- Confirmation denial, Stop, or changed window must not dispatch.
- Drag releases mouse even on an exception.

## Task 1: Frame-bound adapter and native host

- [ ] Write tests for validation, frame mapping, approval, one-shot observations and SDK dispatch.
- [ ] Run red tests.
- [ ] Implement controller, RobotJS adapter, fixed native identity/range/window host.
- [ ] Run green tests.

## Task 2: Gemini integration

- [ ] Write contract/worker validation tests and run red.
- [ ] Add schema, worker tool and bridge/main wiring, docs and flag.
- [ ] Full tests, formatting, OCR delegate review, draft PR.
