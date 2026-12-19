# tests/e2e

Exercise the packaged interaction across the renderer, main and worker. The milestone cases live in
[`apps/desktop/test/e2e`](../../apps/desktop/test/e2e/milestone.e2e.mjs): they launch the built
desktop app with Playwright (`playwright-core`, no browser download) and the Python worker's fake
session, and drive the bar like a person would.

```bash
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
npm run e2e -w @bitbot/desktop                 # Windows, macOS, or Linux with a display
xvfb-run -a npm run e2e -w @bitbot/desktop     # headless Linux
```

CI runs it on Linux and Windows. Scripts: `tests/fixtures/live/diagram-flow.json` (diagram and
invalid edge) and `tests/fixtures/live/e2e-stale.json` (Stop and late results). The app starts with
`BITBOT_DESKTOP_DRAW=0`, so diagrams open in the bar's editable canvas on every system; on Windows the
default draws them on the desktop instead, where they can't be edited. Record separate
Windows smoke results for real microphone, speaker, cursor and Gemini Live.
