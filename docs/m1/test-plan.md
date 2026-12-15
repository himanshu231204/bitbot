# M1 test plan

Every M1 PR adds automated tests for what it changes and, if it touches capture, audio, windows or packaging, fills in the Windows checklist below. Results go in the PR description: the exact commands, what ran, on which OS, and what still needs real hardware. Report measured latency separately from targets.

## Automated tests

Run everything from the repository root:

```bash
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
(cd workers/agent && python -m unittest discover -s tests -t .)
npm run typecheck -w @bitbot/desktop
npm test -w @bitbot/desktop
npm run smoke -w @bitbot/desktop
```

On Linux without a display, run the smoke test as `xvfb-run -a npm run smoke -w @bitbot/desktop`. CI runs all of these on Ubuntu and Windows.

| Case                          | What it proves                                                                                                                                                                                                                                                    | Where                                                                                                                                             | Status                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Security settings             | Sandbox, context isolation, CSP, navigation and permission rules                                                                                                                                                                                                  | `apps/desktop/test/security.test.mjs`                                                                                                             | Done                                                    |
| Preload bridge                | Preload only requires `electron`; channel names match                                                                                                                                                                                                             | `apps/desktop/test/bridge.test.mjs`                                                                                                               | Done                                                    |
| App launch                    | The bar loads with its stylesheet, shows the version, Node is not visible to the page, and no CSP violation is logged                                                                                                                                             | `apps/desktop/test/smoke.mjs`                                                                                                                     | Done                                                    |
| Worker bridge                 | Main starts the worker, waits for `ready`, sends a request and gets `complete`; malformed lines, schema failures and desktop-only types are dropped; a crash or `session_failed` ends the session without a restart loop; shutdown kills a worker that ignores it | `apps/desktop/test/worker-bridge.test.mjs`                                                                                                        | Done                                                    |
| Worker round trip in Electron | The bar's preload API starts the Python worker's fake session and receives the M1 diagram                                                                                                                                                                         | `apps/desktop/test/smoke.mjs`                                                                                                                     | Done                                                    |
| Stale results                 | After Stop or a newer request, a late `diagram_proposal`, `speech` or `AUDIO_OUT` from the old task never reaches the renderer or speaker                                                                                                                         | Messages: `worker-bridge.test.mjs` (#9). Audio: `media-client.test.mjs` (#10), `worker-bridge.test.mjs`, `speech.test.mjs` (#13). End to end: #16 | Messages and audio done                                 |
| Speech playback               | PCM16 little-endian speech decodes correctly; a 100 ms jitter buffer preserves order and waits again after an underrun; Stop, a new request, worker `interrupted`, failure and shutdown flush queued audio, and Stop during playback leaves nothing queued        | `apps/desktop/test/speech.test.mjs`, `apps/desktop/test/worker-bridge.test.mjs`, `apps/desktop/test/smoke.mjs`                                    | Automated; hardware Stop-to-silence measurement pending |
| Invalid diagram               | An edge to a missing node is rejected with `tool_result ok:false`, a recoverable error shows, the previous diagram stays                                                                                                                                          | Rejection: `worker-bridge.test.mjs` (#9). Canvas: #15                                                                                             | Rejection done                                          |
| Canvas editing                | Drag a node; its edges stay attached; the edited diagram goes back to main                                                                                                                                                                                        | #15                                                                                                                                               | To do                                                   |
| Media records                 | Records written by the desktop match the worker's format byte for byte; a bad token is refused                                                                                                                                                                    | #10                                                                                                                                               | To do                                                   |
| Mic audio                     | A synthetic 1 kHz tone reaches main as 3,200-byte little-endian chunks at 16 kHz; nothing is sent after Mute; only the bar gets the permission                                                                                                                    | `apps/desktop/test/pcm.test.mjs`, `apps/desktop/test/mic.test.mjs`, `apps/desktop/test/security.test.mjs`, `apps/desktop/test/smoke.mjs`          | Automated                                               |
| Desktop frames                | Mixed-DPI layout, matching frame IDs, one-frame-per-second pacing, duplicate suppression and shutdown                                                                                                                                                             | `apps/desktop/test/desktop-capture.test.mjs`, `apps/desktop/test/worker-bridge.test.mjs`, `apps/desktop/test/media-client.test.mjs`               | Automated                                               |
| Double Esc                    | Two Esc presses within 1 s stop the task; one does nothing                                                                                                                                                                                                        | `apps/desktop/test/smoke.mjs` (#13), `apps/desktop/test/renderer/bar.test.tsx` (#14)                                                              | Done                                                    |
| Transcript                    | User and model transcript lines render, partials replaced in place by their final, dimmed and hidden from screen readers, cleared on new session; region scrolls, newest 50 lines kept                                                                                                                                                    | `apps/desktop/test/renderer/transcript.test.tsx`, `apps/desktop/test/renderer/bar.test.tsx` (#14)                                            | Done                                                    |
| End to end (fake)             | The M1 flow with the fake worker: request → diagram → speech → Stop → new request                                                                                                                                                                                 | #16                                                                                                                                               | To do                                                   |

Tests use synthetic input only: generated PCM tones, generated images, the fixtures in `tests/fixtures`. Never commit real recordings, screenshots of real desktops, or account data.

## Windows manual checklist

Run on Windows 11 with a real mic and speakers. Copy this into the PR and tick what you ran.

For a screen-only check with no Gemini key, set `$env:BITBOT_SESSION = "fake"` and `$env:BITBOT_CAPTURE_FAKE_SCREEN = "1"` in PowerShell, then run `npm start -w @bitbot/desktop`. Use two displays with different scale settings and synthetic screen content. Inspect frame metadata and the JPEG in memory, without saving private media. Record the Windows build, monitor arrangement and scale factors.

```
OS: Windows 11 <version/build>, display scaling <100/150/200%>, monitors <n>
Commit: <sha>

[ ] npm run start -w @bitbot/desktop opens the bar with the BitBot icon in the taskbar and Alt+Tab
[ ] The bar does not appear in a screen capture (Snipping Tool or OBS display capture)
[ ] BitBot captures both displays with correct physical bounds and scale factors, excludes its bar, and writes no frames to disk
[ ] npm run make -w @bitbot/desktop produces a Squirrel installer in apps/desktop/out/make; it installs and starts
[ ] Start session: the consent notice shows once; the sharing indicator stays on while sharing
[ ] English: "Draw the flow from mic to model" → diagram appears, BitBot explains aloud
[ ] Hinglish: "Mic se model tak ka flow draw karo" → same
[ ] Interrupt mid-explanation by speaking → BitBot stops talking within <measured> ms
[ ] Correction: "Ollama ko beech mein rakho" → diagram updates
[ ] Drag a node; edges stay attached
[ ] Stop button and Esc Esc: speech stops, no later diagram or audio from that task
[ ] Mute: the mic level stops, the screen keeps sharing
[ ] Ctrl+M mutes and unmutes, also after clicking a bar button, and never minimizes the bar
[ ] Stop stays enabled while BitBot finishes speaking after a task, and silences it
[ ] Share screen only: the button reads "Mic off" and typing works
[ ] Windows microphone privacy setting off: a clear message appears and typing works
[ ] After the session: no audio, frames or API key in %APPDATA%\BitBot logs or crash dumps

Measured (not targets): first speech after request <ms>, Stop to silence <ms>
```

M1 is done when every row above is ticked on at least one Windows 11 machine, in English and Hinglish, and the automated cases are all "Done".
