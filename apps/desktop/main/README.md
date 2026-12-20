# apps/desktop/main

Own the Electron lifecycle, Python worker transport and task cancellation. Validate every action against the current task, permission and target before dispatch. Keep the Stop control independent of model inference.

Rules and the IPC how-to: [docs/m1/architecture.md](../../../docs/m1/architecture.md).

| Path | Responsibility |
| --- | --- |
| [main.ts](main.ts) | Electron lifecycle, IPC registration and service wiring |
| [actions/](actions/) | Desktop action consent and dispatch, UI Automation, the Stop keys and their bundled PowerShell scripts |
| [capture/](capture/) | Desktop frames and microphone input |
| [memory/](memory/) | Memory settings, SQLite storage and embeddings |
| [overlay/](overlay/) | Drawing, pointer geometry and overlay windows |
| [session/](session/) | Worker lifecycle, task cancellation, media transport, provider keys and cost accounting |

Shared main-process helpers for consent dialogs, window security and timing live next to the entry point. The overlay renderer assets live in [../overlay](../overlay/README.md).

## Windows UI Automation foundation (#31)

`ui-automation.ts` exposes a read-only `UiaReader` for Electron main. It runs the fixed bundled `uia-snapshot.ps1` using Windows PowerShell and the built-in .NET UI Automation assemblies, without shell interpolation, credentials, elevation or additional packages. The host is bounded (400 visited controls, 80 returned, 12 levels, 5 s timeout); it skips edit/password/document subtrees and never reads control values. A control name is still potentially private screen content; never log the result or pass it to the renderer.

`capture()` returns snapshot-local references (`e1`, …), DPI and physical-pixel geometry. `resolve(snapshot.id, ref)` obtains a fresh foreground snapshot and checks window/process identity, element identity, type and label before returning updated bounds. It returns `null` for stale references, timeouts, inaccessible windows or unsupported platforms.

Reading the window in front, pointing at its controls and clicking them go through `screen-actions.ts` (#78), which owns the `UiaReader`. Clicking requires an explicit session grant. Native UIA focus/structure event subscription is tracked by #31.

## Bounded write actions (#31)

`screen-tools.ts` answers the worker's `open_app` and `edit_file` proposals. `worker-bridge.ts` passes them to the injected `screenTools` handler under the task's screen signal, which Stop, a new task, completion and shutdown abort, and writes nothing back if the task is no longer active. With no handler both are refused.

Both need the separate actions consent (`actions-consent.ts`), asked after the screen and mic consent when a Gemini session starts or `BITBOT_DESKTOP_ACTIONS=1` is set. "Allow open apps only" grants apps; "Allow actions and choose a folder" also lets BitBot edit files in that folder. Cancelling the folder picker grants nothing. The grant ends with the session and is never saved.

`app-launcher.ts` builds the allowlist from Start Menu shortcuts (user and all-users) plus a small built-in table. Only plain `.exe` targets with empty arguments are eligible. Shells, terminals, script hosts, `regedit`, WSL and similar tools, uninstallers, and anything in the Administrative Tools, Windows Tools or System Tools folders are left out. Launch is a fixed detached spawn of the resolved target (working folder = the target's folder) with only standard Windows variables in its environment, never provider keys, tokens or proxy settings. `open_app` re-checks the grant, the task and Stop right before launching. Main polls the foreground process image and reports `opened and verified` or `opened but could not verify`. Ten launches per session, and a launch that did not start is reported as not opened.

`file-editor.ts` applies the validation chain in main: actions consent on and a workspace folder chosen, the task still active, a relative path with no drive/UNC root, `realpath` of the parent inside the workspace folder, target an existing regular file that is not itself a symlink and has no other hard links, strict UTF-8 on both sides with the file's BOM preserved, and both the existing file and the new content at most 64 KiB (the existing file is read with a bound, never whole). A native confirmation names the file and reports approximate lines changed. It closes as Discard on Stop, a new task, session end or after 120 s (the worker waits 150 s for an edit); the model's turn ending does not close it, and the result still reaches the model. After Apply, the folder must still resolve to the same place and the file is checked again without following links (same device, inode, single link, size, time and bytes), then written atomically through the checked folder (temp file carrying the target's mode bits, then rename). Result detail carries counts only.

`app-shortcuts.ps1` and `foreground-process.ps1` are fixed PowerShell hosts returning shortcut name/target/arguments/folder and the foreground process image name. They start through `runPowerShellScript` in `powershell-host.ts`, with the same executable, arguments and environment as the screen reader.

### Verification

Run `npm run build -w @bitbot/desktop` and `node --test apps/desktop/test/ui-automation.test.mjs` for synthetic observations. On Windows 11, focus Notepad, Explorer and VS Code with synthetic content; invoke the compiled reader from a trusted main-process test harness and inspect locally. Move a window (including mixed-DPI monitors), resolve the same ref, and check that bounds update; switch foreground app, close a target, or press Stop and verify the result is unavailable. Test inaccessible/elevated windows, empty trees and password fields. If local PowerShell execution is blocked by policy, report unavailable rather than bypassing it. No raw trees, recordings or private screenshots should be attached to PRs.

## Guide pointer foundation

The Windows preview uses `mapTarget` and `PointerOverlay` when screen sharing and `BITBOT_DESKTOP_ACTIONS=1` are on. A fresh UI Automation read resolves the control before paint. While visible, the pointer rechecks the target and clears on a change, display changes, Stop, a new request or after 10 seconds. It stays up when the turn ends, so it is still visible while BitBot speaks. Frame provenance and native acceptance remain pending. See the [overlay README](../overlay/README.md).

## Semantic Windows controls

With the existing Windows click/input session grant, `read_screen` can identify enabled checkboxes, selectable items and expandable controls by state. `desktop_input` accepts `{ "kind": "control", "ref": "e1", "state": "checked" }` (also `unchecked`, `selected`, `expanded`, `collapsed`). Main consumes the task snapshot, verifies the same window, identity and old state, and invokes the corresponding native UIA pattern with no raw click fallback. A new read of the same control must confirm the requested state. A checkbox receives a single Toggle request: a three-state provider may reach an intermediate state, so it is not confirmed unless the observed state matches. Multi-select controls add the item without intentionally replacing other selections; unknown selection modes are refused. Never retry uncertain outcomes automatically. Real Windows app coverage is pending. The model receives no editable values.

## Bounded native input (#37 pilot)

With the Windows desktop-actions preview, screen sharing and the explicit **Allow clicks and input** session grant, read_screen can indicate an eligible focused Notepad editor without exposing its identity or value. Each desktop_input proposal consumes a fresh task-bound snapshot. The trusted main gate serializes it with clicks; the fixed UIA host checks supported Notepad installation, foreground window/process, focus identity and writable, non-password control before dispatch. The tool accepts one short printable text insertion (up to 256 code points), one navigation key or up to three pages of scroll. No clipboard, Enter, arbitrary shortcut or shell. Other apps are refused. Stop cancels queued work but cannot roll back input already accepted by Windows. Results report uncertainty rather than claiming the goal was verified. Real Windows checks remain pending.

For a manual native acceptance check on a disposable Windows desktop (no real documents open), build the desktop workspace, then use PowerShell from the repository root:

```powershell
$env:BITBOT_NATIVE_INPUT_SMOKE = '1'
node apps/desktop/test/fixtures/input-smoke/run.mjs
Remove-Item Env:BITBOT_NATIVE_INPUT_SMOKE
```

This opt-in harness opens a unique blank synthetic Notepad file, checks typing independently, proves Home moved the caret with a marker insertion and verifies stale scroll is blocked after Stop. Close/discard that test document and remove its temporary folder manually. Do not use the fixture on a working desktop or include private screenshots or documents in evidence.

Manually verify that Find/Replace and file dialogs are ineligible and no input is sent. For successful page scrolling use a disposable multi-page fixture and observe the view moving without modifying its content. Unknown Notepad editor identities are deliberately refused.

## Direct browser SDK (#40 preview)

Set `BITBOT_BROWSER_TOOLS=1` and install Chromium using `npx playwright-core install chromium` from the repo root. Start Gemini Live with screen-sharing and actions consent, then explicitly allow the separate browser. Main uses Playwright Core directly in a headed, temporary Chromium context; Gemini proposes browser_navigate, browser_read_page and browser_action. Browser actions include click/fill, page scroll, new tab, switching and closing tabs; a fresh same-task page read and an individual native approval are required. Read page results are untrusted text, not instructions. No personal profile, passwords, raw script tool or downloads. Stop cancels pending work; pause/session end closes the owned browser. Brave support, overlay element ring, broader control and native Windows/provider acceptance remain pending. The browser does not open or load anything from this computer or the local network: `localhost`, `.local` and single-word host names, and private, loopback or link-local IP addresses are refused, including on redirects and for page resources. This checks the host name only, so a public name that resolves to a private address is not caught. A page that fails to load is refused without closing the browser.


## General-purpose visual desktop control (preview)

Enable `BITBOT_DESKTOP_ACTIONS=1` and `BITBOT_GENERAL_DESKTOP=1` on Windows with screen-sharing and actions/click consent. Gemini calls `desktop_action` with `kind: observe` and an empty snapshot ID, then uses the returned snapshot ID and exact frame ID for one action. RobotJS 0.9.1 positions the pointer. A fixed native Windows host validates targets and dispatches coordinate clicks (left/right/double), pointer move, drag, page scroll, short printable text in an eligible non-password focused UIA editor, and an allowlist of navigation/edit keys. Fixed Windows APIs provide foreground window resize/minimize/maximize/restore, relative Alt+Tab switching and numeric UIA RangeValue at a point. No MCP, clipboard, Enter, unrestricted shortcuts, shell arguments or credential entry. Each operation requires a native confirmation; stale frames, changed target/monitor layout or lost consent refuse. Cursor positions are checked before clicks; dispatch is NOT independent verification. A custom canvas can expose only coarse UIA identity. Foreground identity is read at observation, not at capture, and native focus can change between the final check and dispatch; this is not a security sandbox. Windows UIA and RobotJS hardware/DPI behavior still requires acceptance testing; not all apps support the required guards or patterns.
