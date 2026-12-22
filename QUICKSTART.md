# Quickstart

Get BitBot's code running and tested in about five minutes. `npm start -w @bitbot/desktop` opens the compact floating BitBot bar connected to the default offline fake session (no API key needed), with typed requests, transcript, Stop, speech playback, diagram canvas and desktop drawing on Windows. Gemini Live and desktop/browser actions are opt-in previews.

On Windows 11 and want it from a clean machine to a Gemini Live session? Follow the [Windows 11 setup guide](docs/windows-setup.md).

For the full picture (how the pieces fit, Windows notes, API keys, debugging), see [DEVELOPMENT.md](DEVELOPMENT.md).

## 1. Prerequisites

| Tool | Version | Why |
| --- | --- | --- |
| Git | any recent | clone the repo |
| Node.js | 22.16 or newer (CI uses 22) | workspace, Electron Forge and tests |
| npm | comes with Node (10.x with Node 22) | installs the workspace |
| Python | 3.11 or newer (CI uses 3.12) | the worker |

Check them:

```bash
git --version
node --version
python --version   # on Windows you can also use: py --version
```

No API key, GPU or model download is needed for this quickstart.

## 2. Clone and install

```bash
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
npm ci
```

Create a Python virtual environment and install the worker's pinned dependencies.

macOS or Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

Windows (PowerShell):

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

`requirements-live.txt` brings in Google ADK for the Gemini Live adapter. If you only want the offline worker, you can install `requirements-dev.txt` alone; the Gemini Live tests are then skipped.

## 3. Run the tests

These are the same three commands CI runs on Ubuntu and Windows:

```bash
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
cd workers/agent
python -m unittest discover -s tests -t .
```

Expected: `npm test` reports `# fail 0`, and both Python runs end with `OK`.

## 4. Run the worker with the fake Gemini Live session

The worker talks newline-delimited JSON on stdin and stdout. A demo input file sends one Hinglish request, approves the diagram and shuts down. Run it from `workers/agent`.

macOS or Linux:

```bash
cd workers/agent   # skip if you're already there
python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json < ../../tests/fixtures/quickstart/hello.ndjson
```

Windows (PowerShell):

```powershell
cd workers/agent   # skip if you're already there
Get-Content ../../tests/fixtures/quickstart/hello.ndjson | python -m bitbot_worker --session fake --script ../../tests/fixtures/live/diagram-flow.json
```

You should see six JSON lines: `ready`, two `transcript` lines, a `diagram_proposal` (Mic → Gemini Live → Model), a `speech` line and `complete`.

## 5. Try Gemini Live (optional, experimental)

The desktop app uses the demo (fake) session unless you choose another. Start it with `npm start -w @bitbot/desktop`, then choose **Use Gemini Live** in the welcome, or **Gemini Live** under **Session** in the expanded bar. You need your own Gemini API key; never commit it. Setting `BITBOT_SESSION=gemini_live` still works and overrides the bar.

**Dry run** is on at first: BitBot points at what it would click and changes nothing. Turn it off in the expanded bar when you want it to act.

The bar asks for your Gemini API key. BitBot encrypts it with Windows secure storage (DPAPI, tied to your Windows account), keeps it only in Electron main, and hands it only to the Gemini Live worker through its environment. BitBot refuses to save or read the key if OS-backed encryption is unavailable (including Linux's insecure fallback). The default fake worker receives neither API-key environment variable. Use **Replace API key** in the bar to change or remove it. For scripts and CI you can still set `GEMINI_API_KEY` in your shell; a saved key wins over it.

This path has not yet been verified end to end on Windows hardware (#18), so expect rough edges.

The bar shows a running cost estimate from the token counts Gemini Live reports. Its reference rates are for Gemini 2.5 Flash Live native audio, not verified for BitBot's default model, and apply one rate per input/output count regardless of modality. See [`apps/desktop/shared/pricing.ts`](apps/desktop/shared/pricing.ts) for the rates and reference date. Confirm the actual charges on your Google billing page.

To ask BitBot to end a live session when its **reported-usage estimate** reaches an amount, set a positive, finite dollar limit before starting the app (unset means no limit):

```powershell
$env:BITBOT_SESSION_LIMIT_USD = "2.50"
```

Invalid values prevent a paid session from starting; fake sessions ignore this setting. If a task completes without a new usage report since the previous completion, the session estimate is marked unavailable even if reports later resume. Received counts still contribute to the estimate-based stop. This is not a hard billing cap: metadata can be delayed or missing, and the provider's actual rates or token accounting may differ. Verify the pinned ADK/model's usage metadata, including across reconnects, and actual prices in a real live session before relying on this estimate.

## 6. Next steps

- Read [DEVELOPMENT.md](DEVELOPMENT.md) for the architecture, the Gemini Live setup and troubleshooting.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Look for issues labelled `good first issue`.

> **Tested on:** Linux (Node 22.23, npm 10.9, Python 3.13), from a fresh clone, on 15 December 2026. The Windows PowerShell commands follow the same steps but have not been run by hand yet; CI runs the tests on `windows-latest`.
