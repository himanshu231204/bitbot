# Repository layout

This page shows where code lives today and where new code should go. The tree below matches `main`. Folders that don't exist yet appear only under [When an area grows](#when-an-area-grows), and none of them should be created until that area needs them.

## Current layout

```text
bitbot/
├── apps/
│   └── desktop/                       # Electron app (npm workspace @bitbot/desktop)
│       ├── main/                      # Electron main: main.ts wires the services together
│       │   ├── actions/               # UIA, clicks, input, desktop-control, browser-tools, apps, files, Stop keys, *.ps1
│       │   ├── capture/               # Screen and microphone capture
│       │   ├── connectors/            # Gmail, Buffer and Git status, sign-in and review
│       │   ├── memory/                # Local SQLite store and embeddings
│       │   ├── overlay/               # Desktop drawing and pointer windows
│       │   └── session/               # Worker bridge, media client, API key store, cost meter
│       │   ├── voice/                 # Barge-in, stop words and the app-opening fast path
│       ├── preload/                   # contextBridge APIs for the bar and overlay windows
│       ├── renderer/src/              # Bar UI (React, Vite, Tailwind)
│       │   ├── bar/                   # Compact/expanded bar UI, transcript, key & memory controls, shortcuts
│       │   ├── canvas/                # Editable diagrams
│       │   ├── mic/                   # Mic capture worklet
│       │   ├── speech/                # Speech playback worklet
│       │   ├── components/ui/         # Reusable UI components
│       │   └── lib/
│       ├── overlay/                   # Overlay HTML, CSS and JavaScript
│       ├── shared/                    # IPC channels, PCM and speech constants, pricing
│       ├── scripts/                   # Build helpers (copy-static.mjs)
│       └── test/                      # Main-process tests (*.test.mjs)
│           ├── renderer/              # Vitest renderer tests
│           ├── e2e/                   # Playwright end-to-end test
│           ├── fixtures/              # Fake worker and smoke fixtures
│           └── helpers/
├── workers/
│   └── agent/                         # Python worker
│       ├── bitbot_worker/             # worker.py, protocol.py, media.py, live.py and its adapters
│       │   └── providers/gemini/      # Gemini Live session, its tools, prompt, media input and events
│       ├── tests/                     # Worker unit tests
│       └── voice/                     # Voice pipeline notes
├── packages/
│   ├── contracts/                     # Message, diagram and plugin manifest schemas, shared validators
│   └── integrations/                  # MCP connector host and its HTTP and stdio transports
├── tests/                             # Root test suite (npm test)
│   ├── contracts/                     # Cross-language protocol tests
│   ├── integrations/                  # Connector host tests
│   ├── repo/                          # Repository and tooling checks
│   ├── e2e/                           # Notes on the end-to-end tests
│   └── fixtures/                      # Synthetic messages, live scripts, mock MCP servers
├── docs/
│   ├── design.md                      # Product decisions and the implementation handoff
│   ├── m1/                            # Milestone 1 architecture, media channel, UI spec, test plan
│   ├── memory.md
│   ├── windows-setup.md
│   └── superpowers/                   # Specs and plans written with the Superpowers skills
├── superpowers/                       # Earlier specs and plans (mic capture, speech playback)
├── site/                              # Static site page
├── assets/                            # Branding, icons and the scripts that generate them
├── scripts/                           # Open Code Review and timing helpers
├── .github/                           # CI workflows, templates, labels
├── .agents/skills/                    # Shared agent skills
└── .claude/                           # Claude Code links to the shared skills
```

Each workspace has a README that goes into more detail. [Electron main](../apps/desktop/main/README.md) lists the files in its folders.

## Where new code goes

- **Electron main:** put new code in the folder that matches its job: `actions/`, `capture/`, `connectors/`, `memory/`, `overlay/`, `session/` or `voice/`. Keep `main.ts` for wiring, and add a folder only for a new kind of job. `session/worker-bridge.ts` has no Electron import, so its tests can drive it with the fake worker. Keep it that way.
- **PowerShell scripts:** keep them in `main/actions/`. The build copies `main/actions/*.ps1` and the packaged app unpacks only that path, so a script anywhere else is missing from the installer.
- **IPC:** a new call goes in `shared/ipc.ts`, `preload/preload.ts` and an `ipcMain.handle` in main that checks every argument.
- **Renderer:** put a new bar control or form in `renderer/src/bar/`, and a new feature in its own folder under `renderer/src/`, as `canvas/`, `mic/` and `speech/` are.
- **Worker:** put a new model adapter behind the `LiveSession` interface in `live.py`. An adapter that needs several modules gets its own folder under `bitbot_worker/providers/`, as Gemini Live has in `providers/gemini/`; a one-file adapter can stay next to `fake_live.py` and `ollama_live.py`.
- **Messages:** change the schema in `packages/contracts/schema` and the fixtures in `tests/fixtures/messages` in the same PR as the code that sends a new message.
- **Tests:** desktop tests go in `apps/desktop/test`, renderer tests in `apps/desktop/test/renderer`, worker tests in `workers/agent/tests`, and anything that spans packages in the root `tests/`. Use synthetic inputs only.
- **Docs:** add new pages under `docs/`. Don't move or rename an existing page in a layout change: many READMEs, `AGENTS.md` and `CLAUDE.md` link to `docs/design.md` and `docs/m1/`.

## When an area grows

These folders are not on `main`. Create one in the PR that needs it, and move only the files that belong in it.

| Area | Add when | Folder |
| --- | --- | --- |
| Renderer | A feature needs more than one or two files | `renderer/src/<feature>/`, for example `transcript/` |
| Desktop tests | The test folder gets hard to scan | `test/<folder>/`, matching the `main/` folders |
| Worker | Splitting `worker.py` leaves several modules for one job | `bitbot_worker/<job>/`, as `providers/` is for model adapters |
| Integrations | `host.mjs` is split | `src/host/` |

Moving files changes import paths and can change what a build copies or packages. A move goes in its own PR, with no behaviour change, and the full test suites must pass on Ubuntu and Windows.

See the [design notes](design.md#implementation-handoff) for the product decisions behind these boundaries.
