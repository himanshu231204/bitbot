# apps/desktop/main

Own the Electron lifecycle, Python worker transport and task cancellation. Validate every action against the current task, permission and target before dispatch. Keep the Stop control independent of model inference.

Rules and the IPC how-to: [docs/m1/architecture.md](../../../docs/m1/architecture.md).

## Windows UI Automation foundation (#31)

`ui-automation.ts` exposes a read-only `UiaReader` for Electron main. It runs the fixed bundled `uia-snapshot.ps1` using Windows PowerShell and the built-in .NET UI Automation assemblies, without shell interpolation, credentials, elevation or additional packages. The host is bounded (400 visited controls, 80 returned, 12 levels, 5 s timeout); it skips edit/password/document subtrees and never reads control values. A control name is still potentially private screen content; never log the result or pass it to the renderer.

`capture()` returns snapshot-local references (`e1`, …), DPI and physical-pixel geometry. `resolve(snapshot.id, ref)` obtains a fresh foreground snapshot and checks window/process identity, element identity, type and label before returning updated bounds. It returns `null` for stale references, timeouts, inaccessible windows or unsupported platforms.

This is a standalone foundation, not yet connected to the worker or renderer. After #93 and #29, wire it into main's active-task and screen-sharing consent gate, exclude BitBot's own windows, and call `invalidate()` plus abort outstanding reads on Stop, new task, focus/structure changes, or consent revocation. Do not use the bounds to authorize a click: #33/#36/#37 must revalidate task and target immediately before input. Native UIA focus/structure event subscription is tracked by #31.

### Verification

Run `npm run build -w @bitbot/desktop` and `node --test apps/desktop/test/ui-automation.test.mjs` for synthetic observations. On Windows 11, focus Notepad, Explorer and VS Code with synthetic content; invoke the compiled reader from a trusted main-process test harness and inspect locally. Move a window (including mixed-DPI monitors), resolve the same ref, and check that bounds update; switch foreground app, close a target, or press Stop and verify the result is unavailable. Test inaccessible/elevated windows, empty trees and password fields. If local PowerShell execution is blocked by policy, report unavailable rather than bypassing it. No raw trees, recordings or private screenshots should be attached to PRs.

## Guide pointer foundation

The pure `mapTarget` mapper and render-only `PointerOverlay` manager follow PR #104 Slice A. They are intentionally unwired from the production main process until trusted frame provenance, UIA consent/lifecycle and native acceptance are available. See [overlay README](../overlay/README.md).
