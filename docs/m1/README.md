# M1: Voice and canvas — contributor docs

M1 is the first milestone that runs on a user's Windows machine. The user says "Mic se model tak ka flow draw karo". BitBot draws an editable diagram and explains it aloud. The user can interrupt the explanation, correct the diagram, or press Stop. See the [M1 issues](https://github.com/himanshu231204/bitbot/milestone/1) and [ROADMAP.md](../../ROADMAP.md#m1-voice-and-canvas).

Read these before you pick an M1 issue:

| Document | Read it when you work on |
| --- | --- |
| [Desktop architecture](architecture.md) | Anything in `apps/desktop`: process model, security rules, IPC, task state, worker lifecycle |
| [Bar and canvas UI spec](ui-spec.md) | The bar (#14), the canvas (#15), keyboard and accessibility |
| [UI stack](ui-stack.md) | Which open-source React tools we use, their licenses, and how to add a component |
| [Media channel guide](media-channel.md) | The media client (#10), screen capture (#11), mic (#12), playback (#13) |
| [M1 test plan](test-plan.md) | Any PR: which automated tests to add, and the Windows manual checklist |

What exists today:

- `workers/agent`: the Python worker with `FakeLiveSession`, `GeminiLiveSession` (`providers/gemini/`), and `OllamaLiveSession`.
- `packages/contracts`: the v0 message (39 control message types), diagram and connector manifest schemas, with Ajv and Python validation.
- `apps/desktop`: the Electron + TypeScript app with worker bridge, media client, desktop/mic capture, speech playback, compact/expanded bar (`renderer/src/bar/`), editable React Flow canvas, Windows desktop drawing, opt-in SQLite memory, DPAPI key storage, cost estimate, global Stop keys, and opt-in Windows/browser action previews.
- `apps/desktop/overlay`: click-through desktop drawing overlays and the tag-free dark classic agent cursor for `show_annotation`.
- `packages/integrations`: MCP plugin host with manifest checks, per-tool permissions and retries; Gmail, Buffer and Git status use it from `apps/desktop/main/connectors`.
- `assets/icons`: the BitBot icon set (#28).

The rule that every M1 change keeps: **the worker proposes, Electron main decides.** Nothing a model says is applied without a check against the current task in Electron main.
