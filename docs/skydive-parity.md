# Skydive-style BitBot on Windows: architecture and build plan

Reviewed 15 December 2026. This plan describes how BitBot can match the interaction model that OpenAI has published for Skydive, using BitBot's own Windows implementation. It is based only on public descriptions of Skydive's behavior. BitBot uses no OpenAI code, text or branding, and nothing here is a measured result.

**Where BitBot stands (21 December 2026).** Phase 1 is built and tested in CI (compact/expanded bar, mic/screen capture, speech playback, editable canvas, global Stop shortcut and double-Escape watch); the real Gemini Live run on Windows is left. From phase 2, BitBot reads a window's controls, draws on the desktop by default on Windows, and shows a tag-free dark classic arrow cursor for `show_annotation` behind `BITBOT_DESKTOP_ACTIONS=1`. From phase 3, opt-in previews cover verified clicks (`click_element`), semantic UIA controls and bounded Notepad input (`desktop_input`), general-purpose visual desktop control (`desktop_action` with RobotJS and native Windows host), direct Playwright browser tools (`browser_*`), allowlisted `open_app`, and confirmed `edit_file`; takeover on physical input and countdown review are not built. Phase 4 has the cost estimate, session limit, DPAPI key storage and opt-in SQLite memory; phase 6 has the MCP plugin host without Gmail or Buffer; the offline Gemma session runs in the worker only. The README's [What BitBot can do today](../README.md#what-bitbot-can-do-today) keeps the current list.

## 1. What Skydive does, from published sources

| Topic | Published behavior | Source |
| --- | --- | --- |
| Perception | The model receives a continuous video feed of the whole desktop instead of asking for one screenshot at a time, so it can see changes while an action is running. | Announcement |
| Voice | Speech reaches the model directly as a stream of audio tokens. Users can switch between voice and typing, and the agent can start the first step before the request is finished. | Announcement, VentureBeat |
| Output | It clicks, types, scrolls and navigates apps. It can draw overlays, annotate apps and show short on-screen text. Pinch and zoom gestures are not supported. | Announcement, MacStories |
| Speed | Responding to new screen information and clicking is reported as 17x faster on the default tier and 26x faster on the fastest tier than the earlier ChatGPT computer use with the same model. On OSWorld 2.1, accuracy was similar and the average task took about 2 minutes instead of 11. Slow apps and websites remain a bottleneck. | Announcement |
| Cursor | While active, the agent is the main cursor. Users can slow the cursor down to follow it or let it move as fast as possible. | Announcement, MacStories |
| Takeover | Moving the mouse gives control back to the user, because user input always wins. Stop works through an on-screen button, double Escape or the start shortcut. Speaking can also interrupt. | Announcement, MacStories |
| Review | A fast first-tier probe checks responses and actions, and flagged cases go to a second-tier reasoning check. Both run before the action, so they can block it. | System card appendix, VentureBeat |
| Pause before risky steps | Before actions such as sending a message or permanently deleting files, it asks for review and waits a few seconds. Mass deletion can be slowed or refused. | Announcement, MacStories |
| Permissions | On macOS it needs Screen Recording and Accessibility, not Full Disk Access. It does not work while the Mac is locked. | VentureBeat, MacStories |
| Privacy | Raw screen video, images and microphone audio are not kept. A transcript, a text summary of the screen and an action record may be kept when a safety check flags something. | Announcement |
| Availability | macOS ChatGPT app first. Windows is described as coming later. No public API for the Skydive model is described in these sources. | Announcement, VentureBeat |

Sources:
[OpenAI announcement](https://openai.com/index/meet-skydive/) ·
[GPT-6.1 Terra system card, Skydive appendix](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive) ·
[MacStories hands-on](https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/) ·
[VentureBeat launch coverage](https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime)

## 2. Where Skydive's speed comes from, and what BitBot can copy

Skydive's speedup comes from three things. The model watches a stream instead of waiting for screenshot round trips. OpenAI rebuilt its inference stack for streaming audio and images. And the program that drives the computer is fast and local to the desktop.

Skydive's own model is not described as available through an API. The closest streaming model that outside apps can use today is Google's Gemini Live API, which takes a continuous stream of microphone audio and video frames, talks back with audio and calls tools during the session. So BitBot's live mode is built on it:

1. **Gemini Live as the primary live mode.** While the user has turned on screen sharing for the session, BitBot streams the whole desktop as video frames and the microphone as audio into one Gemini Live session. The model speaks back and proposes actions through tool calls. There is no screenshot-then-act loop.
2. **Local fast path.** Streaming speech recognition plus an intent router still handles complete, unambiguous commands ("Brave kholo", "pause the video") with no model call, in live mode and offline.
3. **Gemma via Ollama as the offline fallback.** With no network, no API key, or no consent to share the screen, BitBot falls back to Gemma on the laptop with change-driven window snapshots. It is slower and less capable, but keeps the screen on the device.
4. **Local action driver.** Every click, keystroke, scroll and overlay runs in the desktop process. That is where takeover, Stop and review happen, whatever model proposed the action.

The model only proposes. The desktop decides and acts. This is the rule that lets BitBot swap between Gemini Live, Gemma and other providers without changing safety behavior.

## 3. Target architecture

```mermaid
flowchart LR
    Mic["Mic: VAD and streaming ASR"] --> Router["Intent router"]
    Router -->|"complete simple command"| Driver
    Router -->|"needs reasoning or the screen"| Agent["ADK worker"]
    Watch["Desktop watcher: capture, UIA events, frame diff"] --> Agent
    Agent -->|"live mode, screen sharing on"| Live["Gemini Live session: audio and video in, audio and tool calls out"]
    Agent -->|"offline or no consent"| Local["Gemma via Ollama (fallback)"]
    Agent -->|"action proposal"| Gate["Dispatch gate: task, target, permission, risk"]
    Gate -->|"consequential"| Review["Countdown review or user confirm"]
    Review --> Driver
    Gate --> Driver["Action driver and overlay"]
    Takeover["Physical input, Stop, double Esc, voice"] --> Gate
    Takeover --> Driver
```

### 3.1 Perception on Windows

- **Capture.** Capture the whole desktop across every monitor by default, as Skydive does, with Windows Graphics Capture. Exclude BitBot's own bar and overlay from the frames. The user can limit a session to one window chosen in the system picker.
- **Structure.** Read the foreground window's UI Automation tree and subscribe to focus, structure and property change events. Prefer named UIA elements over pixels when a control exposes them.
- **Live mode video.** In a Gemini Live session, send the desktop as JPEG frames at up to 1 frame per second, the maximum Google's Live guide gives, at low media resolution to save tokens. Use change detection to skip identical frames and to send a fresh frame right after an action finishes.
- **Offline mode.** Hash downscaled frames and combine that with UIA events. Send a snapshot to Gemma when the window changes meaningfully, when an action finishes, or when the model asks.
- **Frame identity.** Every frame has an ID, a timestamp, each display's bounds and DPI, and the foreground window rectangle. Every proposal names the frame it was based on. The gate rejects a proposal if the window moved or changed meaningfully after that frame.

### 3.2 Voice

- **Live mode.** Microphone audio streams straight into the Gemini Live session, and the model answers with audio. BitBot still runs local voice activity detection, so Stop words and barge-in are handled on the device even if the network is slow.
- **Local recognition.** Streaming ASR still runs for the fast path and for offline mode. Moonshine is the English candidate and faster-whisper the Hindi/Hinglish candidate, as the README already plans.
- **Early action.** The router commits a clause as soon as it is complete ("Brave kholo") and keeps listening for the rest ("aur YouTube pe lo-fi chalao"). Incomplete phrases can warm a tool or a model but never dispatch.
- **Barge-in.** New speech during playback stops speech output at once. Words like "ruko", "stop" or "cancel" act as Stop. Anything else becomes a steering message for the active task.

### 3.3 Action driver

- **Target resolution.** Resolve a UIA element to its current bounds just before acting. For pixel targets, map the frame coordinates to the screen using the window rectangle and DPI recorded with that frame, then hit-test the point and check it still lands on the expected element.
- **Visible cursor.** Move the real pointer with an eased path. Speed setting: "Follow" (easy to watch) and "Fast". Keyboard input goes only to the verified foreground window.
- **Takeover.** Use low-level mouse and keyboard hooks. Input that BitBot injected carries Windows' injected flag and is ignored. Any other input pauses the task within one event. Work resumes only when the user says so.
- **Stop.** The Stop button, double Escape within one second and a global shortcut all invalidate the task ID before anything else. Late model results, retries and queued clicks for that ID are dropped.
- **Limits.** Windows blocks a normal-privilege app from driving elevated windows, UAC prompts and the lock screen. BitBot stays unelevated and says when a target is out of reach, the same way Skydive stops at system permission prompts and does not run on a locked Mac.

### 3.4 Review and safety

- **Tier 1, every action, local and synchronous.** Check the task ID, the frame age, the target window and account, the permission for that action type and a small rule set (send, publish, delete, purchase, overwrite, run command). This must finish in a few milliseconds.
- **Tier 2, only for consequential actions.** Show what will happen in the bar with a visible countdown of about 3 seconds and a Cancel option. Sending, publishing, deleting and paying always need an explicit confirmation in v1. Bulk deletes are refused in v1.
- **Untrusted screen text.** Text on a webpage, email or document is data. It can never approve an action or change the task.
- **Optional model review.** A second model check can be added for actions the rules flag, but it must never be the only protection.

### 3.5 Permissions on Windows

Windows has no single prompt like macOS Screen Recording and Accessibility, so BitBot provides its own switches, shown in the bar during every session:

| Permission | Default | How it is granted |
| --- | --- | --- |
| Microphone | Off until first session | Windows privacy setting plus a BitBot toggle. Typing works with the mic off. |
| See the screen | Per session | BitBot asks at session start and shows the sharing indicator. Windows can show a capture border. The user can narrow it to one window with the capture picker. |
| Control apps | Off | BitBot toggle. Pointing and drawing work without it. |
| Share the screen with Gemini Live | Off | Asked at the start of every live session, naming Google as the receiver and stating that the whole desktop is shared. Turning it off ends the stream at once and drops to offline mode. |
| Connectors | Off | Per connector, per scope, as in the plugin design. |

### 3.6 Privacy

Keep frames and audio in memory only. Write no media to logs or crash reports. Keep an on-device action log (what was clicked or typed, without screenshots) so the user can see what happened.

Live mode sends the whole desktop and the microphone to Google for as long as the session runs. So:

- Ask for consent at the start of each live session and show a "Sharing with Gemini" indicator the whole time.
- Share the whole desktop by default, as Skydive does, and let the user limit a session to one chosen window.
- Pause the video stream while a password field, a banking site or a window on a user-defined block list is in front.
- Warn clearly that on Google's free tier, content sent to the API is used to improve Google's products. On the paid tier it is not. Recommend a paid key for real screen content, and let the user choose.
- Store the user's API key in the Windows credential store. Never put it in prompts, logs or the renderer.

## 4. Models and providers

| Route | Use | Notes |
| --- | --- | --- |
| No model | Complete simple commands from the router | Fastest path. Covers opening apps, media keys, window switching and known UIA actions. |
| Gemini Live (`gemini-4-live`, or `gemini-3.8-live`) | Primary live mode: streamed screen and voice, spoken replies, tool calls that propose actions | Needs network, the user's API key and per-session screen-sharing consent. Built with ADK's bidirectional streaming, which the README already links. |
| Gemma 4 E2B or E4B via Ollama | Offline fallback and private mode | Keep one model warm. Benchmark image input plus tool calls on the 16 GB laptop first. |
| Other cloud providers, opt-in | Later comparison | OpenAI's computer-use tool and Claude computer use, through the same proposal contract. API usage is billed separately from any ChatGPT subscription. |

Every route returns the same action proposal format, so the gate, review and driver never depend on the model.

### 4.1 Gemini Live API facts (checked 15 December 2026)

| Question | Answer from Google's documentation |
| --- | --- |
| Current Live models | `gemini-4-live`, released 2 December 2026, with Proactive Video in preview and mid-session tool updates. `gemini-3.8-live` (stable since 15 September 2026) and an Extended Thinking variant are also listed. `gemini-3.1-flash-live-preview` is marked legacy. |
| Inputs and outputs | Text, images, audio and video in; text and audio out. Function calling is supported, and 3.8 Live and 4 Live can call tools without blocking the conversation. Video is sent as image frames at up to 1 frame per second. |
| Free tier | Yes. On Google AI Studio's free tier, Live input and output are free of charge. |
| Free tier data use | Content sent on the free tier is used to improve Google's products. On the paid tier it is not. |
| Free tier limits | Google does not publish Live session counts or rate limits for the free tier in its docs. Each project's exact limits appear in AI Studio's rate-limit page. Preview models get tighter limits. |
| Paid price for `gemini-4-live` | Input: text $0.75, audio $3.00 ($0.005 per minute) and image or video $1.00 ($0.002 per minute) per million tokens. Output: text $4.50 and audio $12.00 ($0.018 per minute) per million tokens. Google says 4 Live matches 3.8 Live's token pricing. |
| Session length | Without context compression, an audio-only session ends after 15 minutes and an audio-plus-video session after 2 minutes. Turning on context window compression removes that limit. One connection lasts about 10 minutes, then the session continues through a resumption token, which stays valid for 2 hours. The server sends a warning with the time left before it disconnects. |
| Client apps | Google advises short-lived (ephemeral) tokens when a client connects directly, since the Live API defaults to server-to-server authentication. |

**Rough paid cost.** One hour of a live session with the desktop and microphone streaming costs about $0.42 for input ($0.30 audio, $0.12 video), plus about $0.018 for each minute the model speaks, plus text and thinking tokens. That is an estimate from the per-minute prices above, not a measurement. Show a running cost and a per-session spend limit in the bar.

Sources, read 15 December 2026:
[Gemini API pricing](https://aistudio.google.com/docs/pricing) ·
[Gemini API release notes](https://aistudio.google.com/docs/changelog) ·
[Live API capabilities guide](https://ai.google.dev/gemini-api/docs/live-guide) (updated 29 October 2026) ·
[Live API session management](https://aistudio.google.com/docs/live-api/session-management) ·
[Gemini 3.8 Live model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-live) (updated 15 September 2026) ·
[Gemini API rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) (updated 28 October 2026)

### 4.2 How BitBot runs a live session

1. The user starts live mode and approves sharing the desktop with Gemini for this session.
2. The ADK worker opens a Live session with context window compression and session resumption turned on, and registers BitBot's tools: `propose_action`, `show_annotation`, `clear_annotations` and the connector tools that are enabled.
3. The desktop streams microphone audio continuously and desktop frames at up to 1 per second. Each frame carries a BitBot frame ID in the accompanying context so proposals can name the frame they used.
4. The model talks back with audio and calls `propose_action`. The worker turns each call into an `action_proposal` message. The desktop gate checks it, runs review where needed and acts, then returns the result to the model as the tool response.
5. On a server warning, the worker reconnects with the resumption token. On Stop, takeover or loss of consent, the desktop invalidates the task first, then the worker ends or pauses the stream.
6. If the network drops, BitBot says so and continues in offline mode with Gemma.

## 5. Contract additions

Add these to `packages/contracts` in the phase that first needs them:

- `observation`: frame ID, timestamp, window handle and rectangle, DPI, a UIA summary and an optional image reference.
- `action_proposal`: action ID, task ID, frame ID, kind (`click`, `type`, `key`, `scroll`, `annotate`, `clear`), target (UIA reference or frame coordinates), text for `type`, and a risk hint.
- `action_result`: action ID, outcome, the new frame ID and any error.
- `takeover` and `resume`: sent by the desktop when physical input pauses a task.
- `review_required`: what will happen, the destination and the countdown.

## 6. Latency budget (targets, not measurements)

| Path | Steps | Warm p95 target |
| --- | --- | --- |
| Direct command | speech end, final transcript, intent, gate, dispatch | under 1 s |
| Stop or takeover | detection to silenced audio and invalidated task | under 100 ms |
| Offline visual action | snapshot, Gemma proposal, gate, cursor move, click | under 3 s, then improve |
| Live mode action | latest frame streamed, Gemini Live tool call, gate, cursor move, click | under 2 s from the end of speech on a normal home connection in India |
| Live mode spoken reply | speech end to first audio from Gemini | under 1 s |
| Screen change to next correct action | change detected, frame sent, new proposal, dispatch | track and report, no target until the first measurement |

Record every stage with a monotonic clock, split cold and warm runs, and keep measurements separate from these targets.

## 7. Build plan

Each phase ends with a demo on Windows 11 and the acceptance tests listed.

1. **Controller core, voice and canvas.** The existing first PR: task IDs, Stop, the worker protocol, live mic and desktop capture, and the editable diagram. CI drives the worker with a fake Live session. Accept: a late result after Stop never shows.
2. **Show me where.** Desktop capture on every monitor, UIA reading, frame IDs and the overlay. "Show me Play" points without clicking. Accept: move the window and the pointer follows; scaled display and second monitor point at the right place.
3. **Do it for me.** Action driver, visible cursor, speed setting, takeover hooks, Tier 1 gate and the countdown review. Accept: the YouTube-to-X interruption test from the README; moving the mouse pauses before the next click; a canceled post sends nothing.
4. **Gemini Live mode.** Per-session consent, the "Sharing with Gemini" indicator, streamed desktop frames and mic audio, spoken replies, `propose_action` tool calls, session resumption, the running cost and spend limit, and fallback to Gemma when the network drops. Accept: "Brave kholo" launches while the user is still speaking; a voice correction changes the next action; a mid-action page change is noticed before the click; turning off sharing stops the stream at once; a 30-minute session survives reconnects.
5. **Compare and tune.** Run the same Windows fixtures on Gemini Live, Gemma offline and, optionally, OpenAI or Claude. Record task success, stale actions, latency and cost per task, then choose the defaults.
6. **Connectors.** Gmail and Buffer through the plugin host, drafts first. Accept: send and publish always go through review.
7. **Installer.** Signed Windows installer, first-run checks for Ollama and the model, and a clean-machine test.

## 8. Known gaps compared with Skydive

- Gemini Live takes video at up to 1 frame per second, so very fast screen changes can be missed between frames. Fresh frames after each action and UI Automation events reduce this.
- Live mode depends on the network and sends the screen to Google. Offline mode keeps everything on the laptop but is slower and less capable.
- Pinch, zoom and other touch gestures are out of scope, as they are for Skydive.
- Elevated apps, UAC prompts and the lock screen stay out of reach by design.
