# Windows 11 setup guide

A step-by-step guide to running BitBot from source on Windows 11, from a clean machine to a first Gemini Live session. It is written for new contributors and for anyone trying the v0.4.0 developer preview.

> **Needs a person to verify on Windows 11.** This guide was written from the repository's code and docs on Linux. The commands have not been run by hand on a Windows 11 machine yet (CI runs the tests on `windows-latest`). If a step differs on your machine, fix this page in the same PR. Tracked in [#27](https://github.com/himanshu231204/bitbot/issues/27); the Gemini Live path is still unverified on real hardware ([#18](https://github.com/himanshu231204/bitbot/issues/18)).

If you only want the tests, [QUICKSTART.md](../QUICKSTART.md) is shorter. For the architecture and debugging tips, see [DEVELOPMENT.md](../DEVELOPMENT.md).

## 1. Install the prerequisites

| Tool    | Version                      | Install                                                                                                              |
| ------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Git     | any recent                   | `winget install --id Git.Git -e`                                                                                     |
| Node.js | 22.16 or newer (22 LTS)      | `winget install --id OpenJS.NodeJS.LTS -e`                                                                           |
| Python  | 3.11 or newer (CI uses 3.12) | `winget install --id Python.Python.3.12 -e`, or the installer from python.org with **Add python.exe to PATH** ticked |

`winget` ships with Windows 11. If you prefer installers, download them from git-scm.com, nodejs.org and python.org instead.

Open a **new** PowerShell window after installing, so the updated `PATH` is picked up, and check the versions:

```powershell
git --version
node --version     # v22.16.0 or newer
npm --version
python --version   # 3.11 or newer; "py -3.12 --version" also works
```

If `python` opens the Microsoft Store instead of printing a version, turn off the Python entries under Settings > Apps > Advanced app settings > App execution aliases, or use the `py` launcher in every command below.

## 2. Clone the repository

```powershell
git clone https://github.com/himanshu231204/bitbot.git
cd bitbot
```

## 3. Create the Python virtual environment

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
```

Your prompt shows `(.venv)` once it is active. Each new terminal needs `.venv\Scripts\Activate.ps1` again. If PowerShell refuses to run it, see [PowerShell blocks Activate.ps1](#powershell-blocks-activateps1) below.

`requirements-live.txt` installs Google ADK, which Gemini Live needs. `requirements-dev.txt` is for the tests.

## 4. Install the Node dependencies

From the repository root:

```powershell
npm ci
```

This installs the workspace (`apps/*` and `packages/*`), including Electron. The first run downloads the Electron binary, so it can take a few minutes.

## 5. Check that everything works

These are the same three commands CI runs on Windows:

```powershell
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
cd workers/agent
python -m unittest discover -s tests -t .
cd ../..
```

Expected: `npm test` reports `# fail 0`, and both Python runs end with `OK`.

To run the desktop app with the built-in fake session, which needs no API key:

```powershell
npm start -w @bitbot/desktop
```

The BitBot bar opens. Start a session and type a request such as "Mic se model tak ka flow draw karo". A scripted answer draws a three-box diagram.

## 6. Set your Gemini API key

Gemini Live needs your own key from [Google AI Studio](https://aistudio.google.com/).

**Recommended: let the app store it.** Start Gemini Live as described in section 7. If no key is saved, the bar shows a form: paste the key and save. BitBot encrypts it with Windows secure storage (DPAPI, tied to your Windows account), keeps it only in the Electron main process, and passes it only to the Gemini Live worker. The encrypted file is `gemini-key.bin` in `%APPDATA%\BitBot`; it is not readable text, and it does not appear in Windows Credential Manager. If Windows secure storage is not available, BitBot refuses to save the key rather than store it as plain text. To change or delete the key, use **Replace API key** in the bar (it has a **Remove saved key** button). If Google rejects the key, the session ends with a hint to do the same.

**For developers: environment variables.** To run the worker alone, or from scripts and CI, set `GEMINI_API_KEY` or `GOOGLE_API_KEY` in the environment instead. Set **one** of them, not both. In the desktop app a saved key takes precedence over the environment, and the fake session never receives either variable. Never put the key in a file inside the repository that is not git-ignored, in a commit, a screenshot or a log.

On the free tier, Google may use what you send, including screen frames and audio, to improve its products. Do not test with private screens.

The sections below are only for the environment-variable method. Set the key in the same terminal you run the worker or app from.

### PowerShell (optional environment method, current window only)

This prompts for the key, so it stays out of your command history and the screen:

```powershell
$secure = Read-Host "Gemini API key" -AsSecureString
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new("", $secure).Password
```

The key disappears when you close the window. To check that it is set without printing it:

```powershell
if ($env:GEMINI_API_KEY) { "key is set" } else { "key is missing" }
```

### cmd.exe (current window only)

```bat
set GEMINI_API_KEY=your-key-here
```

Do not wrap the value in quotes and do not leave a space before or after the `=`: cmd keeps them as part of the value. Typing the key puts it in that window's scrollback, so close the window when you are done.

### Keeping the key between sessions

For the desktop app, save the key in the bar (see above) rather than persisting it in the environment. `setx GEMINI_API_KEY "your-key-here"` also works, and only terminals opened **afterwards** see it, but it lands in your command history and is readable by every program you run. Prefer the bar or the per-window methods above.

### Using a `.env` file

[`.env.example`](../.env.example) lists the variables. `.env` is git-ignored, but the worker does **not** read it on its own, so load it into the window first:

```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.+)$') { Set-Item "env:$($Matches[1])" $Matches[2] }
}
```

Watch out for how the file is written. In Windows PowerShell 5.1, which is what Windows 11 starts with, the redirect operator writes **UTF-16**:

```powershell
"GEMINI_API_KEY=abc" > .env                        # UTF-16 in PowerShell 5.1: do not do this
"GEMINI_API_KEY=abc" | Set-Content .env -Encoding utf8   # use this, or edit the file in Notepad or VS Code
```

A UTF-16 file shows up as garbage or "invalid" to Python, Node and most other tools. PowerShell 7 writes UTF-8 and is not affected. Notepad on Windows 11 saves UTF-8 by default. If a value looks right but the key is rejected, check the file's encoding first.

## 7. Run BitBot with Gemini Live

With your virtual environment active, run the following (use the same terminal if you chose the environment-variable method):

```powershell
$env:BITBOT_SESSION = "gemini_live"
npm start -w @bitbot/desktop
```

In cmd.exe:

```bat
set BITBOT_SESSION=gemini_live
npm start -w @bitbot/desktop
```

`BITBOT_SESSION` overrides the session chosen in the bar. Without it, choose **Gemini Live** in the welcome or under **Session**. The app starts the Python worker itself, so activate the virtual environment in this window first. If the worker should use a different Python, set `BITBOT_PYTHON` to its full path, for example `$env:BITBOT_PYTHON = "$PWD\.venv\Scripts\python.exe"`.

Other settings main reads: `BITBOT_WORKER_DIR` (folder that holds `bitbot_worker`, default `workers/agent`), `BITBOT_FAKE_SCRIPT` (script for the fake session), `BITBOT_DESKTOP_DRAW` (`0` uses the bar canvas instead of desktop overlays), and opt-in preview flags `BITBOT_DESKTOP_ACTIONS=1`, `BITBOT_GENERAL_DESKTOP=1` and `BITBOT_BROWSER_TOOLS=1`. See [DEVELOPMENT.md](../DEVELOPMENT.md#api-keys-and-environment-variables).

To try the worker alone, without Electron:

```powershell
cd workers/agent
python -m bitbot_worker --session gemini_live
```

With no key it prints one `session_failed` line, "no Gemini API key", and exits.

## 8. Microphone and screen permissions

- **Microphone.** Windows must allow desktop apps to use the microphone: Settings > Privacy & security > Microphone, turn on **Microphone access** and **Let desktop apps access your microphone**. If it is blocked, the bar says so and you can keep typing. Turn the setting on and start a new session. If the bar says no microphone was found, plug one in and set it as the default input under Settings > System > Sound > Input.
- **Screen.** Windows does not ask for screen-capture permission for desktop apps like this one. BitBot asks inside its own bar before it shares the screen, and you can pause or stop sharing there. BitBot hides its own window from the capture.
- **Several monitors.** Capture across two monitors has only been checked with simulated displays ([#70](https://github.com/himanshu231204/bitbot/issues/70)). If you have a second display, say so in your report.
- **Speakers.** Check that the default output device in Settings > System > Sound works. Audio playback of Gemini's voice is part of what still needs a real-hardware check.

## Troubleshooting

### PowerShell blocks Activate.ps1

The error says "running scripts is disabled on this system". Allow local scripts for your user once, then open a new window:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

This changes only your account. In cmd.exe you can use `.venv\Scripts\activate.bat` instead and skip the policy entirely.

### `python` or `py` is not found

Reinstall Python with **Add python.exe to PATH** ticked, or use `py -3.12 -m venv .venv` to create the environment. Open a new terminal afterwards. Activate the environment and run `python` from it (or use `.venv\Scripts\python.exe` directly); an explicit `py -3.12` may bypass the environment.

### `npm ci` fails

- Run it from the repository root, where `package-lock.json` is.
- Check `node --version`. Versions below 22.16 are unsupported and can produce an engine warning or an error.
- On "EPERM" or "EBUSY" errors, close editors or antivirus scans that hold files in `node_modules`, delete the `node_modules` folder and run `npm ci` again.

### `No module named bitbot_worker`

Run worker commands from `workers/agent`, not the repository root.

### The app opens but there is no Gemini

1. Is **Gemini Live** chosen under **Session** in the bar, or `BITBOT_SESSION` set to `gemini_live` in **this** window?
2. Did the bar ask for a key, and did you save one? Use **Replace API key** to enter it again if Google rejected it. If you use an environment variable instead, use the safe conditional check in section 6 without printing the key. A key set in another window is not visible here.
3. Is the virtual environment active, with `requirements-live.txt` installed? Without it the worker reports "needs requirements-live.txt installed".
4. Did the key come from a UTF-16 `.env` file? See [Using a `.env` file](#using-a-env-file).

### Windows Defender or a firewall prompt

The worker connects out to Google's API. Allow it if Windows asks. Its media channel to the app is a loopback connection that stays on your machine.

### "13 tests skipped"

That means `requirements-live.txt` is not installed in the active environment. It is fine for offline work, but install it for Gemini Live.

## What to report

Please say what you ran, on which Windows build (Settings > System > About), and which hardware checks you did: microphone, speaker, screen sharing, a second monitor, DPI scaling. For the key store, also check that `gemini-key.bin` in `%APPDATA%\BitBot` is not readable text and survives a restart. That is the evidence [#18](https://github.com/himanshu231204/bitbot/issues/18) still needs.
