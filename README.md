# BitBot Desktop

<img src="assets/bitbot-logo.png" alt="BitBot mascot logo" width="112" />

BitBot is a proposed open-source, voice-first Windows assistant. Speak a goal while working, hear a short reply, and watch BitBot point, draw, open apps, or carry out actions through the desktop and connected services. Voice is the primary interface. The desktop UI shows the selected window, listening state, action status, and a Stop control.

**Status:** Architecture and first milestone. Features below are planned.

## Skydive baseline

| What OpenAI documents | What BitBot will build |
| --- | --- |
| Skydive streams microphone audio and live desktop video so it can observe the screen during actions. | Start locally with push-to-talk, an explicitly selected window, and fresh frames on demand. Add continuous capture and speech interruption after measuring the first release. |
| It can speak, annotate the screen, and operate apps. | Provide speech output and a Windows overlay for pointers, arrows, boxes, and text. Use a separate editing tool for typing into an app. |
| Users can interrupt the assistant and take back control. Safeguards can block actions before execution. | Keep Stop and cancellation in the desktop process. Reject stale actions before execution and show confirmation for consequential side effects. |
| OpenAI describes opt-in screen and control permissions and its media retention policy. | Show the active capture target and mic state. Keep raw media in memory by default and make any recording or off-device transfer explicit. |

The reference is the publicly documented interaction model. BitBot has its own Windows implementation and performance targets.

- [OpenAI product and engineering announcement](https://openai.com/index/meet-skydive/)
- [GPT-6.1 Terra system card, Skydive appendix](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)
- [OpenAI Help Center, using Skydive on your Mac](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac)
- [ChatGPT Learn, controls and interruption](https://learn.chatgpt.com/docs/features/skydive)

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
    Screen["Selected window frames"] --> Agent
    Agent <--> Model["Gemma 4 via Ollama"]
    Agent --> Speech["Local speech output"]
    Agent --> Dispatch["Validate and dispatch action"]
    Stop["Stop or newer instruction"] --> Dispatch
    Stop --> Speech
    Dispatch --> Desktop["Windows apps and annotation overlay"]
    Dispatch --> Plugins["MCP services and API adapters"]
```

- **Voice and vision.** Start with push-to-talk, local transcription, and one selected-window snapshot per request. Benchmark Gemma 4 E2B and E4B on the 16 GB development laptop before moving to a larger model. Verify image input plus tool calling through the chosen runtime. Measure time to first correct action, task success, and stale actions after interruption. [Gemma 4 model card](https://gemma.ai/models/gemma-4/model-card/)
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
| Listen | Capture mic audio with push-to-talk or voice activity detection. Benchmark Moonshine streaming for English. Benchmark multilingual faster-whisper on short chunks for Hindi/Hinglish before choosing a default. Moonshine documentation lists Hindi for TTS, while its current ASR list does not include Hindi. |
| Common actions | Route unambiguous, complete commands to validated Windows or browser tools. Examples include opening Calculator and reading the current tab title. Partial transcripts can warm models or prepare a lookup, while execution waits for a committed intent. Keep policy checks and approvals in this path. |
| Reason and observe | Use ADK with a warm local Gemma 4 E2B through Ollama. Feed selected-window screenshots on demand or after a meaningful window change. Prefer accessibility state for known controls. Benchmark E4B on the same fixtures when the baseline misses an intent or screen target. Keep at most one large reasoning model active until measured memory headroom supports more. |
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
2. **Show me where.** Capture a selected VS Code window and point to a control while explaining it. Test window moves, DPI, and stale frames.
3. **Do it for me.** Add scoped desktop, browser, and PowerShell actions. Demo an interruption mid-task and verify that no queued action from the old turn executes.
4. **Install a connector.** Wire Gmail and Buffer through the same plugin host. Test read, draft, confirmation, revoked-token behavior, rate limits, and safe retries with a mock MCP server before live writes.

Keep the agent contract, the desktop event protocol, and the plugin manifest documented here as they evolve. Record benchmarks and verified behavior alongside implementation changes.
