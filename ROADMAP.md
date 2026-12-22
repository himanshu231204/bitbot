# BitBot roadmap

Every planned piece of work is a GitHub issue, grouped into seven milestones that follow the [build plan](docs/skydive-parity.md#7-build-plan). Milestones build on each other, so the earliest open one is where help counts most. Issue status lives on GitHub; this page is the map.

New here? Read [CONTRIBUTING.md](CONTRIBUTING.md), then pick a [good first issue](https://github.com/himanshu231204/bitbot/labels/good%20first%20issue) or anything in M1. Comment on an issue before you start, so two people don't build the same thing.

| Label | Meaning |
| --- | --- |
| `area: …` | Part of the repository: desktop, overlay, worker, contracts, integrations, connectors, ci, tests |
| `size: S/M/L` | About a day, a few days, a week or more |
| `needs: windows` | Must be built or checked on a real Windows 11 machine |
| `needs: api key` | Needs your own Gemini or provider account. Never commit or paste keys |
| `needs: design` | Agree the approach in the issue before writing code |

## [M1: Voice and canvas](https://github.com/himanshu231204/bitbot/milestone/1)

Say an idea and get a short spoken explanation plus an editable diagram, with mic and screen live the whole time. This is the [first milestone](docs/design.md#implementation-handoff). The worker and the Electron app's capture, mic, playback, bar and canvas are built; what is left is the real Gemini Live run on Windows, setup, timing and hardware checks. Start with the [M1 contributor docs](docs/m1/README.md): architecture, UI spec, media channel guide and test plan.

| Issue | Area | Size |
| --- | --- | --- |
| [#16](https://github.com/himanshu231204/bitbot/issues/16) Tests: end-to-end milestone tests with the fake worker | tests, desktop | M |
| [#17](https://github.com/himanshu231204/bitbot/issues/17) Desktop: first-run Gemini API key setup in the Windows credential store (needs: design) | desktop | M |
| [#18](https://github.com/himanshu231204/bitbot/issues/18) Worker: first real Gemini Live smoke test (English and Hinglish) (needs: api key, needs: windows) | worker, tests | S |
| [#19](https://github.com/himanshu231204/bitbot/issues/19) Worker: map Gemini's own voice turns to BitBot tasks (needs: design) | worker, contracts | M |
| [#20](https://github.com/himanshu231204/bitbot/issues/20) Worker: test reconnects (GoAway and session resumption) without losing the task | worker | M |
| [#22](https://github.com/himanshu231204/bitbot/issues/22) Measure latency: monotonic timestamps for speech end, first audio, first tool call and Stop | worker, desktop | S |
| [#24](https://github.com/himanshu231204/bitbot/issues/24) Fixtures: add more English and Hinglish diagram requests to the fake session (good first issue) | tests | S |
| [#25](https://github.com/himanshu231204/bitbot/issues/25) Contracts: add a valid and an invalid fixture for each message type that lacks one (good first issue) | contracts | S |
| [#26](https://github.com/himanshu231204/bitbot/issues/26) Worker: test the media channel with an unknown record kind and a truncated record (good first issue) | worker, tests | S |
| [#27](https://github.com/himanshu231204/bitbot/issues/27) Docs: step-by-step Windows 11 setup for new contributors (good first issue, needs: windows) | docs | S |
| [#70](https://github.com/himanshu231204/bitbot/issues/70) Acceptance: verify capture on two physical Windows monitors with mixed DPI (needs: windows) | tests | S |
| [#80](https://github.com/himanshu231204/bitbot/issues/80) Live mode: stream microphone audio and desktop video through one session (needs: windows, needs: api key) | desktop, worker | L |
| [#95](https://github.com/himanshu231204/bitbot/issues/95) Acceptance: Windows hardware checks left by merged M1 PRs (needs: windows) | tests | S |

## [M2: Show me where](https://github.com/himanshu231204/bitbot/milestone/2)

BitBot points at a control on screen without clicking, across monitors and display scaling. For example, asking where the terminal is in VS Code should show a ring and a short label over the Terminal menu. Electron main checks that the target still matches the observation before showing the overlay. Stop clears the guidance.

| Issue | Area | Size |
| --- | --- | --- |
| [#29](https://github.com/himanshu231204/bitbot/issues/29) Contracts: observation, show_annotation and clear_annotations messages | contracts | S |
| [#30](https://github.com/himanshu231204/bitbot/issues/30) Overlay: click-through pointer, ring and labels across monitors and DPI (needs: windows) | overlay, desktop | L |
| [#31](https://github.com/himanshu231204/bitbot/issues/31) Integrations: read the foreground window with Windows UI Automation (needs: windows, needs: design) | integrations | L |
| [#32](https://github.com/himanshu231204/bitbot/issues/32) Worker: show_annotation and clear_annotations tools | worker | M |
| [#33](https://github.com/himanshu231204/bitbot/issues/33) Desktop: reject proposals based on a stale frame | desktop | M |
| [#34](https://github.com/himanshu231204/bitbot/issues/34) Acceptance: "Show me where" on VS Code across monitors and scaling (needs: windows, needs: api key) | tests | S |
| [#81](https://github.com/himanshu231204/bitbot/issues/81) Desktop UI: compact voice bar and in-app guidance for Windows (needs: windows) | desktop, overlay | M |

## [M3: Do it for me](https://github.com/himanshu231204/bitbot/milestone/3)

BitBot clicks and types for the user, with a visible cursor, a dispatch gate, takeover and review before anything consequential.

| Issue | Area | Size |
| --- | --- | --- |
| [#35](https://github.com/himanshu231204/bitbot/issues/35) Contracts: action_proposal, action_result, takeover, resume and review_required | contracts | S |
| [#36](https://github.com/himanshu231204/bitbot/issues/36) Desktop: Tier 1 dispatch gate | desktop | M |
| [#37](https://github.com/himanshu231204/bitbot/issues/37) Integrations: action driver with a visible cursor (needs: windows) | integrations | L |
| [#38](https://github.com/himanshu231204/bitbot/issues/38) Takeover: pause when the user moves the mouse or types (needs: windows, needs: design) | integrations | M |
| [#39](https://github.com/himanshu231204/bitbot/issues/39) Desktop: countdown review for consequential actions | desktop | M |
| [#40](https://github.com/himanshu231204/bitbot/issues/40) Integrations: browser actions with Playwright and an element ring (Brave) (needs: windows) | integrations | L |
| [#41](https://github.com/himanshu231204/bitbot/issues/41) Integrations: narrow PowerShell actions with typed inputs | integrations | M |
| [#42](https://github.com/himanshu231204/bitbot/issues/42) Acceptance: YouTube-to-X interruption test (needs: windows, needs: api key) | tests | M |
| [#78](https://github.com/himanshu231204/bitbot/issues/78) Acceptance: verify a native Windows click end to end | tests | S |
| [#98](https://github.com/himanshu231204/bitbot/issues/98) Takeover: Stop with double Escape and a global shortcut (needs: windows) | desktop | S |
| [#99](https://github.com/himanshu231204/bitbot/issues/99) Desktop: on-device action log without screenshots | desktop | M |

## [M4: Live mode hardening](https://github.com/himanshu231204/bitbot/milestone/4)

Consent, privacy pauses, cost limits and long sessions, so live mode is safe to leave running. It also holds the on-device voice fast path, barge-in and memory.

| Issue | Area | Size |
| --- | --- | --- |
| [#43](https://github.com/himanshu231204/bitbot/issues/43) Live mode: per-session consent and pause sharing | desktop | M |
| [#44](https://github.com/himanshu231204/bitbot/issues/44) Privacy: pause the video stream for password fields and blocked apps (needs: design) | desktop, integrations | M |
| [#45](https://github.com/himanshu231204/bitbot/issues/45) Live mode: running cost estimate and per-session spend limit | desktop, worker | M |
| [#46](https://github.com/himanshu231204/bitbot/issues/46) Acceptance: 30-minute live session survives reconnects (needs: api key) | tests | S |
| [#92](https://github.com/himanshu231204/bitbot/issues/92) Memory: remember tasks and past conversations in a local store (needs: design) | desktop, worker, contracts | L |
| [#96](https://github.com/himanshu231204/bitbot/issues/96) Voice: local fast path for complete simple commands (needs: design) | desktop, worker | L |
| [#97](https://github.com/himanshu231204/bitbot/issues/97) Voice: on-device barge-in and stop words (needs: windows, needs: design) | desktop | M |

## [M5: Connectors](https://github.com/himanshu231204/bitbot/milestone/5)

A plugin host for MCP servers, then Gmail and Buffer, with drafts first and every send through review.

| Issue | Area | Size |
| --- | --- | --- |
| [#47](https://github.com/himanshu231204/bitbot/issues/47) Connectors: plugin host for MCP servers (needs: design) | connectors | L |
| [#48](https://github.com/himanshu231204/bitbot/issues/48) Tests: mock MCP server for rate limits, revoked tokens and retries | connectors, tests | M |
| [#49](https://github.com/himanshu231204/bitbot/issues/49) Connectors: Gmail via the official MCP (read and draft first) (needs: api key) | connectors | M |
| [#50](https://github.com/himanshu231204/bitbot/issues/50) Connectors: Buffer via the official MCP (list and draft first) (needs: api key) | connectors | M |

## [M6: Offline mode and benchmarks](https://github.com/himanshu231204/bitbot/milestone/6)

A local fallback when the network or consent is missing, and numbers to choose the defaults.

| Issue | Area | Size |
| --- | --- | --- |
| [#51](https://github.com/himanshu231204/bitbot/issues/51) Offline mode: Gemma via Ollama as a fallback session (needs: design) | worker | L |
| [#52](https://github.com/himanshu231204/bitbot/issues/52) Benchmarks: compare live and offline routes on the same Windows fixtures | tests | M |

## [M7: Windows installer and release](https://github.com/himanshu231204/bitbot/milestone/7)

A signed installer anyone can run without setting up Python or Node. Releases before it, such as the v0.3.0 developer preview ([#100](https://github.com/himanshu231204/bitbot/issues/100)), run from source.

| Issue | Area | Size |
| --- | --- | --- |
| [#53](https://github.com/himanshu231204/bitbot/issues/53) Release: Windows installer with the worker bundled (needs: windows) | ci, desktop | L |
| [#54](https://github.com/himanshu231204/bitbot/issues/54) Release: sign the installer and executables (needs: design) | ci | M |
| [#55](https://github.com/himanshu231204/bitbot/issues/55) Acceptance: install, update and uninstall on a clean Windows 11 machine (needs: windows) | tests | S |

## Built in 0.5.0, checks left

The code for these is written and tested in CI. An issue stays open until the check beside it is recorded.

| Issues | Still needed |
| --- | --- |
| [#30](https://github.com/himanshu231204/bitbot/issues/30), [#31](https://github.com/himanshu231204/bitbot/issues/31), [#33](https://github.com/himanshu231204/bitbot/issues/33), [#36](https://github.com/himanshu231204/bitbot/issues/36), [#37](https://github.com/himanshu231204/bitbot/issues/37), [#38](https://github.com/himanshu231204/bitbot/issues/38), [#81](https://github.com/himanshu231204/bitbot/issues/81) | Pointing, clicking and takeover on a Windows PC |
| [#43](https://github.com/himanshu231204/bitbot/issues/43), [#44](https://github.com/himanshu231204/bitbot/issues/44) | Privacy pauses with real browsers and apps on Windows |
| [#96](https://github.com/himanshu231204/bitbot/issues/96), [#97](https://github.com/himanshu231204/bitbot/issues/97) | Real speakers, microphone and speech recognition, with measured times |
| [#49](https://github.com/himanshu231204/bitbot/issues/49), [#50](https://github.com/himanshu231204/bitbot/issues/50) | A Gmail and a Buffer test account |
| [#22](https://github.com/himanshu231204/bitbot/issues/22), [#52](https://github.com/himanshu231204/bitbot/issues/52) | Measurements with real models |
| [#53](https://github.com/himanshu231204/bitbot/issues/53), [#54](https://github.com/himanshu231204/bitbot/issues/54) | A clean Windows 11 PC, and a signing account |

## Already done

- v0 streaming message contract with Node and Python validation ([#5](https://github.com/himanshu231204/bitbot/pull/5))
- Python worker on a scripted fake session, dropping late events after Stop ([#5](https://github.com/himanshu231204/bitbot/pull/5))
- Gemini Live adapter through Google ADK and the loopback media channel ([#7](https://github.com/himanshu231204/bitbot/pull/7))
- Contributor setup: license, Code of Conduct, security policy, templates and CI on Ubuntu and Windows ([#6](https://github.com/himanshu231204/bitbot/pull/6))
- Electron app scaffold, worker bridge and media channel client ([#8](https://github.com/himanshu231204/bitbot/issues/8), [#9](https://github.com/himanshu231204/bitbot/issues/9), [#10](https://github.com/himanshu231204/bitbot/issues/10))
- Whole-desktop capture, open-mic capture with mute, and speech playback that stops on Stop ([#11](https://github.com/himanshu231204/bitbot/issues/11), [#12](https://github.com/himanshu231204/bitbot/issues/12), [#13](https://github.com/himanshu231204/bitbot/issues/13)); real-hardware checks remain in [#70](https://github.com/himanshu231204/bitbot/issues/70) and [#95](https://github.com/himanshu231204/bitbot/issues/95)
- The BitBot bar with transcript and the editable diagram canvas ([#14](https://github.com/himanshu231204/bitbot/issues/14), [#15](https://github.com/himanshu231204/bitbot/issues/15))
- Late replies after Stop are kept out of the next task ([#21](https://github.com/himanshu231204/bitbot/issues/21)), and a Windows .ico from the mascot ([#28](https://github.com/himanshu231204/bitbot/issues/28))
- First-run Gemini API key setup in Windows secure storage ([#17](https://github.com/himanshu231204/bitbot/issues/17)) and end-to-end milestone tests with the fake worker ([#16](https://github.com/himanshu231204/bitbot/issues/16))
- Drawing on the desktop: diagrams and the model's marks in click-through overlay windows on Windows
- Guide pointer overlay and the BitBot agent cursor, connected to `show_annotation` behind `BITBOT_DESKTOP_ACTIONS=1` ([#30](https://github.com/himanshu231204/bitbot/issues/30))
- First verified click through the real mouse, behind `BITBOT_DESKTOP_ACTIONS=1` ([#78](https://github.com/himanshu231204/bitbot/issues/78)), and the `open_app` and `edit_file` actions behind actions consent ([#31](https://github.com/himanshu231204/bitbot/issues/31))
- Global Stop shortcut (`Ctrl+Alt+Shift+X`) and Windows double-Escape watch ([#98](https://github.com/himanshu231204/bitbot/issues/98)), plus compact floating bar ([#81](https://github.com/himanshu231204/bitbot/issues/81)) and tag-free dark classic agent cursor
- Semantic Windows UIA controls and bounded Notepad input pilot (`desktop_input`), visual desktop control preview (`desktop_action` with RobotJS + native Windows host), and direct Playwright Core browser tools (`BITBOT_BROWSER_TOOLS=1`, [#40](https://github.com/himanshu231204/bitbot/issues/40) preview)
- Task-bound voice interruptions so delayed `barge_in` events cannot cancel newer requests ([#148](https://github.com/himanshu231204/bitbot/issues/148))
- Memory with an opt-in local store ([#92](https://github.com/himanshu231204/bitbot/issues/92)) and a running cost estimate with a session limit ([#45](https://github.com/himanshu231204/bitbot/issues/45))
- MCP plugin host with retry rules and a mock server ([#47](https://github.com/himanshu231204/bitbot/issues/47), [#48](https://github.com/himanshu231204/bitbot/issues/48))
- Offline Gemma session through Ollama in the worker ([#51](https://github.com/himanshu231204/bitbot/issues/51))

## Changing the roadmap

Open an issue to propose new work, or comment on the [roadmap tracking issue](https://github.com/himanshu231204/bitbot/issues/56). Product decisions live in the [README](README.md); update it in the same PR when a decision changes.
