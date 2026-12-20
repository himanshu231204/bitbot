# Direct browser SDK pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Gemini can navigate, read and operate a BitBot-owned browser via direct SDK tools.

**Architecture:** Main mediates typed worker proposals and runs Playwright Core in a dedicated headed Chromium context. No MCP, no second model, and no personal profile.

**Tech Stack:** TypeScript, Playwright Core, Python/ADK, JSON Schema.

- [ ] Add contract, worker argument validators, synthetic fixtures and Gemini tool tests; run RED then GREEN.
- [ ] Add main browser service and cancellation tests; run RED then GREEN. Promote existing Playwright Core dev dependency to runtime.
- [ ] Wire bridge dispatch under active task screen signal, consent and session teardown; test no late return. Update README and changelog.
- [ ] Run full suites, typecheck, formatting and OCR review. Open one PR with remaining real Windows/provider checks.
