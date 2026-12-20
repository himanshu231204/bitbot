# apps/desktop/main

Own the Electron lifecycle, Python worker transport and task cancellation. Validate every action against the current task, permission and target before dispatch. Keep the Stop control independent of model inference.

Rules and the IPC how-to: [docs/m1/architecture.md](../../../docs/m1/architecture.md).

## Windows UI Automation foundation (#31)

`ui-automation.ts` exposes a read-only `UiaReader` for Electron main. It runs the fixed bundled `uia-snapshot.ps1` using Windows PowerShell and the built-in .NET UI Automation assemblies, without shell interpolation, credentials, elevation or additional packages. The host is bounded (400 visited controls, 80 returned, 12 levels, 5 s timeout); it skips edit/password/document subtrees and never reads control values. A control name is still potentially private screen content; never log the result or pass it to the renderer.

`capture()` returns snapshot-local references (`e1`, …), DPI and physical-pixel geometry. `resolve(snapshot.id, ref)` obtains a fresh foreground snapshot and checks window/process identity, element identity, type and label before returning updated bounds. It returns `null` for stale references, timeouts, inaccessible windows or unsupported platforms.

`screen-tools.ts` wires the reader to the worker's screen tools under main's authority. `worker-bridge.ts` takes an optional injected `screenTools` handler: with none injected it keeps the pre-existing fail-closed refusal for `read_screen`, `show_annotation` and `clear_annotations`, answered with a fixed spoken reason and no snapshot. Main injects the handler, which gates every request on this session's screen consent, sharing not being paused, and a live session (`listening`/`working`) — checked before the reader is touched and again after an in-flight capture or resolve returns, so a consent or pause flip mid-read discards the result. `read_screen` returns the captured elements and the `snapshotId` their refs belong to; `show_annotation` re-resolves the ref against a fresh foreground read first, so a stale snapshot, changed window or same-named replacement control shows nothing, drops the snapshot and refuses; `clear_annotations` always succeeds and hides any ring. The bridge dispatches under the active task's abort signal and writes nothing back if the task was stopped, superseded, completed or shut down while the handler ran.

Invalidation drops the live snapshot and clears the overlay (`ScreenTools.invalidate()`, plus `reader.invalidate()` alone on a mid-read consent flip or stale resolve). Main calls it on Stop, a new typed task, pause, task completion, session start and session end; the bridge also aborts outstanding screen work when a task is stopped, superseded, completed or the session shuts down. Do not use the bounds to authorize a click: #33/#36/#37 must revalidate task and target immediately before input. Native UIA focus/structure event subscription is tracked by #31.

`overlay.ts` (#30) shows the ring: a transparent, click-through, focus-free window, excluded from capture like the bar, sized to the union of all displays. The ring and its label are a static page placed at the resolved bounds — the ring does not follow the control if it moves afterwards. Multi-monitor and non-100% DPI placement is only covered by the pure virtual-screen geometry helper in automated tests; the live Windows check (read a window's controls, ring a real control, Stop clears it) has not been run yet.

## Bounded write actions (#31)

`app-launcher.ts` builds the allowlist from Start Menu shortcuts (user and all-users) plus a small built-in table of well-known apps. Only plain `.exe` targets with empty arguments are eligible; shortcuts carrying embedded arguments, working-directory needs, non-`.exe` targets, or packaged-app activation entries are refused, never launched with altered semantics. Launch is a fixed detached `execFile` of the resolved target (working directory = the target's folder, cleaned environment) with a per-session launch cap. Main polls for a foreground window owned by the launched process — an already-running singleton that focuses its existing window counts as verified — and reports `opened and verified` vs. `opened but could not verify`, both `ok: true`, so the model never retries into duplicates.

`file-editor.ts` applies the validation chain in main: actions consent on and a workspace folder chosen, the task still active, a relative path with no drive/UNC root, `realpath` of the parent inside the workspace folder, target an existing regular file that is not itself a symlink and has no other hard links, strict UTF-8 on both sides with the file's BOM preserved, and content at most 64 KiB. A native confirmation names the file and reports approximate lines changed; Apply writes atomically (temp file carrying the target's mode bits, then rename), while Discard, dialog dismissal, Stop, or a superseding task writes nothing. Result detail carries counts only.

`app-shortcuts.ps1` and `foreground-process.ps1` are bounded fixed PowerShell hosts returning shortcut name/target/arguments and the foreground process image name, run through the existing bounded `execFile` pattern.

### Verification

Run `npm run build -w @bitbot/desktop` and `node --test apps/desktop/test/ui-automation.test.mjs` for synthetic observations. On Windows 11, focus Notepad, Explorer and VS Code with synthetic content; invoke the compiled reader from a trusted main-process test harness and inspect locally. Move a window (including mixed-DPI monitors), resolve the same ref, and check that bounds update; switch foreground app, close a target, or press Stop and verify the result is unavailable. Test inaccessible/elevated windows, empty trees and password fields. If local PowerShell execution is blocked by policy, report unavailable rather than bypassing it. No raw trees, recordings or private screenshots should be attached to PRs.

## Guide pointer foundation

The pure `mapTarget` mapper and render-only `PointerOverlay` manager follow PR #104 Slice A. They are intentionally unwired from the production main process until trusted frame provenance, UIA consent/lifecycle and native acceptance are available. See [overlay README](../overlay/README.md).
