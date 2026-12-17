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

Say an idea and get a short spoken explanation plus an editable diagram, with mic and screen live the whole time. This is the [first milestone](docs/design.md#implementation-handoff). The worker side is mostly done; the Electron app is the main gap. Start with the [M1 contributor docs](docs/m1/README.md): architecture, UI spec, media channel guide and test plan.

| Issue | Area | Size |
| --- | --- | --- |
| [#8](https://github.com/himanshu231204/bitbot/issues/8) Desktop: scaffold the Electron + TypeScript app with Electron Forge | desktop, ci | M |
| [#9](https://github.com/himanshu231204/bitbot/issues/9) Desktop: run the worker and bridge its NDJSON messages through Electron main | desktop, contracts | M |
| [#10](https://github.com/himanshu231204/bitbot/issues/10) Desktop: media channel client for frames, mic audio and speech playback | desktop | M |
| [#11](https://github.com/himanshu231204/bitbot/issues/11) Desktop: whole-desktop capture at up to 1 frame per second (needs: windows) | desktop | M |
| [#12](https://github.com/himanshu231204/bitbot/issues/12) Desktop: open-mic capture at 16 kHz with mute (needs: windows) | desktop | M |
| [#13](https://github.com/himanshu231204/bitbot/issues/13) Desktop: stream speech playback and silence it within 100 ms on Stop (needs: windows) | desktop | S |
| [#14](https://github.com/himanshu231204/bitbot/issues/14) Desktop: the BitBot bar (start session, sharing indicator, mute, Stop, typed input, transcript) | desktop | M |
| [#15](https://github.com/himanshu231204/bitbot/issues/15) Desktop: editable diagram canvas for diagram_proposal | desktop | M |
| [#16](https://github.com/himanshu231204/bitbot/issues/16) Tests: end-to-end milestone tests with the fake worker | tests, desktop | M |
| [#17](https://github.com/himanshu231204/bitbot/issues/17) Desktop: first-run Gemini API key setup in the Windows credential store (needs: design) | desktop | M |
| [#18](https://github.com/himanshu231204/bitbot/issues/18) Worker: first real Gemini Live smoke test (English and Hinglish) (needs: api key, needs: windows) | worker, tests | S |
| [#19](https://github.com/himanshu231204/bitbot/issues/19) Worker: map Gemini's own voice turns to BitBot tasks (needs: design) | worker, contracts | M |
| [#20](https://github.com/himanshu231204/bitbot/issues/20) Worker: test reconnects (GoAway and session resumption) without losing the task | worker | M |
| [#21](https://github.com/himanshu231204/bitbot/issues/21) Worker: a reply already in progress can be labelled with the next task after Stop (needs: design) | worker | M |
| [#22](https://github.com/himanshu231204/bitbot/issues/22) Measure latency: monotonic timestamps for speech end, first audio, first tool call and Stop | worker, desktop | S |
| [#24](https://github.com/himanshu231204/bitbot/issues/24) Fixtures: add more English and Hinglish diagram requests to the fake session (good first issue) | tests | S |
| [#25](https://github.com/himanshu231204/bitbot/issues/25) Contracts: add a valid and an invalid fixture for each message type that lacks one (good first issue) | contracts | S |
| [#26](https://github.com/himanshu231204/bitbot/issues/26) Worker: test the media channel with an unknown record kind and a truncated record (good first issue) | worker, tests | S |
| [#27](https://github.com/himanshu231204/bitbot/issues/27) Docs: step-by-step Windows 11 setup for new contributors (good first issue, needs: windows) | docs | S |
| [#28](https://github.com/himanshu231204/bitbot/issues/28) Assets: make a Windows .ico from the BitBot mascot (good first issue) | desktop | S |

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

## [M4: Live mode hardening](https://github.com/himanshu231204/bitbot/milestone/4)

Consent, privacy pauses, cost limits and long sessions, so live mode is safe to leave running.

| Issue | Area | Size |
| --- | --- | --- |
| [#43](https://github.com/himanshu231204/bitbot/issues/43) Live mode: per-session consent and pause sharing | desktop | M |
| [#44](https://github.com/himanshu231204/bitbot/issues/44) Privacy: pause the video stream for password fields and blocked apps (needs: design) | desktop, integrations | M |
| [#45](https://github.com/himanshu231204/bitbot/issues/45) Live mode: running cost estimate and per-session spend limit | desktop, worker | M |
| [#46](https://github.com/himanshu231204/bitbot/issues/46) Acceptance: 30-minute live session survives reconnects (needs: api key) | tests | S |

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

A signed installer anyone can run without setting up Python or Node.

| Issue | Area | Size |
| --- | --- | --- |
| [#53](https://github.com/himanshu231204/bitbot/issues/53) Release: Windows installer with the worker bundled (needs: windows) | ci, desktop | L |
| [#54](https://github.com/himanshu231204/bitbot/issues/54) Release: sign the installer and executables (needs: design) | ci | M |
| [#55](https://github.com/himanshu231204/bitbot/issues/55) Acceptance: install, update and uninstall on a clean Windows 11 machine (needs: windows) | tests | S |

## Already done

- v0 streaming message contract with Node and Python validation ([#5](https://github.com/himanshu231204/bitbot/pull/5))
- Python worker on a scripted fake session, dropping late events after Stop ([#5](https://github.com/himanshu231204/bitbot/pull/5))
- Gemini Live adapter through Google ADK and the loopback media channel ([#7](https://github.com/himanshu231204/bitbot/pull/7))
- Contributor setup: license, Code of Conduct, security policy, templates and CI on Ubuntu and Windows ([#6](https://github.com/himanshu231204/bitbot/pull/6))

## Changing the roadmap

Open an issue to propose new work, or comment on the [roadmap tracking issue](https://github.com/himanshu231204/bitbot/issues/56). Product decisions live in the [README](README.md); update it in the same PR when a decision changes.
