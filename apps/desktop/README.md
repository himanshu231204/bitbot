# apps/desktop

The BitBot Electron app, in TypeScript. Today the bar runs the worker, takes typed requests, shares the screen, captures the microphone and plays streamed speech, silencing it on Stop, double Escape, a worker interruption or a new request. A diagram from the model opens an editable canvas under the bar (#15). Read [docs/m1](../../docs/m1/README.md) first.

## Setup

From the repository root, with Node 22.13 or newer (Electron Forge needs it):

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
| `main/`     | Main process: windows, security, IPC handlers. Later: worker bridge, task state, capture                                          |
| `preload/`  | The `window.bitbot` API. CommonJS, may only require `electron`                                                                    |
| `renderer/` | Bar UI in React, built by Vite with Tailwind and shadcn/ui components ([UI stack](../../docs/m1/ui-stack.md))                     |
| `overlay/`  | M2 pointer and drawing overlay                                                                                                    |
| `shared/`   | Channel names and types used by all three                                                                                         |
| `scripts/`  | Build helpers                                                                                                                     |
| `test/`     | `node:test` tests and the Electron smoke test (`test/`), plus Vitest renderer tests for the bar and transcript (`test/renderer/`) |

See [docs/m1/architecture.md](../../docs/m1/architecture.md) for the rules each folder follows.
