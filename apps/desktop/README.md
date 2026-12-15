# apps/desktop

The BitBot Electron app, in TypeScript. Today it is a scaffold (#8): it opens the bar window with the security settings BitBot needs and shows the app version. The worker bridge, capture, audio and canvas come in the M1 issues. Read [docs/m1](../../docs/m1/README.md) first.

## Setup

From the repository root, with Node 22.13 or newer (Electron Forge needs it):

```bash
npm ci
```

## Scripts

Run from the repository root with `-w @bitbot/desktop`, or from this folder without it.

| Command | What it does |
| --- | --- |
| `npm run build -w @bitbot/desktop` | Compiles main, preload and renderer into `dist/` and copies the HTML, CSS and icons |
| `npm run typecheck -w @bitbot/desktop` | Type-checks without writing files |
| `npm test -w @bitbot/desktop` | Builds, then runs the security and bridge tests |
| `npm run smoke -w @bitbot/desktop` | Builds, launches Electron, checks the bar loaded, exits. On Linux without a display: `xvfb-run -a npm run smoke -w @bitbot/desktop` |
| `npm start -w @bitbot/desktop` | Builds and opens the app |
| `npm run make -w @bitbot/desktop` | Builds the Windows Squirrel installer and a zip in `out/make` |

Set `BITBOT_SMOKE_SCREENSHOT=<path.png>` with `npm run smoke` to save a picture of the bar.

## Layout

| Folder | Holds |
| --- | --- |
| `main/` | Main process: windows, security, IPC handlers. Later: worker bridge, task state, capture |
| `preload/` | The `window.bitbot` API. CommonJS, may only require `electron` |
| `renderer/` | Bar UI in React, built by Vite with Tailwind and shadcn/ui components ([UI stack](../../docs/m1/ui-stack.md)) |
| `overlay/` | M2 pointer and drawing overlay |
| `shared/` | Channel names and types used by all three |
| `scripts/` | Build helpers |
| `test/` | `node:test` tests and the Electron smoke test |

See [docs/m1/architecture.md](../../docs/m1/architecture.md) for the rules each folder follows.
