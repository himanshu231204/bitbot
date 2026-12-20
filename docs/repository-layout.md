# Proposed BitBot repository layout

BitBot already has separate homes for the Electron app, Python worker, and shared packages. This proposal groups related code within each of those boundaries and gives contributors one place to look for architecture notes and implementation plans. The five Electron main folders are already in place.

```text
bitbot/
├── apps/
│   └── desktop/
│       ├── main/                       # Electron entry point and service wiring
│       │   ├── actions/               # Windows UI Automation, dispatch, PowerShell hosts
│       │   ├── capture/               # Screen and microphone capture
│       │   ├── memory/                # Local storage and embeddings
│       │   ├── overlay/               # Desktop drawings and pointer windows
│       │   └── session/               # Worker lifecycle, media, keys, and usage
│       ├── preload/                   # Typed bridge into the renderer
│       ├── renderer/
│       │   └── src/
│       │       ├── features/
│       │       │   ├── bar/            # Voice bar and session controls
│       │       │   ├── canvas/         # Editable diagrams
│       │       │   ├── transcript/     # Conversation display
│       │       │   └── audio/          # Mic and speech playback worklets
│       │       ├── components/ui/      # Reusable UI components
│       │       └── lib/
│       ├── overlay/                   # Overlay HTML, CSS, and JavaScript
│       ├── shared/                    # Desktop IPC types, audio constants, pricing
│       ├── scripts/                   # Desktop build and packaging helpers
│       └── test/
│           ├── main/
│           ├── renderer/
│           ├── e2e/
│           ├── fixtures/
│           └── helpers/
├── workers/
│   └── agent/
│       ├── bitbot_worker/
│       │   ├── session/               # Task lifecycle and cancellation
│       │   ├── providers/             # Fake, Gemini Live, and Ollama adapters
│       │   ├── transport/             # Control messages and binary media
│       │   └── tools/                 # Diagram and other tool proposals
│       ├── tests/                     # Python worker tests
│       └── voice/                     # Voice pipeline documentation
├── packages/
│   ├── contracts/
│   │   ├── schema/                    # Message, diagram, and connector schemas
│   │   └── src/                       # Shared validators
│   └── integrations/
│       └── src/
│           ├── host/                  # Connector discovery, permissions, execution
│           └── transports/            # MCP over HTTP and stdio
├── tests/
│   ├── contracts/                     # Cross-language protocol tests
│   ├── integrations/                  # Connector host tests
│   ├── repo/                          # Repository and tooling checks
│   └── fixtures/                      # Shared synthetic messages and mock servers
├── docs/
│   ├── architecture/                  # Process boundaries, IPC, media, and memory
│   ├── design/                        # Product decisions and milestone handoffs
│   └── superpowers/                   # Specs and implementation plans
├── assets/
│   └── icons/                         # App icons, with branding assets at assets/
├── scripts/                           # Repository-wide review and diagnostics
├── .github/                           # CI, releases, and contribution templates
├── .agents/                           # Shared repository skills
└── .claude/                           # Claude configuration
```

Electron main owns authorization, cancellation, and desktop dispatch. The worker proposes actions through the shared contract. Desktop and worker tests live beside the code they exercise, while the root test suite covers shared contracts, integrations, and repository tooling. See the [design notes](design.md#implementation-handoff) and [current Electron main layout](../apps/desktop/main/README.md).
