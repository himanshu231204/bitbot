<div align="center">

<h1>
<a id="bitbot-desktop"></a>
<img src="assets/readme-header.svg" alt="BitBot Desktop: a voice-first desktop assistant for Windows. Speak a goal, and BitBot answers out loud, then points, draws or clicks for you." width="100%" />
</h1>

[![CI](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml/badge.svg)](https://github.com/himanshu231204/bitbot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6.svg)](QUICKSTART.md)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB.svg)](workers/agent/pyproject.toml)
[![Node 22.13+](https://img.shields.io/badge/node-22.13%2B-339933.svg)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

BitBot is a proposed open-source, voice-first Windows assistant. Speak a goal while working, hear a short reply, and watch BitBot point, draw, open apps, or carry out actions through the desktop and connected services. Voice is the primary interface. The desktop UI shows that the screen is being shared, the listening state, action status, and a Stop control.

**Status:** Architecture and first milestone. Features below are planned.

**Contributing:** BitBot is open source and contributions are welcome. Start with the [quickstart](QUICKSTART.md) to run the code in a few minutes, see the [development guide](DEVELOPMENT.md) for how it fits together, read the [contributing guide](CONTRIBUTING.md) before a pull request, follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).

## Contribute in 10 minutes

You don't need Windows, an API key or a microphone to help. The contracts and the Python worker run on Windows, macOS and Linux against a fake Gemini Live session.

1. Clone and install, as in steps 1 and 2 of the [quickstart](QUICKSTART.md).
2. Run the tests and the demo (quickstart steps 3 and 4). The worker turns a Hinglish request into a diagram.
3. Pick an issue labelled [`good first issue`](https://github.com/himanshu231204/bitbot/labels/good%20first%20issue) or [`help wanted`](https://github.com/himanshu231204/bitbot/labels/help%20wanted), and comment `/claim` on it to take it.
4. Open a pull request. On your first one, the local Open Code Review step is optional.

## Skydive baseline

Reviewed 15 December 2026. Skydive is the macOS interaction reference and is available only in the ChatGPT desktop app for Mac. The Windows behaviors below are BitBot requirements. OpenAI publishes the input streams, interaction model, user controls and safeguard architecture. Frame rate, capture scope, absolute latency, review pause length, the list of reviewed actions and retention periods are not disclosed in the cited material.

| Area | Published Skydive behavior | BitBot implementation and acceptance check |
| --- | --- | --- |
| Session | A shortcut opens a small bar at the top of the screen. Screen recording and app control are granted separately; the microphone is optional and typing works without it. The mic can be muted mid-session, and one shortcut switches between voice and typing. A “keep focus” setting lets the user keep typing to Skydive while it controls other apps. | Show a screen-sharing indicator, listening state, mute and Stop in the Electron bar. Keep the BitBot text box usable while BitBot controls other apps. Test typed guidance with mic access denied, and pointing with control permission disabled. |
| Perception during actions | The model receives desktop video continuously and spoken input as streaming audio tokens. It can observe a change while an action is running. | BitBot works the same way from the first milestone. Whole-desktop video and microphone audio stream for the whole session, including while an action runs. Both streams share one timestamp clock, and superseded frames are dropped. See [Continuous loop](#continuous-loop). Move the target during a pending action and verify BitBot finds it again before clicking. |
| Early action and steering | Users can switch between speech and text. Skydive can start the first step while the rest of a request is still being spoken. | Keep the local listener active during work. A complete “open Brave” clause can launch Brave while the user describes the destination. An incomplete phrase can prepare a tool. Test a spoken correction during launch and a typed correction during playback. |
| Guidance and editing | Skydive can point, draw and display text over apps, clear annotations, or operate controls when asked. | “Show me Play” highlights the control without activating it. “Play it” clicks and verifies playback. “Clear that” removes the overlay. For editable drawings, write the shapes into the document and speak the explanation. |
| Visible actions and takeover | Action speed (Deliberate, Balanced, Fast) is set separately from model speed. Moving the mouse or typing in another app pauses Skydive, though some actions may continue, and Skydive can resume when the user pauses. Stop ends the current task without closing Skydive. Escape twice within one second also stops it. | Offer three cursor speeds with a followable default. Yield on physical mouse or keyboard input and resume only after the input stops and the target is revalidated. A local Stop button or double Escape within one second cancels the task and keeps the session open. Reject its pending clicks, speech and retries even after the user stops moving. See the YouTube-to-X test below. |
| Pre-action review | Safeguards check responses and computer actions in real time, synchronously, so they can intervene before an action runs. Fast first-tier checks escalate flagged cases to a reasoning tier. Skydive pauses for a few seconds for user review before actions such as sending a message or permanently deleting files. | At dispatch, check the current task, target and permission. Route consequential actions to a visible review with a countdown and a cancel. Test that canceling a tweet preview sends nothing and that an instruction displayed on a webpage cannot authorize publishing. |
| Privacy | OpenAI does not retain or train on Skydive video or audio. It may keep a transcript, a text summary of the screen and an action record when a safety check flags a concern. Usage is counted whenever Skydive is listening, even in silence. | Screen video and mic audio leave the device for Gemini Live during a session. Show this before the first session and whenever sharing runs, and show that listening time is billed. Keep media out of local disk and logs. Inspect normal logs and crash diagnostics after a test session for audio, screenshots and sensitive draft text. |
| Speed and success | OpenAI measures both response to a screen change and complete task time. App rendering and network waits still affect completion. | On the target Windows laptop and network, record screen-change-to-correct-action latency, full task time, task success and stale clicks. Report results by network condition. |

**Integration sequence.** Build the whole-desktop controller on the continuous loop from the start, so screen and speech never pause while an action runs. Pass the interruption tests below. Verify that a mid-action screen change, a voice correction and physical takeover each affect the next dispatch before calling the experience real-time. The streaming implementation and performance on Windows require end-to-end validation.

**Full plan.** [docs/skydive-parity.md](docs/skydive-parity.md) sets out what Skydive does according to published sources, which parts BitBot can copy on Windows, the target architecture, permissions, latency budget and a seven-phase build plan.

- [OpenAI product and engineering announcement](https://openai.com/index/meet-skydive/)
- [GPT-6.1 Terra system card, Skydive appendix](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)
- [OpenAI Help Center, using Skydive on your Mac](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac)
- [ChatGPT Learn, controls and interruption](https://learn.chatgpt.com/docs/features/skydive)
- [Codex docs, Skydive feature](https://learn.chatgpt.com/codex/features/skydive)

## Continuous loop

BitBot follows the Skydive interaction model with **Gemini Live**. Whole-desktop video and microphone audio stream into one Live session for the whole time BitBot is active. The model hears speech as audio, sees the screen as video, answers with streamed speech, and calls tools while both streams keep running.

| Lane | What runs | Owner |
| --- | --- | --- |
| Live video | Capture the whole desktop across every monitor. Tag each frame with its display, bounds, DPI scale and capture time, and keep a short in-memory ring of frames with IDs. Send the newest frame to Gemini Live as a JPEG at up to 1 frame per second, the Live API maximum. Drop superseded frames. Capture continues while actions run. | Electron main captures, worker sends |
| Live audio | Keep the mic open for the session, with mute and typed text in the same lane. Stream 16 kHz, 16-bit mono PCM in about 100 ms chunks. The model's speech comes back as 24 kHz PCM and plays immediately. Listening continues while BitBot speaks or acts, so the user can barge in. | Electron main captures and plays, worker streams |
| Model | The Live model decides when to speak and when to call a tool. BitBot declares desktop tools as `NON_BLOCKING`, so the model keeps listening and watching while an action runs. Each tool call becomes an action proposal for Electron main. The tool result goes back into the session, and the next frames show what changed. | Gemini Live proposes, Electron main dispatches |

- **Acting while listening.** The model can call a tool for a complete clause such as “open Brave” while the user is still describing the destination.
- **Corrections.** A newer instruction or Stop advances the task epoch. Electron main rejects any proposal from an older epoch, and any proposal whose target has moved or disappeared in the newest frame. Local Stop silences playback and invalidates pending actions without waiting for the model.
- **Gap from Skydive.** Gemini Live takes video as separate frames at up to 1 frame per second, so a screen change can take up to a second to reach the model. Windows UI Automation state and a fresh capture at dispatch time cover this gap for clicks. Measure how this affects screen-change-to-action latency against the Skydive baseline.
- **Session lifetime.** Without compression, a Live session with audio and video ends after 2 minutes. Enable context window compression for unlimited length. A single connection lasts about 10 minutes. Handle the `GoAway` message, keep the latest session resumption handle (valid for 2 hours) and reconnect without losing the task.
- **Whole-desktop capture.** Exclude BitBot's own bar and overlay from captured frames, so the model never mistakes its own annotations for app content. Choose the frame resolution so small text stays readable, and send a high-resolution crop as a tool result when the model needs detail. Map every target back to physical screen coordinates before dispatch, and test mixed-DPI multi-monitor layouts.
- **Privacy of a full desktop.** The whole screen can show notifications, messages and other apps the task does not need, and all of it is sent to Google during a session. Show the sharing indicator whenever capture runs. Let the user pause screen sharing or mute the mic without ending the session. Keep frames and audio in memory only. Keep ADK's `save_live_blob` off. Evaluate a user-managed list of apps to black out before frames leave the device. Document which Gemini API terms apply to the user's key, because data use differs between Google's service tiers.
- **Credentials and cost.** The worker holds the Gemini API key, loaded from the Windows credential store. The key never reaches the renderer, prompts or logs. Track session minutes and token usage per session and show them to the user.
- **Contract.** The desktop–worker protocol carries media (frame bytes with metadata, audio chunks), model events (speech audio, transcripts, tool calls as action proposals naming the frame and epoch) and cancellation. Media uses a separate local binary channel. Control messages stay on newline-delimited JSON.

## Framework decision

**Use Google ADK with Gemini Live for BitBot v1.** One Python agent runs a bidirectional Live session through ADK's `run_live` and `LiveRequestQueue`. Gemini Live is the model for speech input, screen understanding, tool selection and speech output. ADK runs tool calls in background tasks so the stream keeps flowing, and handles MCP tool discovery for plugins. Keep capture, audio playback, annotation rendering, permissions, and cancellation in the desktop layer.

| Option | Decision |
| --- | --- |
| Google ADK + Gemini Live | Default. Native bidirectional audio and video in one session, with tool calls during the stream. Requires a network connection and a Gemini API key. |
| Local Gemma 4 via Ollama | Possible offline fallback, not in the first milestone. It would need separate speech recognition and speech output and step-by-step frame sampling, so it cannot match the live interaction. Revisit after the Gemini Live path is measured. Model options, prices and Live API limits are in [docs/skydive-parity.md](docs/skydive-parity.md#4-models-and-providers). |
| LangGraph | Revisit if BitBot needs workflows that persist across restarts, pause for long approvals, and resume with explicit graph state. Keep it out of the live voice loop. |
| LangChain | Consider an individual integration if it fills a gap. ADK owns the agent loop, and MCP or official APIs provide service actions. |

[Gemini Live API](https://ai.google.dev/gemini-api/docs/live-api/capabilities) · [Live session management](https://ai.google.dev/gemini-api/docs/live-api/session-management) · [Live tools](https://ai.google.dev/gemini-api/docs/live-api/tools) · [ADK live configuration](https://adk.dev/live/configuration/) · [ADK function tools](https://adk.dev/tools-custom/function-tools/) · [ADK MCP tools](https://adk.dev/tools-custom/mcp-tools/) · [LangGraph](https://docs.langchain.com/oss/python/langgraph/overview) · [LangChain](https://docs.langchain.com/oss/python/langchain/overview)

## Desktop architecture

```mermaid
flowchart TD
    Mic["Open mic audio"] --> Worker["ADK worker"]
    Screen["Whole-desktop video"] --> Worker
    Worker <--> Live["Gemini Live session"]
    Worker --> Speech["Streamed speech playback"]
    Worker --> Dispatch["Validate and dispatch action"]
    Stop["Stop or newer instruction"] --> Dispatch
    Stop --> Speech
    Dispatch --> Desktop["Windows apps and annotation overlay"]
    Dispatch --> Plugins["MCP services and API adapters"]
```

- **Voice and vision.** Stream the whole desktop and the open microphone into Gemini Live continuously, as described in [Continuous loop](#continuous-loop). Push-to-talk stays available as a setting. Verify video input plus tool calling in the chosen Live model before building on it. Measure time to first correct action, task success, and stale actions after interruption.
- **Drawing.** Expose typed commands such as `show_annotation(frame_id, shape, bounds, label)` and `draw_diagram(nodes, edges)`. The Windows app owns rendering. Annotations refer to a captured frame and current window geometry. A diagram is editable structured data. Start in a BitBot canvas built on React Flow, then evaluate an Excalidraw adapter for editing in the browser. Keep annotation and actual app editing as distinct tools.
- **Windows, browser, and PowerShell.** Use Windows UI Automation for supported controls. Evaluate Playwright MCP with a dedicated browser profile and test Brave compatibility. Brave Search MCP is an optional search integration. Expose narrow PowerShell actions with typed inputs, such as reading Git status for a selected folder. Run tools without elevation and verify the destination window or account immediately before a write. [Windows UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/entry-uiauto-win32) · [Playwright MCP](https://github.com/microsoft/playwright-mcp)
- **Interruption.** Every action is tied to the active turn. On Stop or a newer instruction, invalidate the previous turn, cancel pending work, ignore late completions, and clear speech and temporary annotations. Report already-completed changes accurately. Use a separate approval bound to the destination and exact payload for consequential actions.
- **Privacy.** Treat webpages, email, screenshots, and tool outputs as data. Keep the Gemini API key and provider credentials outside prompts and logs. Send media only to the Gemini Live endpoint and keep raw media retention off.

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

| Path | Implementation |
| --- | --- |
| Listen | Keep the mic open for the session and stream it to Gemini Live. Use the Live API's input transcription for the visible transcript and for logs of what was asked. Test English and Hinglish recognition before relying on it. Push-to-talk is an optional setting. |
| Observe | Stream whole-desktop frames at up to 1 frame per second. Prefer Windows UI Automation state for known controls, and capture a fresh frame immediately before each click. |
| Act | Desktop and browser tools are `NON_BLOCKING`, so the model keeps listening while they run. Electron main validates the task epoch, target and permission before dispatch. Keep policy checks and approvals in this path. |
| Speak and interrupt | Play the model's streamed audio as it arrives. On barge-in or local Stop, silence playback immediately, invalidate pending actions and drop late audio from the old turn. |
| Reconnect | Handle `GoAway`, resume with the latest session handle, and keep the task epoch across reconnects. Test a dropped network during an action. |

Use a monotonic clock to record speech end, first model audio, first tool call, first verified action, cancellation detection, and cancellation completion. Report p50/p95 by network condition. Test English and Hinglish with app control, screen annotation, interruptions, and canceled requests. Initial design goals are p95 under 1 second from speech end to action dispatch for simple commands, and under 100 ms from local Stop detection to silencing playback and invalidating pending actions. These are targets, not measured results. The acceptance requirement is zero stale dispatches after Stop in the regression suite.

### Visible cursor and user takeover

For Windows desktop actions, the ADK agent selects a named control. The local worker resolves its current screen bounds through Windows UI Automation and moves the visible system pointer with PyAutoGUI. Immediately before clicking, the worker checks the active task, foreground window and target again. Pointer movement runs locally without a model call for each step. See the [PyAutoGUI Windows implementation](https://github.com/asweigart/pyautogui/blob/master/pyautogui/_pyautogui_win.py) and [Microsoft UFO's Windows UI executor](https://github.com/microsoft/UFO/blob/main/documents/docs/mcp/servers/app_ui_executor.md).

For Brave page actions, use a Playwright locator and draw a temporary, click-through mint ring around the target element. Anchor the ring to the element so it follows scrolling. Clear it on navigation, completion or interruption. The user's system pointer can stay parked. See [Playwright mouse coordinates](https://playwright.dev/docs/api/class-mouse).

**Acceptance test on Windows 11 (planned).** Say “Brave mein YouTube kholo aur video play karo,” then interrupt with “YouTube cancel karo, X kholo.”

- Interrupt before Play is clicked. Invalidate the old task immediately, clear its ring and open X. A delayed model result or tool retry from that task must produce zero further clicks.
- Interrupt after playback starts. Pause the video BitBot started, verify it is paused, then switch to X.
- Move the physical mouse during a desktop action. BitBot yields before its next click. Its own pointer movement must not trigger takeover. Repeat on a scaled display and a second monitor to check that the visible target matches the actual click.
- If the new instruction includes a tweet, open the composer and draft it. Follow the existing publish confirmation flow and verify the result before reporting success.

## Windows distribution

Build the Windows desktop app in **TypeScript with Electron**. Use the Electron main process for app lifecycle and the trusted desktop bridge. Keep the renderer sandboxed and expose only narrowly scoped operations through a preload bridge. Build the renderer with open-source React tools: React, Vite, Tailwind CSS and shadcn/ui, with React Flow for the diagram canvas (see [docs/m1/ui-stack.md](docs/m1/ui-stack.md)). Keep the v1 **Google ADK + Gemini Live** agent in a private Python worker. The desktop app launches it with separate typed request, event, and cancellation messages. Bundle the worker for public releases so users install BitBot without setting up Python or Node.js.

- Use **Electron Forge with its Squirrel.Windows maker** for the first Windows x64 installer. Use `npm run make` on a Windows build runner and publish the resulting `BitBot Setup.exe` on GitHub Releases. Build ARM64 separately after testing it.
- On first launch, ask for a Gemini API key, store it in the Windows credential store and check it against the configured Live model. Explain what is sent to Google, and that BitBot needs a network connection.
- Test install, launch, microphone and capture permissions, worker shutdown, update, and uninstall on a clean Windows machine. Sign the public installer and executables. Add an `.ico` derived from the mascot when wiring up the installer and taskbar icon.

[Electron IPC and context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation/) · [Windows installer maker](https://www.electronforge.io/config/makers/squirrel.windows) · [GitHub Releases publishing](https://www.electronforge.io/config/publishers/github) · [Windows signing](https://www.electronforge.io/guides/code-signing/code-signing-windows)

## Build order for Claude and Codex

The four steps below are the short version. [docs/skydive-parity.md](docs/skydive-parity.md#7-build-plan) breaks them into seven phases with acceptance tests, and the [roadmap](ROADMAP.md) turns those phases into milestones and GitHub issues contributors can pick up.

1. **Voice and canvas.** Turn a spoken idea into a short spoken explanation and an editable node-and-arrow diagram. Test on Windows with Gemini Live and an actual microphone.
2. **Show me where.** From the live desktop stream, find a control in VS Code and point to it while explaining it. Test window moves, multiple monitors, DPI, and stale frames.
3. **Do it for me.** Add scoped desktop, browser, and PowerShell actions. Demo an interruption mid-task and verify that no queued action from the old turn executes.
4. **Install a connector.** Wire Gmail and Buffer through the same plugin host. Test read, draft, confirmation, revoked-token behavior, rate limits, and safe retries with a mock MCP server before live writes.

Keep the agent contract, the desktop event protocol, and the plugin manifest documented here as they evolve. Record benchmarks and verified behavior alongside implementation changes.

## Repository layout

| Path | Start here for |
| --- | --- |
| [apps/desktop](./apps/desktop/README.md) | Electron UI, trusted controller and Windows packaging |
| [apps/desktop/overlay](./apps/desktop/overlay/README.md) | Click-through pointer, annotation and action-ring overlay |
| [workers/agent](./workers/agent/README.md) | ADK and the Gemini Live session |
| [packages/contracts](./packages/contracts/README.md) | Shared message, diagram and connector manifest schemas ([draft v0](./packages/contracts/schema/README.md)) |
| [packages/integrations](./packages/integrations/README.md) | Windows, browser and connector adapters |
| [tests](./tests/README.md) | Fixtures and end-to-end validation |
| [assets](./assets/README.md) | Mascot and desktop artwork |

Run `npm ci` and `python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt` once. The live requirements are needed only for `--session gemini_live` and its adapter tests, which are skipped without them. Then run the contract checks with `npm test` and `python -m unittest discover -s tests/contracts -p "test_*.py"`, and the worker tests from `workers/agent` with `python -m unittest discover -s tests -t .`. CI runs all three on Ubuntu and Windows for every pull request.

## Implementation handoff

**First PR — speak an idea and edit the resulting diagram.** An English or Hinglish utterance such as “Mic se model tak ka flow draw karo” produces a canvas with editable nodes and edges, plus a short spoken explanation. Mic and desktop capture stay live throughout. The user can keep talking while the diagram is drawn, correct it mid-explanation (“Ollama ko beech mein rakho”), move a node and interrupt the explanation. Browser control and publishing belong to later milestones in the build order above.

| Contributor | First deliverable |
| --- | --- |
| Desktop track (suggested for Codex) | Build the TypeScript/Electron window, live window and mic capture, mute and Stop controls, editable canvas and typed preload bridge. Exercise the full interaction with a deterministic fake worker. |
| Agent track (suggested for Claude) | Build the Python worker with a fixture transcript, then connect the ADK Gemini Live session with mic audio, desktop frames and streamed speech output. Return diagram data and an explanation for the desktop to validate. |
| Integration | Agree on one versioned message schema in the first change, then run both tracks against its fixtures. A single contributor can take both tracks sequentially. |

**Desktop–worker contract (v0 draft, implemented).** Newline-delimited JSON on the worker's private standard streams, defined in [`message.v0.schema.json`](packages/contracts/schema/message.v0.schema.json). stdout carries protocol messages only. Each message has a protocol version, type, task ID (null for session-level messages) and typed payload. Desktop sends `request` (typed text or voice), `frame` (frame ID, capture time, displays with bounds and scale), `tool_result`, `cancel` and `shutdown`. The worker sends `ready` (session kind and media channel), `transcript`, `speech`, `diagram_proposal` (call ID, the frame it was based on, the diagram), `interrupted` (the user talked over the model), `complete`, `cancel_ack` and structured `error`. A new request supersedes the active task. After Stop, a supersede or completion, the worker drops every later event from that task's turn, and it sends `complete` at most once. Electron main still validates each message with `@bitbot/contracts` and rejects stale task IDs, because the worker's checks are a second line, not the authority. Frame JPEGs, mic audio and model speech travel on a separate binary media channel: a TCP socket on 127.0.0.1 whose port and one-time token the worker announces in `ready`. Electron main connects once and sends the token first; model speech comes back tagged with its task ID so the desktop can discard audio from a stopped task. The record format is in [`media.py`](workers/agent/bitbot_worker/media.py).

**Mic capture.** The same per-session dialog offers the mic. Audio goes to the worker as 16 kHz PCM, and Mute stops it while typing keeps working.

**Windows screen capture.** Start a Gemini Live session and confirm sharing to send images of all displays. The bar shows where the frames are going until the session ends. For a local Windows capture check, start the app with `BITBOT_SESSION=fake` and `BITBOT_CAPTURE_FAKE_SCREEN=1`. The fake worker receives those frames locally after the same per-session confirmation. See the [media channel guide](docs/m1/media-channel.md#frames) for the capture format.

**Development prerequisites.** Start with Git, Node/npm and Python for the fixture-driven build. Record and lock the versions used in the first PR. For the live test use a Windows 11 machine, microphone, speaker, network connection and a Gemini API key. Check the key and Live model at startup and show a recovery instruction when it is missing. The fixture path should run offline with a fake Live session, without a network, an API key or a GPU.

**Evidence required for the first milestone.**

- Automated case: feed a fixed transcript, validate the diagram, move a node and verify the edge still points to its ID. Feed an invalid edge and show a recoverable error.
- Interruption case: press Stop during speech, then deliver the old worker result after starting a second request. Playback stops and the old diagram never replaces the new one.
- Windows smoke test: speak the same intent in English and Hinglish, verify the requested nodes and relations, edit one label, listen to the explanation and interrupt it.
- Record machine specs, Live model ID, network conditions, runtime versions, session minutes, sample count and warm/cold timings. Track correct diagrams, failed intents, stale updates and speech-end to first visible result. Report missing measurements explicitly.
- Include runnable setup, build and test commands with the implementation. Use synthetic fixtures in CI and retain the manual Windows results in the PR. Revisit the model choice using these results.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, branch and commit conventions, versioning, and how AI-assisted pull requests work. Changes are listed in [CHANGELOG.md](CHANGELOG.md). Issues labelled `good first issue` are a good place to start. BitBot is released under the [MIT License](LICENSE).
