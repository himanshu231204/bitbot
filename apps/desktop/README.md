# apps/desktop

The BitBot Electron app, in TypeScript. Today the bar runs the worker, takes typed requests, shares the screen, captures the microphone and plays streamed speech, silencing it on Stop, double Escape, a worker interruption or a new request. A diagram from the model opens an editable canvas under the bar (#15). Read [docs/m1](../../docs/m1/README.md) first.

The floating bar starts compact using the bundled BitBot logo; expand to type, review the transcript, open settings or edit a diagram. Ctrl+Shift+Space (macOS Control+Space) reveals/focuses BitBot and hides it only when focused and idle. A shortcut conflict leaves normal window controls available. Physical Windows/DPI and live-provider checks are still pending.

## Setup

From the repository root, with Node 22.16 or newer (Electron Forge needs it):

```bash
npm ci
```

## Scripts

Run from the repository root with `-w @bitbot/desktop`, or from this folder without it.

| Command                                    | What it does                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run build -w @bitbot/desktop`         | Compiles main, preload and renderer into `dist/` and copies the HTML, CSS and icons                                                                                                                                                                                                                                      |
| `npm run typecheck -w @bitbot/desktop`     | Type-checks without writing files                                                                                                                                                                                                                                                                                        |
| `npm test -w @bitbot/desktop`              | Builds, then runs the security, preload, speech playback and worker bridge tests. One bridge test runs the Python worker and is skipped if Python can't import it. Then runs the renderer tests (`test:renderer`)                                                                                             |
| `npm run test:renderer -w @bitbot/desktop` | Runs the React renderer tests for the bar controls and transcript (Vitest + Testing Library + jsdom) on their own, without a build                                                                                                                                                                       |
| `npm run smoke -w @bitbot/desktop`         | Builds, launches Electron, checks the bar loaded, runs one task through the Python worker's fake session, exits. On Linux without a display: `xvfb-run -a npm run smoke -w @bitbot/desktop`. Set `BITBOT_SMOKE_WORKER=0` to skip the worker, or `BITBOT_SMOKE_TIMEOUT_MS` to give the worker round trip longer than 20 s |
| `npm run e2e -w @bitbot/desktop`            | Builds, then runs the milestone end-to-end cases in `test/e2e` with Playwright: valid diagram and node move, invalid edge, Stop with a late old result, worker that cannot start. Fake session, no credentials. On Linux without a display: `xvfb-run -a npm run e2e -w @bitbot/desktop` |
| `npm start -w @bitbot/desktop`             | Builds and opens the app                                                                                                                                                                                                                                                                                                 |
| `npm run make -w @bitbot/desktop`          | Builds the Windows Squirrel installer and a zip in `out/make`                                                                                                                                                                                                                                                            |

Set `BITBOT_SMOKE_SCREENSHOT=<path.png>` with `npm run smoke` to save a picture of the bar.

The app starts the worker from `workers/agent` in this checkout, so install its test requirements first (`python -m pip install -r workers/agent/requirements-dev.txt`). **Start session** uses the fake session and the M1 script by default; [docs/m1/architecture.md](../../docs/m1/architecture.md#worker-lifecycle) lists the settings.

## Layout

| Folder      | Holds                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `main/`     | Main process: windows, security, IPC handlers, worker bridge, task state, capture, memory and desktop actions                      |
| `preload/`  | The `window.bitbot` API. CommonJS, may only require `electron`                                                                    |
| `renderer/` | Bar UI in React, built by Vite with Tailwind and shadcn/ui components ([UI stack](../../docs/m1/ui-stack.md))                     |
| `overlay/`  | Desktop drawing, guide pointer and agent cursor                                                                                   |
| `shared/`   | Channel names and types used by all three                                                                                         |
| `scripts/`  | Build helpers                                                                                                                     |
| `test/`     | `node:test` tests and the Electron smoke test (`test/`), plus Vitest renderer tests for the bar and transcript (`test/renderer/`) |

See [docs/m1/architecture.md](../../docs/m1/architecture.md) for the rules each folder follows.

## Clicking for you (off by default)

On Windows, `BITBOT_DESKTOP_ACTIONS=1` lets the worker read the controls of the window in front (`read_screen`) and propose a click on one of them (`click_element`, #78). It still needs screen-sharing consent for the session. The flag turns on the click path in Electron main only: no worker the app starts can propose a click yet (the Python worker does not offer `click_element`, live or fake). Today it is exercised by the bridge tests' scripted worker and, on Windows, by `npm run smoke -w @bitbot/desktop`, which clicks a native test window. Pausing screen sharing stops any read or click already under way. Electron main decides every click in `main/actions/screen-actions.ts`:

- The proposal must name the latest read, made for the same task, at most 10 seconds ago. One read allows one click.
- A fresh read must find the same window in front, the same process and the same control. Otherwise nothing moves and the answer is `blocked`.
- The expected result (`expect.name`) must not already be showing, so a click can always be checked.
- Stop, a new request or the end of the session cancels a queued or running click, and a late proposal from a stopped task is dropped.

Then the fixed PowerShell host `main/actions/uia-click.ps1` moves your real mouse along a gentle curve at the cursor's Balanced speed, and presses the control with UI Automation Invoke, or with a left click at its centre if Invoke is not offered. The request travels on its stdin; nothing from the model reaches its command line. Both PowerShell helpers (this one and the screen reader) start with a fixed command line that bypasses script policy for that one process, and with only standard, non-secret Windows variables in their environment: no provider keys or proxy settings, a fixed system `Path` in place of the inherited one, and `PSModulePath` set to the inbox Windows PowerShell modules. They load UI Automation's client-side providers, without which Win32 and Windows Forms buttons read as plain panes. BitBot re-reads the window every 150 ms for up to 2 seconds and answers `verified` only when a control named `expect.name` has appeared, `not_verified` otherwise. The timing log (`BITBOT_TIMING_LOG`) records `screen_observed`, `action_proposed`, `input_dispatched` and `verified_action`.

Not yet: the Gemini tool for clicking (the fake worker drives it today), yielding when you move the mouse (#38), the extra checks for send, delete and purchase (#36), typing and scrolling (#37). On Windows, `npm run smoke` also runs `test/fixtures/click-smoke`, which clicks a synthetic button through the real reader, gate and driver in four cases: valid, stale, focus changed and Stop.
