# Skydive-style BitBot on Windows: architecture and build plan

Reviewed 15 December 2026. This plan describes how BitBot can match the interaction model that OpenAI has published for Skydive, using BitBot's own Windows implementation. It is based only on public descriptions of Skydive's behavior. BitBot uses no OpenAI code, text or branding, and nothing here is a measured result.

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

BitBot can copy the first and third directly on Windows. The second is a hosted model service that BitBot cannot run. So BitBot gets its real-time feel from four layers instead of one model:

1. **Local fast path.** Streaming speech recognition plus an intent router handles complete, unambiguous commands ("Brave kholo", "pause the video") with no model call.
2. **Change-driven perception.** The desktop process watches the selected window continuously, but only sends a new frame when something meaningful changed. That keeps the advantage of a live feed without streaming every frame to a model.
3. **Model reasoning.** A warm local Gemma model through Ollama is the default. A cloud model is optional and used only for visual tasks the user allows.
4. **Local action driver.** Every click, keystroke, scroll and overlay runs in the desktop process. That is where takeover, Stop and review happen, whatever model proposed the action.

The model only proposes. The desktop decides and acts. This is the rule that lets BitBot swap models without changing safety behavior.

## 3. Target architecture

```mermaid
flowchart LR
    Mic["Mic: VAD and streaming ASR"] --> Router["Intent router"]
    Router -->|"complete simple command"| Driver
    Router -->|"needs reasoning or the screen"| Agent["ADK worker"]
    Watch["Selected-window watcher: capture, UIA events, frame diff"] --> Agent
    Agent --> Local["Gemma via Ollama (default)"]
    Agent -. "opt-in per session" .-> Cloud["Cloud provider adapter"]
    Agent -->|"action proposal"| Gate["Dispatch gate: task, target, permission, risk"]
    Gate -->|"consequential"| Review["Countdown review or user confirm"]
    Review --> Driver
    Gate --> Driver["Action driver and overlay"]
    Takeover["Physical input, Stop, double Esc, voice"] --> Gate
    Takeover --> Driver
```

### 3.1 Perception on Windows

- **Capture.** Use Windows Graphics Capture with the system picker, so the user chooses the window and Windows records that consent. Capture only that window by default. Full-desktop capture is a separate, explicit setting.
- **Structure.** Read the window's UI Automation tree and subscribe to focus, structure and property change events. Prefer named UIA elements over pixels when a control exposes them.
- **Change detection.** Hash downscaled frames and combine that with UIA events. Send a frame to the model when the window changes meaningfully, when an action finishes, or when the model asks. Cap the rate (start at 2 to 5 frames per second for visual tasks) and measure.
- **Frame identity.** Every frame has an ID, a timestamp, the window rectangle and the monitor DPI. Every proposal names the frame it was based on. The gate rejects a proposal if the window moved or changed meaningfully after that frame.

### 3.2 Voice

- Streaming ASR with voice activity detection runs all the time during a session. Moonshine is the English candidate and faster-whisper the Hindi/Hinglish candidate, as the README already plans.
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
| See a window | Per session | The Windows capture picker. Windows can show a capture border. |
| Control apps | Off | BitBot toggle. Pointing and drawing work without it. |
| Share the screen with a cloud model | Off | Per session, per provider, with the provider named. |
| Connectors | Off | Per connector, per scope, as in the plugin design. |

### 3.6 Privacy

Keep frames and audio in memory only. Write no media to logs or crash reports. Send screen content off the device only after the cloud-sharing switch is on for that session. Keep an on-device action log (what was clicked or typed, without screenshots) so the user can see what happened.

## 4. Models and providers

| Route | Use | Notes |
| --- | --- | --- |
| No model | Complete simple commands from the router | Fastest path. Covers opening apps, media keys, window switching and known UIA actions. |
| Gemma 4 E2B or E4B via Ollama | Default reasoning and visual tasks | Keep one model warm. Benchmark image input plus tool calls on the 16 GB laptop first. |
| Cloud, opt-in | Hard visual tasks when the user allows screen sharing | Candidates: OpenAI's computer-use tool in the Responses API, Claude computer use and Gemini Live. A streaming session that accepts audio and images is the closest match to Skydive. Check current image support and pricing before building it. API usage is billed separately from any ChatGPT subscription. |

Every provider adapter returns the same action proposal format, so the gate, review and driver never depend on the model.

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
| Local visual action | frame, Gemma proposal, gate, cursor move, click | under 3 s, then improve |
| Cloud visual action | frame upload, model, gate, click | under 3 s on a normal home connection in India |
| Screen change to next correct action | change detected, frame sent, new proposal, dispatch | track and report, no target until the first measurement |

Record every stage with a monotonic clock, split cold and warm runs, and keep measurements separate from these targets.

## 7. Build plan

Each phase ends with a demo on Windows 11 and the acceptance tests listed.

1. **Controller core, voice and canvas.** The existing first PR: task IDs, Stop, the worker protocol, push-to-talk and the editable diagram. Accept: a late result after Stop never shows.
2. **Show me where.** Window picker, UIA reading, frame IDs and the overlay. "Show me Play" points without clicking. Accept: move the window and the pointer follows; scaled display and second monitor point at the right place.
3. **Do it for me.** Action driver, visible cursor, speed setting, takeover hooks, Tier 1 gate and the countdown review. Accept: the YouTube-to-X interruption test from the README; moving the mouse pauses before the next click; a canceled post sends nothing.
4. **Live mode.** Always-on streaming ASR, early action on complete clauses, change-driven frames and re-checking during an action. Accept: "Brave kholo" launches while the user is still speaking; a voice correction changes the next action; a mid-action page change is noticed before the click.
5. **Cloud provider, opt-in.** One cloud adapter behind the same proposal contract, with per-session sharing and a spend limit. Accept: the same fixtures on local and cloud, with task success, stale actions, latency and cost per task recorded.
6. **Connectors.** Gmail and Buffer through the plugin host, drafts first. Accept: send and publish always go through review.
7. **Installer.** Signed Windows installer, first-run checks for Ollama and the model, and a clean-machine test.

## 8. Known gaps compared with Skydive

- No single model sees streamed video and hears audio together locally. BitBot approximates that with streaming ASR plus change-driven frames.
- Local models will be slower and less capable at hard visual tasks. The cloud route closes part of that gap, at a cost the user approves.
- Pinch, zoom and other touch gestures are out of scope, as they are for Skydive.
- Elevated apps, UAC prompts and the lock screen stay out of reach by design.
