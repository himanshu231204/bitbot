# BitBot Desktop

<img src="assets/bitbot-logo.png" alt="BitBot mascot logo" width="112" />

BitBot is a proposed open-source, voice-first Windows assistant. Speak a goal while working, hear a short reply, and watch BitBot point, draw, open apps, or carry out actions through the desktop and connected services. Voice is the primary interface. The desktop UI shows that the screen is being shared, the listening state, action status, and a Stop control.

**Status:** Architecture and first milestone. Features below are planned.

## Skydive baseline

Reviewed 15 December 2026. Skydive is the macOS interaction reference. The Windows behaviors below are BitBot requirements. OpenAI publishes the input streams, interaction model and safeguard architecture. Its desktop controller source, cursor implementation, inference scheduler and per-stage latency budget are undisclosed in the cited material.

| Area | Published Skydive behavior | BitBot implementation and acceptance check |
| --- | --- | --- |
| Session | A shortcut opens the controls. Screen access, app control and microphone access are granted separately. Users can mute the mic and type. | Show a screen-sharing indicator, listening state and Stop in the Electron bar. Test typed guidance with mic access denied, and pointing with control permission disabled. |
| Perception during actions | The model receives desktop video continuously and spoken input as streaming audio tokens. It can observe a change while an action is running. | BitBot works the same way from the first milestone. Whole-desktop video and microphone audio stream for the whole session, including while an action runs. Both streams share one timestamp clock, and superseded frames are dropped. See [Continuous loop](#continuous-loop). Move the target during a pending action and verify BitBot finds it again before clicking. |
| Early action and steering | Users can switch between speech and text. Skydive can start the first step while the rest of a request is still being spoken. | Keep the local listener active during work. A complete “open Brave” clause can launch Brave while the user describes the destination. An incomplete phrase can prepare a tool. Test a spoken correction during launch and a typed correction during playback. |
| Guidance and editing | Skydive can point, draw and display text over apps, clear annotations, or operate controls when asked. | “Show me Play” highlights the control without activating it. “Play it” clicks and verifies playback. “Clear that” removes the overlay. For editable drawings, write the shapes into the document and speak the explanation. |
| Visible actions and takeover | Action speed is adjustable independently of model speed. Physical input can pause work and control can resume afterward. Stop ends the current task. | Offer a followable cursor speed and a fast setting. Yield on physical input. A local Stop button or double Escape within one second cancels the task. Reject its pending clicks, speech and retries even after the user stops moving. See the YouTube-to-X test below. |
| Pre-action review | The system card describes fast synchronous checks with flagged cases escalated to a reasoning stage. Review can intervene before an action or response. | At dispatch, check the current task, target and permission. Route consequential actions to review. Test that canceling a tweet preview sends nothing and that an instruction displayed on a webpage cannot authorize publishing. |
| Privacy | OpenAI describes zero retention of raw session media and possible retention of text or action records for flagged events. | Keep capture in memory by default. Expose the scope before any off-device transfer. Inspect normal logs and crash diagnostics after a test session for audio, screenshots and sensitive draft text. |
| Speed and success | OpenAI measures both response to a screen change and complete task time. App rendering and network waits still affect completion. | On the target Windows laptop, record screen-change-to-correct-action latency, full task time, task success and stale clicks. Report cold and warm results separately. |

**Integration sequence.** Build the whole-desktop controller on the continuous loop from the start, so screen and speech never pause while an action runs. Pass the interruption tests below. Verify that a mid-action screen change, a voice correction and physical takeover each affect the next dispatch before calling the experience real-time. The streaming implementation and performance on Windows require end-to-end validation.

- [OpenAI product and engineering announcement](https://openai.com/index/meet-skydive/)
- [GPT-6.1 Terra system card, Skydive appendix](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)
- [OpenAI Help Center, using Skydive on your Mac](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac)
- [ChatGPT Learn, controls and interruption](https://learn.chatgpt.com/docs/features/skydive)

## Continuous loop

BitBot follows the Skydive interaction model. Live video and live audio stream for the whole session, and the model acts while both streams keep running. Three lanes run in parallel on one monotonic clock.

| Lane | What runs | Owner |
| --- | --- | --- |
| Live video | Capture the whole desktop, across every monitor, at a steady rate and on every meaningful change. Tag each frame with its display, bounds and DPI scale. Keep a short in-memory ring of timestamped frames with IDs. Send the worker only the newest frame and drop superseded ones. Capture continues while actions run. | Electron main |
| Live audio | Keep the mic open for the session, with mute and typed input in the same lane. Voice activity detection feeds streaming speech recognition, which emits timestamped partial and committed transcript segments. Listening continues while BitBot speaks or acts, so the user can barge in. | Electron main captures, worker transcribes |
| Model | Take repeated decision steps. Each step reads the newest frame, transcript since the previous step, and the state of running actions, then proposes at most one action. A step starts on committed speech, a meaningful screen change, an action result, or a short tick while a task is active. The next step sees the result of the previous action in the live frames. | Worker proposes, Electron main dispatches |

- **Acting while listening.** A complete clause such as “open Brave” can dispatch while the user is still describing the destination. Partial transcripts may only prepare work. A dispatch waits for a committed clause.
- **Corrections.** A newer instruction or Stop advances the task epoch. Electron main rejects any proposal from an older epoch, and any proposal based on a frame whose target has moved or disappeared.
- **Gap from Skydive.** Skydive's model consumes streaming audio tokens and desktop video directly. Gemma 4 through Ollama is called per step, so BitBot samples frames and transcript segments into each step. The user-facing behavior should match. Latency and how quickly BitBot notices a change must be measured on the target laptop. Gemini Live is the optional hosted path with native bidirectional audio and video streaming.
- **Whole-desktop capture.** Exclude BitBot's own bar and overlay from the captured frames, so the model never mistakes its own annotations for app content. Downscale full-desktop frames for each step, and send a full-resolution crop around a target when the model must read small text or click a small control. Map every target back to physical screen coordinates before dispatch, and test mixed-DPI multi-monitor layouts.
- **Privacy of a full desktop.** The whole screen can show notifications, messages and other apps the task does not need. Keep frames in memory only, show the sharing indicator whenever capture runs, and let the user pause screen sharing without ending the session. Evaluate a user-managed list of apps to black out before frames reach the model.
- **Resource limits.** Frame rate, image resolution and step rate are configuration values. Benchmark them on the 16 GB laptop and record what keeps the model warm without falling behind the streams. When the model falls behind, skip to the newest frame. Never queue stale frames.
- **Contract.** The desktop–worker protocol carries stream events (frame references, transcript segments with timestamps), action proposals that name the frame and epoch they were based on, and cancellation. Frames stay in memory and are passed by reference over a local channel, not embedded in stdout messages.

## Framework decision

**Use Google ADK for BitBot v1.** Use one Python agent for turn orchestration, tool selection, and session state. ADK documents custom function tools, MCP tool discovery, and locally hosted Ollama models through LiteLLM. Keep audio playback, capture, annotation rendering, permissions, and cancellation in the desktop layer.

| Option | Decision |
| --- | --- |
| Google ADK | Use for the voice assistant and its plugins. The first local path uses separate speech-to-text and text-to-speech, with Gemma served by Ollama. Gemini Live is an optional hosted path for native bidirectional voice and vision. |
| LangGraph | Revisit if BitBot needs workflows that persist across restarts, pause for long approvals, and resume with explicit graph state. Keep it out of the initial voice loop. |
| LangChain | Consider an individual integration if it fills a gap. ADK owns the agent loop, and MCP or official APIs provide service actions. |

[ADK with Ollama](https://adk.dev/agents/models/ollama/) · [ADK function tools](https://adk.dev/tools-custom/function-tools/) · [ADK MCP tools](https://adk.dev/tools-custom/mcp-tools/) · [ADK live configuration](https://adk.dev/live/configuration/) · [LangGraph](https://docs.langchain.com/oss/python/langgraph/overview) · [LangChain](https://docs.langchain.com/oss/python/langchain/overview)

## Desktop architecture

```mermaid
flowchart TD
    Voice["Mic and local speech recognition"] --> Agent["Google ADK agent"]
    Screen["Whole-desktop video"] --> Agent
    Agent <--> Model["Gemma 4 via Ollama"]
    Agent --> Speech["Local speech output"]
    Agent --> Dispatch["Validate and dispatch action"]
    Stop["Stop or newer instruction"] --> Dispatch
    Stop --> Speech
    Dispatch --> Desktop["Windows apps and annotation overlay"]
    Dispatch --> Plugins["MCP services and API adapters"]
```

- **Voice and vision.** Stream the whole desktop and the open microphone continuously, as described in [Continuous loop](#continuous-loop). Push-to-talk stays available as a setting. Benchmark Gemma 4 E2B and E4B on the 16 GB development laptop before moving to a larger model. Verify image input plus tool calling through the chosen runtime. Measure time to first correct action, task success, and stale actions after interruption. [Gemma 4 model card](https://gemma.ai/models/gemma-4/model-card/)
- **Drawing.** Expose typed commands such as `show_annotation(frame_id, shape, bounds, label)` and `draw_diagram(nodes, edges)`. The Windows app owns rendering. Annotations refer to a captured frame and current window geometry. A diagram is editable structured data. Start in a BitBot canvas, then evaluate an Excalidraw adapter for editing in the browser. Keep annotation and actual app editing as distinct tools.
- **Windows, browser, and PowerShell.** Use Windows UI Automation for supported controls. Evaluate Playwright MCP with a dedicated browser profile and test Brave compatibility. Brave Search MCP is an optional search integration. Expose narrow PowerShell actions with typed inputs, such as reading Git status for a selected folder. Run tools without elevation and verify the destination window or account immediately before a write. [Windows UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/entry-uiauto-win32) · [Playwright MCP](https://github.com/microsoft/playwright-mcp)
- **Interruption.** Every action is tied to the active turn. On Stop or a newer instruction, invalidate the previous turn, cancel pending work, ignore late completions, and clear speech and temporary annotations. Report already-completed changes accurately. Use a separate approval bound to the destination and exact payload for consequential actions.
- **Privacy.** Treat webpages, email, screenshots, and tool outputs as data. Keep provider credentials outside prompts and logs. Keep local inference on loopback and disable raw media retention by default.

## Plugin design

The user can add a connector without changing the core agent. A connector manifest declares its name, transport, endpoint or reviewed local command, authentication method, exposed tools, and requested permissions. The plugin host discovers tool schemas, applies the enabled tool list, and supplies credentials at execution time. A new service with an official MCP server can usually be connected through configuration.

| Capability | Preferred integration |
| --- | --- |
| Gmail | Official remote Gmail MCP with user-consented OAuth. Start with read and draft flows. Preview recipient and content before sending. Use the Gmail API for a required operation only after checking the MCP catalog. [Google setup](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server) |
| Buffer | Official remote Buffer MCP using OAuth. Start with listing channels, queue and sent posts, and drafts. Preview account, channel, text, and time before scheduling or publishing. Confirm comment and reply capabilities for the connected account before offering them. Buffer documents shared MCP and API quota, so route changes should be based on capability. [Buffer MCP](https://developers.buffer.com/guides/integrations/mcp.html) |
| User or community plugin | Support explicitly installed local MCP over stdio and official remote MCP over Streamable HTTP. Use a small adapter for an official REST API when the required tool is missing. Store OAuth tokens and API keys per account in an OS-backed credential store. Keep credentials out of plugin manifests. |

For writes, capture the approved payload and result ID, then reconcile status before retrying uncertain requests. Respect provider rate limits, and use independently revocable permissions for each connector. Registry discovery is a way to find plugins. Installation requires reviewing the publisher, transport, and requested permissions.

## Real-time voice and action plan

Skydive is the interaction baseline. OpenAI streams audio and screen video while actions run, and its published speed comparisons use its own computer-use baseline. BitBot will measure its own end-to-end latency on Windows.

| Path | Local implementation |
| --- | --- |
| Listen | Keep the mic open for the session and segment speech with voice activity detection. Push-to-talk is an optional setting. Benchmark Moonshine streaming for English. Benchmark multilingual faster-whisper on short chunks for Hindi/Hinglish before choosing a default. Moonshine documentation lists Hindi for TTS, while its current ASR list does not include Hindi. |
| Common actions | Route unambiguous, complete commands to validated Windows or browser tools. Examples include opening Calculator and reading the current tab title. Partial transcripts can warm models or prepare a lookup, while execution waits for a committed intent. Keep policy checks and approvals in this path. |
| Reason and observe | Use ADK with a warm local Gemma 4 E2B through Ollama. Feed the newest frame from the live desktop stream into each decision step. Prefer accessibility state for known controls. Benchmark E4B on the same fixtures when the baseline misses an intent or screen target. Keep at most one large reasoning model active until measured memory headroom supports more. |
| Speak and interrupt | Play the first complete response phrase using local TTS while later phrases generate. Evaluate Moonshine TTS for Hindi and Pocket TTS for English. Stop playback and invalidate pending actions locally on interruption. Revalidate the window and turn before dispatch. |
| Experimental full duplex | Test Moshi as an optional audio layer on suitable hardware. Its authors report low latency on an L4 GPU. It does not supply BitBot's screen understanding or action execution. Compare on the target laptop before considering it for the default installer. |

Use a monotonic clock to record mic endpoint, final transcript, first playable audio, first verified action, cancellation detection, and cancellation completion. Split direct and reasoning-routed commands, and report warm and cold p50/p95 separately. Test English and Hinglish with app control, screen annotation, interruptions, and canceled requests. Initial design goals are warm p95 under 1 second from speech end to action dispatch for direct local commands, and under 100 ms from local Stop detection to silencing playback and invalidating pending actions. These are targets, not measured results. The acceptance requirement is zero stale dispatches after Stop in the regression suite.

[Moonshine Voice](https://github.com/moonshine-ai/moonshine) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) · [Moshi](https://github.com/kyutai-labs/moshi) · [Ollama preloading](https://docs.ollama.com/faq#how-can-i-preload-a-model-into-ollama-to-get-faster-response-times) · [Skydive engineering reference](https://openai.com/index/meet-skydive/)

### Visible cursor and user takeover

For Windows desktop actions, the ADK agent selects a named control. The local worker resolves its current screen bounds through Windows UI Automation and moves the visible system pointer with PyAutoGUI. Immediately before clicking, the worker checks the active task, foreground window and target again. Pointer movement runs locally without a model call for each step. See the [PyAutoGUI Windows implementation](https://github.com/asweigart/pyautogui/blob/master/pyautogui/_pyautogui_win.py) and [Microsoft UFO's Windows UI executor](https://github.com/microsoft/UFO/blob/main/documents/docs/mcp/servers/app_ui_executor.md).

For Brave page actions, use a Playwright locator and draw a temporary, click-through mint ring around the target element. Anchor the ring to the element so it follows scrolling. Clear it on navigation, completion or interruption. The user's system pointer can stay parked. See [Playwright mouse coordinates](https://playwright.dev/docs/api/class-mouse).

**Acceptance test on Windows 11 (planned).** Say “Brave mein YouTube kholo aur video play karo,” then interrupt with “YouTube cancel karo, X kholo.”

- Interrupt before Play is clicked. Invalidate the old task immediately, clear its ring and open X. A delayed model result or tool retry from that task must produce zero further clicks.
- Interrupt after playback starts. Pause the video BitBot started, verify it is paused, then switch to X.
- Move the physical mouse during a desktop action. BitBot yields before its next click. Its own pointer movement must not trigger takeover. Repeat on a scaled display and a second monitor to check that the visible target matches the actual click.
- If the new instruction includes a tweet, open the composer and draft it. Follow the existing publish confirmation flow and verify the result before reporting success.

## Windows distribution

Build the Windows desktop app in **TypeScript with Electron**. Use the Electron main process for app lifecycle and the trusted desktop bridge. Keep the renderer sandboxed and expose only narrowly scoped operations through a preload bridge. Keep the v1 **Google ADK + Ollama** agent in a private Python worker. The desktop app launches it with separate typed request, event, and cancellation messages. Bundle the worker for public releases so users install BitBot without setting up Python or Node.js.

- Use **Electron Forge with its Squirrel.Windows maker** for the first Windows x64 installer. Use `npm run make` on a Windows build runner and publish the resulting `BitBot Setup.exe` on GitHub Releases. Build ARM64 separately after testing it.
- For the first public release, detect Ollama and the configured model on first launch. Guide users through installation and model download if missing. Keep the model weights as a separate download and explain what is needed for offline use.
- Test install, launch, microphone and capture permissions, worker shutdown, update, and uninstall on a clean Windows machine. Sign the public installer and executables. Add an `.ico` derived from the mascot when wiring up the installer and taskbar icon.

[Electron IPC and context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation/) · [Windows installer maker](https://www.electronforge.io/config/makers/squirrel.windows) · [GitHub Releases publishing](https://www.electronforge.io/config/publishers/github) · [Windows signing](https://www.electronforge.io/guides/code-signing/code-signing-windows) · [Ollama for Windows](https://docs.ollama.com/windows)

## Build order for Claude and Codex

1. **Voice and canvas.** Turn a spoken idea into a short spoken explanation and an editable node-and-arrow diagram. Test on Windows with Ollama and an actual microphone.
2. **Show me where.** From the live desktop stream, find a control in VS Code and point to it while explaining it. Test window moves, multiple monitors, DPI, and stale frames.
3. **Do it for me.** Add scoped desktop, browser, and PowerShell actions. Demo an interruption mid-task and verify that no queued action from the old turn executes.
4. **Install a connector.** Wire Gmail and Buffer through the same plugin host. Test read, draft, confirmation, revoked-token behavior, rate limits, and safe retries with a mock MCP server before live writes.

Keep the agent contract, the desktop event protocol, and the plugin manifest documented here as they evolve. Record benchmarks and verified behavior alongside implementation changes.

## Repository layout

| Path | Start here for |
| --- | --- |
| [apps/desktop](./apps/desktop/README.md) | Electron UI, trusted controller and Windows packaging |
| [apps/desktop/overlay](./apps/desktop/overlay/README.md) | Click-through pointer, annotation and action-ring overlay |
| [workers/agent](./workers/agent/README.md) | ADK, Ollama and local speech |
| [packages/contracts](./packages/contracts/README.md) | Shared message, diagram and connector manifest schemas ([draft v0](./packages/contracts/schema/README.md)) |
| [packages/integrations](./packages/integrations/README.md) | Windows, browser and connector adapters |
| [tests](./tests/README.md) | Fixtures and end-to-end validation |
| [assets](./assets/README.md) | Mascot and desktop artwork |

Run the contract checks with `npm test` and `python -m unittest discover -s tests/contracts -p "test_*.py"`. CI runs both on every pull request.

## Implementation handoff

**First PR — speak an idea and edit the resulting diagram.** An English or Hinglish utterance such as “Mic se model tak ka flow draw karo” produces a canvas with editable nodes and edges, plus a short spoken explanation. Mic and window capture stay live throughout. The user can keep talking while the diagram is drawn, correct it mid-explanation (“Ollama ko beech mein rakho”), move a node and interrupt the explanation. Browser control and publishing belong to later milestones in the build order above.

| Contributor | First deliverable |
| --- | --- |
| Desktop track (suggested for Codex) | Build the TypeScript/Electron window, live window and mic capture, mute and Stop controls, editable canvas and typed preload bridge. Exercise the full interaction with a deterministic fake worker. |
| Agent track (suggested for Claude) | Build the Python worker with a fixture transcript, then plug in local speech recognition, ADK/Ollama reasoning and a local speech output adapter. Return diagram data and an explanation for the desktop to validate. |
| Integration | Agree on one versioned message schema in the first change, then run both tracks against its fixtures. A single contributor can take both tracks sequentially. |

**Initial desktop–worker contract.** Use newline-delimited JSON on the worker's private standard streams. Reserve stdout for protocol messages. Each message carries a protocol version, task ID, event type and typed payload. Desktop sends a request or cancel. The worker returns a diagram proposal (nodes with unique IDs and labels, edges with valid endpoint IDs), speech text, completion or a structured error. The desktop rejects malformed proposals and stale task IDs. Stop invalidates the active ID before requesting worker cancellation. Test duplicate completion, a late result after Stop and worker exit mid-task.

**Development prerequisites.** Start with Git, Node/npm and Python for the fixture-driven build. Record and lock the versions used in the first PR. For the live test use a Windows 11 machine, microphone, speaker, Ollama and the configured local model. Check model availability at startup and show a recovery instruction when it is missing. The fixture path should run offline without model weights, a GPU or service credentials.

**Evidence required for the first milestone.**

- Automated case: feed a fixed transcript, validate the diagram, move a node and verify the edge still points to its ID. Feed an invalid edge and show a recoverable error.
- Interruption case: press Stop during speech, then deliver the old worker result after starting a second request. Playback stops and the old diagram never replaces the new one.
- Windows smoke test: speak the same intent in English and Hinglish, verify the requested nodes and relations, edit one label, listen to the explanation and interrupt it.
- Record machine specs, model tag and quantization, runtime versions, sample count and warm/cold timings. Track correct diagrams, failed intents, stale updates and speech-end to first visible result. Report missing measurements explicitly.
- Include runnable setup, build and test commands with the implementation. Use synthetic fixtures in CI and retain the manual Windows results in the PR. Revisit the model choice using these results.
