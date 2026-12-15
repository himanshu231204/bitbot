# Mic Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream the default microphone into the live session as 16 kHz PCM, with per-session consent and a Mute button (#12).

**Architecture:** The renderer captures with a 16 kHz `AudioContext` and an AudioWorklet and sends 3,200-byte chunks over the preload bridge. Main owns consent, mic state and the gate in front of `MediaClient.sendAudio()`. Pure modules hold the rules so `node:test` can drive them.

**Tech Stack:** Electron 45, TypeScript 7, React 19, Vite 8, `node:test`.

**Spec:** `superpowers/specs/2026-12-16-mic-capture-design.md`

## Global Constraints

- Audio: 16 kHz, mono, 16-bit signed little-endian, 1,600 samples (3,200 bytes) per chunk.
- When muted, send nothing. No silence.
- Audio stays in memory. Never log it or write it to disk.
- Only audio permission, only for the bar's own page, only in a session with mic consent.
- No new dependencies.
- Tests first. All commands run from the repository root.
- Commits use Conventional Commits and end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## File Structure

| File | Responsibility |
| --- | --- |
| `apps/desktop/shared/pcm.ts` (new) | Float samples to PCM chunks |
| `apps/desktop/shared/sharing.ts` (new) | Text of the sharing line |
| `apps/desktop/shared/ipc.ts` | Mic types and channels |
| `apps/desktop/main/mic.ts` (new) | Mic state and chunk gate |
| `apps/desktop/main/consent.ts` (new) | Which dialog to show and what each button means |
| `apps/desktop/main/security.ts` | Permission rule |
| `apps/desktop/main/main.ts` | Wiring |
| `apps/desktop/preload/preload.ts` | Bridge |
| `apps/desktop/renderer/src/mic/{worklet,capture}.ts` (new) | Capture |
| `apps/desktop/renderer/src/Bar.tsx` | Mute button and lines |
| `apps/desktop/test/smoke.mjs` | End-to-end check with a tone |

---

### Task 1: Check the worklet loads, then the PCM chunker

**Files:**
- Create: `apps/desktop/shared/pcm.ts`, `apps/desktop/test/pcm.test.mjs`

**Interfaces:**
- Produces: `MIC_SAMPLE_RATE = 16000`, `CHUNK_SAMPLES = 1600`, `CHUNK_BYTES = 3200`, `class PcmChunker { push(samples: Float32Array): ArrayBuffer[] }`

- [ ] **Step 1: Throwaway check that a worklet loads from `file://` under the CSP**

Create `apps/desktop/renderer/src/probe.ts`:

```ts
registerProcessor("probe", class extends AudioWorkletProcessor {
  process() {
    return false;
  }
});
```

Append to `apps/desktop/renderer/src/main.tsx`:

```ts
import probeUrl from "./probe.ts?worker&url";
void new AudioContext({ sampleRate: 16000 }).audioWorklet.addModule(probeUrl).then(
  () => console.log("PROBE ok", probeUrl),
  (err: unknown) => console.log("PROBE failed", String(err)),
);
```

Run (PowerShell): `npm run build -w @bitbot/desktop; $env:ELECTRON_ENABLE_LOGGING="1"; npx electron apps/desktop`
Expected: `PROBE ok` in the output. Close the window.
If it says `PROBE failed`, stop and report: loading the worklet needs a design change.

- [ ] **Step 2: Remove the probe**

Run: `git checkout -- apps/desktop/renderer/src/main.tsx; Remove-Item apps/desktop/renderer/src/probe.ts`

- [ ] **Step 3: Write the failing test** (`apps/desktop/test/pcm.test.mjs`)

```js
// Float samples from the audio thread to 16-bit little-endian chunks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { PcmChunker, MIC_SAMPLE_RATE, CHUNK_SAMPLES, CHUNK_BYTES } = require(
  join(app, "dist/shared/pcm.js"),
);

const tone = (hz, samples) =>
  Float32Array.from({ length: samples }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / MIC_SAMPLE_RATE),
  );

test("chunks are 100 ms of 16 kHz 16-bit mono", () => {
  assert.equal(MIC_SAMPLE_RATE, 16000);
  assert.equal(CHUNK_SAMPLES, 1600);
  assert.equal(CHUNK_BYTES, 3200);
});

test("a synthetic tone comes out as little-endian chunks across render quanta", () => {
  const input = tone(1000, 4000);
  const chunker = new PcmChunker();
  const chunks = [];
  // The audio thread delivers 128 samples at a time.
  for (let i = 0; i < input.length; i += 128) chunks.push(...chunker.push(input.subarray(i, i + 128)));
  assert.equal(chunks.length, 2);
  const out = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  assert.equal(out.length, 2 * CHUNK_BYTES);
  for (let i = 0; i < 3200; i++) {
    const s = input[i];
    assert.ok(Math.abs(out.readInt16LE(i * 2) - s * (s < 0 ? 32768 : 32767)) <= 1, `sample ${i}`);
  }
});

test("values outside the range are clamped and NaN is silence", () => {
  const input = new Float32Array(CHUNK_SAMPLES);
  input.set([2, -2, Number.NaN, 1, -1]);
  const [chunk] = new PcmChunker().push(input);
  const out = Buffer.from(chunk);
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => out.readInt16LE(i * 2)),
    [32767, -32768, 0, 32767, -32768],
  );
});
```

- [ ] **Step 4: Run it and see it fail**

Run: `npm test -w @bitbot/desktop`
Expected: FAIL, `Cannot find module ... dist/shared/pcm.js`

- [ ] **Step 5: Implement** (`apps/desktop/shared/pcm.ts`)

```ts
/**
 * Float samples from the audio thread to the media channel's mic format:
 * 16-bit signed little-endian mono PCM at 16 kHz, in 100 ms chunks.
 * No Electron or DOM here, so node:test can drive it.
 */

export const MIC_SAMPLE_RATE = 16000;
export const CHUNK_SAMPLES = 1600;
export const CHUNK_BYTES = CHUNK_SAMPLES * 2;

export class PcmChunker {
  private chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
  private filled = 0;

  /** Add samples and return every chunk now full. */
  push(samples: Float32Array): ArrayBuffer[] {
    const full: ArrayBuffer[] = [];
    for (const sample of samples) {
      const s = Number.isNaN(sample) ? 0 : Math.max(-1, Math.min(1, sample));
      this.chunk.setInt16(this.filled * 2, Math.round(s * (s < 0 ? 32768 : 32767)), true);
      if (++this.filled === CHUNK_SAMPLES) {
        full.push(this.chunk.buffer as ArrayBuffer);
        this.chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
        this.filled = 0;
      }
    }
    return full;
  }
}
```

- [ ] **Step 6: Run it and see it pass**

Run: `npm test -w @bitbot/desktop`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/shared/pcm.ts apps/desktop/test/pcm.test.mjs
git commit -m "feat(desktop): cut mic samples into 16 kHz PCM chunks"
```

---

### Task 2: Mic state, consent and permission rules

**Files:**
- Create: `apps/desktop/main/mic.ts`, `apps/desktop/main/consent.ts`, `apps/desktop/test/mic.test.mjs`
- Modify: `apps/desktop/main/security.ts`, `apps/desktop/shared/ipc.ts`, `apps/desktop/test/security.test.mjs`

**Interfaces:**
- Consumes: `CHUNK_BYTES` from `shared/pcm.ts`
- Produces:
  - `type MicState = "off" | "live" | "muted"`, `type MicDestination = "gemini" | "local"`, `interface MicStatus { state: MicState; to: MicDestination }`, `type MicFailure = "blocked" | "missing" | "ended"`
  - `class MicSession(changed: (state: MicState) => void)` with `state`, `allowed`, `begin(consented: boolean)`, `connect(send: (pcm: Buffer) => boolean)`, `disconnect()`, `setMuted(muted: boolean)`, `accept(chunk: unknown): boolean`, `fail()`
  - `consentPrompt(screen: ScreenSharing, gemini: boolean): ConsentPrompt | null`
  - `allowsPermission(request: PermissionRequest): boolean`

- [ ] **Step 1: Add the types** to `apps/desktop/shared/ipc.ts`, after `ScreenSharing`:

```ts
export type MicState = "off" | "live" | "muted";
export type MicDestination = "gemini" | "local";
/** Mic state and where its audio goes. */
export interface MicStatus {
  state: MicState;
  to: MicDestination;
}
export type MicFailure = "blocked" | "missing" | "ended";
```

and add `"mic_unavailable"` to `BridgeError["code"]`.

- [ ] **Step 2: Write the failing tests** (`apps/desktop/test/mic.test.mjs`)

```js
// Main's mic rules: what gets through to the worker, and what the dialog asks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { MicSession } = require(join(app, "dist/main/mic.js"));
const { consentPrompt } = require(join(app, "dist/main/consent.js"));

const chunk = () => new ArrayBuffer(3200);

function session(consented = true) {
  const sent = [];
  const states = [];
  const mic = new MicSession((s) => states.push(s));
  mic.begin(consented);
  mic.connect((pcm) => (sent.push(pcm), true));
  return { mic, sent, states };
}

test("chunks reach the channel while the mic is live", () => {
  const { mic, sent, states } = session();
  assert.equal(mic.accept(chunk()), true);
  assert.equal(mic.accept(new Uint8Array(3200)), true);
  assert.deepEqual(sent.map((b) => b.length), [3200, 3200]);
  assert.deepEqual(states, ["live"]);
});

test("nothing is sent from the first chunk after mute", () => {
  const { mic, sent } = session();
  mic.setMuted(true);
  assert.equal(mic.accept(chunk()), false);
  assert.equal(sent.length, 0);
  mic.setMuted(false);
  assert.equal(mic.accept(chunk()), true);
});

test("only 3200-byte binary chunks pass", () => {
  const { mic, sent } = session();
  for (const bad of [new ArrayBuffer(3198), new ArrayBuffer(6400), "x".repeat(3200), null, 3200])
    assert.equal(mic.accept(bad), false);
  assert.equal(sent.length, 0);
});

test("without consent, a channel, or after a failure, the mic is off", () => {
  const declined = session(false);
  assert.equal(declined.mic.state, "off");
  assert.equal(declined.mic.allowed, false);
  assert.equal(declined.mic.accept(chunk()), false);

  const ended = session();
  ended.mic.disconnect();
  assert.equal(ended.mic.allowed, false);
  assert.equal(ended.mic.accept(chunk()), false);
  assert.deepEqual(ended.states, ["live", "off"]);

  const failed = session();
  failed.mic.fail();
  assert.equal(failed.mic.state, "off");
  assert.equal(failed.mic.allowed, false);
});

test("a new session starts unmuted", () => {
  const { mic } = session();
  mic.setMuted(true);
  mic.disconnect();
  mic.begin(true);
  mic.connect(() => true);
  assert.equal(mic.state, "live");
});

test("the dialog offers screen with and without mic", () => {
  const prompt = consentPrompt("gemini", true);
  assert.deepEqual(prompt.buttons, ["Cancel", "Share screen only", "Share screen and mic"]);
  assert.deepEqual(prompt.choices, [
    null,
    { screen: true, mic: false },
    { screen: true, mic: true },
  ]);
  assert.match(prompt.detail, /Google/);
  assert.match(prompt.detail, /billed/);
  assert.doesNotMatch(consentPrompt("local", false).detail, /Google/);
});

test("Gemini without screen sharing asks about the mic; the fake worker does not", () => {
  const prompt = consentPrompt(null, true);
  assert.deepEqual(prompt.buttons, ["Cancel", "No mic", "Use mic"]);
  assert.deepEqual(prompt.choices, [
    null,
    { screen: false, mic: false },
    { screen: false, mic: true },
  ]);
  assert.equal(consentPrompt(null, false), null);
});
```

Append to `apps/desktop/test/security.test.mjs`:

```js
test("only the bar's own page gets the mic, and only in a mic session", () => {
  const page = "file:///C:/BitBot/dist/renderer/index.html";
  const ok = {
    permission: "media",
    mediaTypes: ["audio"],
    fromBar: true,
    url: page,
    pageUrl: page,
    micAllowed: true,
  };
  assert.equal(security.allowsPermission(ok), true);
  for (const change of [
    { permission: "display-capture" },
    { mediaTypes: ["video"] },
    { mediaTypes: ["audio", "video"] },
    { mediaTypes: [] },
    { fromBar: false },
    { url: "https://example.com/" },
    { micAllowed: false },
  ])
    assert.equal(security.allowsPermission({ ...ok, ...change }), false, JSON.stringify(change));
});
```

- [ ] **Step 3: Run and see them fail**

Run: `npm test -w @bitbot/desktop`
Expected: FAIL, `Cannot find module ... dist/main/mic.js`

- [ ] **Step 4: Implement** `apps/desktop/main/mic.ts`

```ts
/**
 * The session's mic state and the gate in front of the media channel (#12).
 * The renderer is untrusted: main decides what is sent. No Electron here.
 */

import { isArrayBuffer } from "node:util/types";

import type { MicState } from "../shared/ipc";
import { CHUNK_BYTES } from "../shared/pcm";

export class MicSession {
  private consented = false;
  private muted = false;
  private send: ((pcm: Buffer) => boolean) | null = null;
  private reported: MicState = "off";

  constructor(private readonly changed: (state: MicState) => void) {}

  get state(): MicState {
    if (!this.consented || !this.send) return "off";
    return this.muted ? "muted" : "live";
  }

  /** Whether the renderer may open the microphone now. */
  get allowed(): boolean {
    return this.state !== "off";
  }

  /** The user's answer for a new session, which starts unmuted. */
  begin(consented: boolean): void {
    this.consented = consented;
    this.muted = false;
    this.report();
  }

  connect(send: (pcm: Buffer) => boolean): void {
    this.send = send;
    this.report();
  }

  disconnect(): void {
    this.send = null;
    this.report();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.report();
  }

  /** The microphone failed: off for the rest of this session. */
  fail(): void {
    this.consented = false;
    this.report();
  }

  accept(chunk: unknown): boolean {
    if (this.state !== "live" || !this.send) return false;
    let pcm: Buffer;
    if (isArrayBuffer(chunk)) pcm = Buffer.from(chunk);
    else if (ArrayBuffer.isView(chunk))
      pcm = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else return false;
    return pcm.length === CHUNK_BYTES && this.send(pcm);
  }

  private report(): void {
    if (this.state === this.reported) return;
    this.reported = this.state;
    this.changed(this.reported);
  }
}
```

`apps/desktop/main/consent.ts`

```ts
/** What the per-session consent dialog asks, and what each button means. */

import type { ScreenSharing } from "../shared/ipc";

export interface Consent {
  screen: boolean;
  mic: boolean;
}

export interface ConsentPrompt {
  message: string;
  detail: string;
  buttons: string[];
  /** One per button; null means start no session. */
  choices: (Consent | null)[];
}

/** Null when nothing would be captured, so there is nothing to ask. */
export function consentPrompt(screen: ScreenSharing, gemini: boolean): ConsentPrompt | null {
  if (screen) {
    return {
      message: "Share all displays for this session?",
      detail:
        screen === "gemini"
          ? "BitBot sends images of every display to Google Gemini Live until you end the session. If you share the mic, your microphone audio goes to Google too. Gemini Live usage, including listening time, may be billed while the session is open."
          : "BitBot sends images of every display, and your microphone audio if you share the mic, to the local test worker on this computer until you end the session.",
      buttons: ["Cancel", "Share screen only", "Share screen and mic"],
      choices: [null, { screen: true, mic: false }, { screen: true, mic: true }],
    };
  }
  if (!gemini) return null;
  return {
    message: "Use the microphone for this session?",
    detail:
      "BitBot sends your microphone audio to Google Gemini Live until you end the session. Gemini Live usage, including listening time, may be billed while the session is open.",
    buttons: ["Cancel", "No mic", "Use mic"],
    choices: [null, { screen: false, mic: false }, { screen: false, mic: true }],
  };
}
```

In `apps/desktop/main/security.ts`, replace the `ALLOWED_PERMISSIONS` comment and add the rule below it:

```ts
/** Permissions every BitBot page gets. The mic is not here: see allowsPermission. */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<string>();

export interface PermissionRequest {
  permission: string;
  mediaTypes: readonly string[];
  /** The request comes from the bar window. */
  fromBar: boolean;
  url: string;
  pageUrl: string;
  /** This session's user chose the mic. */
  micAllowed: boolean;
}

/** Audio only, for the bar's own page, in a session with the mic. */
export function allowsPermission(r: PermissionRequest): boolean {
  if (ALLOWED_PERMISSIONS.has(r.permission)) return true;
  return (
    r.permission === "media" &&
    r.mediaTypes.length === 1 &&
    r.mediaTypes[0] === "audio" &&
    r.fromBar &&
    r.micAllowed &&
    isAllowedNavigation(r.url, r.pageUrl)
  );
}
```

- [ ] **Step 5: Run and see them pass**

Run: `npm test -w @bitbot/desktop`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/main apps/desktop/shared/ipc.ts apps/desktop/test
git commit -m "feat(desktop): add mic state, consent and permission rules"
```

---

### Task 3: Bridge and main wiring

**Files:**
- Modify: `apps/desktop/shared/ipc.ts`, `apps/desktop/preload/preload.ts`, `apps/desktop/main/main.ts`
- Test: `apps/desktop/test/bridge.test.mjs` (existing channel-name test covers the new channels)

**Interfaces:**
- Consumes: `MicSession`, `consentPrompt`, `Consent`, `allowsPermission`
- Produces on `window.bitbot`: `micStatus(): Promise<MicStatus>`, `onMicStatus(cb)`, `setMuted(muted: boolean): Promise<void>`, `sendMicAudio(chunk: ArrayBuffer): void`, `micFailed(reason: MicFailure): Promise<void>`

- [ ] **Step 1: Add channels** to `shared/ipc.ts`

`CHANNELS`: `micStatus: "bitbot:mic-status"`, `setMuted: "bitbot:set-muted"`, `micAudio: "bitbot:mic-audio"`, `micFailed: "bitbot:mic-failed"`.
`EVENTS`: `mic: "bitbot:mic"`.
`BitBotApi`:

```ts
  micStatus(): Promise<MicStatus>;
  setMuted(muted: boolean): Promise<void>;
  /** One 3,200-byte chunk. Main drops it unless the mic is live. */
  sendMicAudio(chunk: ArrayBuffer): void;
  /** The renderer could not capture, or the mic stopped. */
  micFailed(reason: MicFailure): Promise<void>;
  onMicStatus(cb: (status: MicStatus) => void): Unsubscribe;
```

- [ ] **Step 2: Run and see the channel test fail**

Run: `npm test -w @bitbot/desktop`
Expected: FAIL, the build reports the missing members in `preload.ts`

- [ ] **Step 3: Implement the preload** (import the types `MicFailure`, `MicStatus`)

```ts
const MIC_STATUS = "bitbot:mic-status";
const SET_MUTED = "bitbot:set-muted";
const MIC_AUDIO = "bitbot:mic-audio";
const MIC_FAILED = "bitbot:mic-failed";
const MIC = "bitbot:mic";
```

```ts
  micStatus: () => ipcRenderer.invoke(MIC_STATUS) as Promise<MicStatus>,
  setMuted: (muted) => ipcRenderer.invoke(SET_MUTED, muted) as Promise<void>,
  sendMicAudio: (chunk) => ipcRenderer.send(MIC_AUDIO, chunk),
  micFailed: (reason) => ipcRenderer.invoke(MIC_FAILED, reason) as Promise<void>,
  onMicStatus: (cb) => on(MIC, cb),
```

- [ ] **Step 4: Wire main** (`main/main.ts`)

Imports: add `systemPreferences`; `type MicDestination, type MicFailure, type MicStatus`; `import { consentPrompt, type Consent } from "./consent";`, `import { MicSession } from "./mic";`; replace `ALLOWED_PERMISSIONS` with `allowsPermission`.

Module level, next to `screenShareTarget`:

```ts
const GEMINI = process.env.BITBOT_SESSION === "gemini_live";
const MIC_TO: MicDestination = GEMINI ? "gemini" : "local";
/** `npm run smoke` cannot click a dialog. Never applies to a Gemini session. */
const SMOKE_MIC =
  !GEMINI && process.env.BITBOT_SMOKE_TEST === "1" && process.env.BITBOT_SMOKE_MIC === "1";

const MIC_ERROR: Record<MicFailure, string> = {
  blocked:
    "Turn on microphone access in Settings > Privacy & security > Microphone, then start a new session. You can keep typing.",
  missing: "Connect a microphone, then start a new session. You can keep typing.",
  ended: "The microphone stopped. Start a new session to use it again. You can keep typing.",
};
```

`hardenSession` takes the window and the mic (both read at request time):

```ts
function hardenSession(bar: () => BrowserWindow | null, mic: MicSession): void {
  const ses = session.defaultSession;
  const allowed = (
    wc: Electron.WebContents | null,
    permission: string,
    mediaTypes: readonly string[],
    url: string,
  ) =>
    allowsPermission({
      permission,
      mediaTypes,
      url,
      pageUrl: PAGE_URL,
      fromBar: wc !== null && wc === bar()?.webContents,
      micAllowed: mic.allowed,
    });
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    callback(allowed(wc, permission, types, details.requestingUrl));
  });
  ses.setPermissionCheckHandler((wc, permission, _origin, details) =>
    allowed(wc, permission, details.mediaType ? [details.mediaType] : [], details.requestingUrl ?? ""),
  );
  // keep the existing onHeadersReceived CSP block here unchanged
}
```

`createBridge(bar, validators, shareTarget, setSharing, mic, consent: () => Consent)`:

- In `closeMedia`, first line: `mic.disconnect();`
- Replace the `client.connect().then(` success callback:

```ts
      () => {
        if (media !== client) return;
        mic.connect((pcm) => client.sendAudio(pcm));
        // Windows says up front when its privacy setting blocks the mic.
        if (mic.allowed && systemPreferences.getMediaAccessStatus("microphone") === "denied") {
          mic.fail();
          send(EVENTS.error, {
            code: "mic_unavailable",
            message: MIC_ERROR.blocked,
            recoverable: true,
          });
        }
        if (!shareTarget || !consent().screen) return;
        // the existing DesktopCapture creation, setSharing(shareTarget) and capture.start()
      },
```

- `requireMedia: shareTarget !== null || GEMINI,`
- `getMediaAccessStatus` exists on Windows and macOS only: guard it with `process.platform !== "linux" &&`.

`registerIpc(bar, mic)`:

```ts
  let consent: Consent = { screen: false, mic: false };
```

Replace the `if (shareTarget) { ... }` dialog block in `startSession`:

```ts
    let answer: Consent = { screen: false, mic: SMOKE_MIC };
    const prompt = consentPrompt(shareTarget, GEMINI);
    if (prompt) {
      const { response } = await dialog.showMessageBox(bar, {
        type: "question",
        message: prompt.message,
        detail: prompt.detail,
        buttons: prompt.buttons,
        defaultId: 0,
        cancelId: 0,
      });
      const choice = prompt.choices[response];
      if (!choice || bar.isDestroyed()) return;
      answer = choice;
    }
```

Pass `mic, () => consent` to `createBridge`, and just before `bridge.start()`:

```ts
    consent = answer;
    mic.begin(answer.mic);
```

New handlers:

```ts
  ipcMain.handle(CHANNELS.micStatus, (event): MicStatus => ({
    state: fromBar(event) ? mic.state : "off",
    to: MIC_TO,
  }));
  ipcMain.handle(CHANNELS.setMuted, (event, muted: unknown) => {
    if (fromBar(event) && typeof muted === "boolean") mic.setMuted(muted);
  });
  ipcMain.on(CHANNELS.micAudio, (event, chunk: unknown) => {
    if (!bar.isDestroyed() && event.sender === bar.webContents) mic.accept(chunk);
  });
  ipcMain.handle(CHANNELS.micFailed, (event, reason: unknown) => {
    if (!fromBar(event) || !mic.allowed) return;
    if (reason !== "blocked" && reason !== "missing" && reason !== "ended") return;
    mic.fail();
    bar.webContents.send(EVENTS.error, {
      code: "mic_unavailable",
      message: MIC_ERROR[reason],
      recoverable: true,
    });
  });
```

In `app.whenReady`:

```ts
    let bar: BrowserWindow | null = null;
    const mic = new MicSession((state) => {
      if (bar && !bar.isDestroyed()) bar.webContents.send(EVENTS.mic, { state, to: MIC_TO });
    });
    hardenSession(() => bar, mic);
    const window = (bar = createBar());
    const ipc = registerIpc(window, mic);
```

and use `window` in the `second-instance` handler.

- [ ] **Step 5: Verify**

Run: `npm test -w @bitbot/desktop; npm run typecheck -w @bitbot/desktop; npm run smoke -w @bitbot/desktop`
Expected: all pass, `smoke ok`

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/shared/ipc.ts apps/desktop/preload apps/desktop/main
git commit -m "feat(desktop): ask for the mic per session and gate its audio in main"
```

---

### Task 4: Capture, Mute and the end-to-end tone check

**Files:**
- Create: `apps/desktop/shared/sharing.ts`, `apps/desktop/renderer/src/mic/worklet.ts`, `apps/desktop/renderer/src/mic/capture.ts`, `apps/desktop/test/sharing.test.mjs`
- Modify: `apps/desktop/renderer/src/Bar.tsx`, `apps/desktop/main/main.ts` (smoke only), `apps/desktop/test/smoke.mjs`

**Interfaces:**
- Consumes: `PcmChunker`, `MIC_SAMPLE_RATE`, the Task 3 bridge
- Produces: `sharingLine(screen: ScreenSharing, mic: MicStatus): string`, `startCapture(onChunk, onFail): () => void`

- [ ] **Step 1: Write the failing test** (`apps/desktop/test/sharing.test.mjs`)

```js
// The line that says what is leaving the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { sharingLine } = require(join(app, "dist/shared/sharing.js"));

test("the sharing line covers screen and mic", () => {
  const to = "gemini";
  const cases = [
    ["gemini", "live", "Sharing all displays and your mic with Gemini"],
    ["gemini", "muted", "Sharing all displays with Gemini · mic muted"],
    ["gemini", "off", "Sharing all displays with Gemini"],
    [null, "live", "Sharing your mic with Gemini"],
    [null, "muted", "Mic muted"],
    [null, "off", ""],
  ];
  for (const [screen, state, line] of cases) assert.equal(sharingLine(screen, { state, to }), line);
  assert.equal(
    sharingLine("local", { state: "live", to: "local" }),
    "Sharing all displays and your mic with the local test worker",
  );
});
```

- [ ] **Step 2: Run and see it fail**

Run: `npm test -w @bitbot/desktop`
Expected: FAIL, `Cannot find module ... dist/shared/sharing.js`

- [ ] **Step 3: Implement** `apps/desktop/shared/sharing.ts`

```ts
/** The bar's line about what is leaving the machine (docs/m1/ui-spec.md). */

import type { MicDestination, MicStatus, ScreenSharing } from "./ipc";

const NAME: Record<MicDestination, string> = {
  gemini: "Gemini",
  local: "the local test worker",
};

export function sharingLine(screen: ScreenSharing, mic: MicStatus): string {
  if (screen) {
    const what = mic.state === "live" ? "all displays and your mic" : "all displays";
    const muted = mic.state === "muted" ? " · mic muted" : "";
    return `Sharing ${what} with ${NAME[screen]}${muted}`;
  }
  if (mic.state === "live") return `Sharing your mic with ${NAME[mic.to]}`;
  return mic.state === "muted" ? "Mic muted" : "";
}
```

`apps/desktop/renderer/src/mic/worklet.ts`

```ts
// Runs on the audio thread: turns the mic's samples into PCM chunks.
import { PcmChunker } from "../../../shared/pcm";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class PcmProcessor extends AudioWorkletProcessor {
  private readonly chunker = new PcmChunker();

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (samples) {
      for (const chunk of this.chunker.push(samples)) this.port.postMessage(chunk, [chunk]);
    }
    return true;
  }
}

registerProcessor("bitbot-pcm", PcmProcessor);
```

`apps/desktop/renderer/src/mic/capture.ts`

```ts
// Opens the default microphone and hands out 100 ms PCM chunks.
import type { MicFailure } from "../../../shared/ipc";
import { MIC_SAMPLE_RATE } from "../../../shared/pcm";
import workletUrl from "./worklet.ts?worker&url";

function failureFor(err: unknown): MicFailure {
  const name = err instanceof DOMException ? err.name : "";
  // Windows reports its privacy setting as either of the first two.
  if (name === "NotAllowedError" || name === "NotReadableError") return "blocked";
  if (name === "NotFoundError") return "missing";
  return "ended";
}

/** Returns a stop function, safe to call before capture has started. */
export function startCapture(
  onChunk: (chunk: ArrayBuffer) => void,
  onFail: (reason: MicFailure) => void,
): () => void {
  let stopped = false;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  const release = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    void context?.close().catch(() => {});
    context = null;
  };
  const fail = (reason: MicFailure) => {
    if (stopped) return;
    stopped = true;
    release();
    onFail(reason);
  };
  const run = async () => {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true },
    });
    if (stopped) return release();
    // A 16 kHz context makes Chromium resample from the device's rate.
    context = new AudioContext({ sampleRate: MIC_SAMPLE_RATE });
    await context.audioWorklet.addModule(workletUrl);
    if (stopped) return release();
    const node = new AudioWorkletNode(context, "bitbot-pcm", {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (!stopped) onChunk(event.data);
    };
    context.createMediaStreamSource(stream).connect(node);
    stream.getAudioTracks()[0]?.addEventListener("ended", () => fail("ended"));
  };
  run().catch((err: unknown) => fail(failureFor(err)));
  return () => {
    stopped = true;
    release();
  };
}
```

In `Bar.tsx`:

- Imports: add `useRef`, `MicOff`, `type MicStatus`, `sharingLine` from `../../shared/sharing`, `startCapture` from `./mic/capture`.
- State:

```tsx
  const [mic, setMic] = useState<MicStatus>({ state: "off", to: "local" });
  // Read by the audio callback, so Mute takes effect before React re-renders.
  const muted = useRef(false);
```

- In the first effect, add to `offs` and handle reload:

```tsx
      window.bitbot.onMicStatus((value) => {
        micUpdated = true;
        muted.current = value.state === "muted";
        setMic(value);
      }),
```

```tsx
    window.bitbot
      .micStatus()
      .then((value) => {
        if (micUpdated) return;
        muted.current = value.state === "muted";
        setMic(value);
      })
      .catch(() => {});
```

with `let micUpdated = false;` beside `sharingUpdated`, and `micUpdated = true;` in the cleanup.

- Capture follows the state:

```tsx
  const capturing = mic.state !== "off";
  useEffect(() => {
    if (!capturing) return;
    return startCapture(
      (chunk) => {
        if (!muted.current) window.bitbot.sendMicAudio(chunk);
      },
      (reason) => void window.bitbot.micFailed(reason),
    );
  }, [capturing]);

  const toggleMute = () => {
    const next = !muted.current;
    muted.current = next;
    window.bitbot.setMuted(next).catch(() => setNotice("The mic could not be muted."));
  };
  const line = sharingLine(sharing, mic);
```

- Replace the `{sharing && ...}` paragraph:

```tsx
      {line && (
        <p role="status" className="text-sm text-primary">
          {line}
        </p>
      )}
```

- Replace the Mute button:

```tsx
        <Button
          id="mute"
          size="sm"
          variant="outline"
          aria-pressed={mic.state === "muted"}
          disabled={mic.state === "off"}
          title={mic.state === "muted" ? "Unmute the microphone" : "Mute the microphone"}
          onClick={toggleMute}
        >
          {mic.state === "muted" ? <MicOff /> : <Mic />}
          {inSession && mic.state === "off" ? "Mic off" : "Mute"}
        </Button>
```

- Change the component comment's last sentence to "The full transcript view arrives with #14."
- `#notice` is one truncated line; change its class `truncate` to `line-clamp-2` so the mic messages are readable.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w @bitbot/desktop; npm run typecheck -w @bitbot/desktop`
Expected: PASS

- [ ] **Step 5: Add the smoke tone check**

In `test/smoke.mjs`, write a 1 kHz, 48 kHz WAV and play it as Chromium's microphone:

```js
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Ten seconds of a 1 kHz tone at 48 kHz, so capture has to resample it. */
function toneWav() {
  const rate = 48000;
  const data = Buffer.alloc(rate * 10 * 2);
  for (let i = 0; i < data.length / 2; i++)
    data.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * 1000 * i) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const tmp = mkdtempSync(join(tmpdir(), "bitbot-smoke-"));
const wav = join(tmp, "tone.wav");
writeFileSync(wav, toneWav());
args.push(
  "--use-fake-device-for-media-stream",
  `--use-file-for-fake-audio-capture=${wav}`,
  "--disable-features=AudioServiceSandbox", // so the fake device can read the file
);
```

Add `BITBOT_SMOKE_MIC: "1"` to `env`, `rmSync(tmp, { recursive: true, force: true });` after `spawnSync`, and these checks:

```js
if (worker) {
  const mic = shown.mic;
  if (!mic || mic.chunks < 10) problems.push(`no mic audio: ${JSON.stringify(mic)}`);
  else {
    if (mic.badSize) problems.push(`${mic.badSize} chunks were not 3200 bytes`);
    if (!(Math.abs(mic.hz - 1000) <= 30)) problems.push(`tone read as ${mic.hz} Hz at 16 kHz`);
    if (mic.afterMute !== 0) problems.push(`${mic.afterMute} chunks were sent while muted`);
  }
}
```

In `main/main.ts`, measure only in the smoke run:

```ts
/** Sizes and tone frequency of accepted chunks, for `npm run smoke`. No audio is kept. */
const smokeMic = { chunks: 0, badSize: 0, crossings: 0, samples: 0 };

function measureSmokeChunk(pcm: Buffer): void {
  smokeMic.chunks++;
  if (pcm.length !== 3200) smokeMic.badSize++;
  const at = (i: number) => pcm.readInt16LE(i * 2);
  let energy = 0;
  for (let i = 0; i < pcm.length / 2; i++) energy += at(i) ** 2;
  if (Math.sqrt(energy / (pcm.length / 2)) < 500) return; // too quiet to measure
  for (let i = 1; i < pcm.length / 2; i++) {
    if (at(i - 1) < 0 && at(i) >= 0) smokeMic.crossings++;
    smokeMic.samples++;
  }
}
```

In `createBridge`, wrap the sender:

```ts
        mic.connect((pcm) => {
          if (SMOKE_MIC) measureSmokeChunk(pcm);
          return client.sendAudio(pcm);
        });
```

In `runSmokeTest`, after `smokeWorker` and before the screenshot:

```ts
      if (shown.worker && SMOKE_MIC) {
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        await wait(2500);
        await win.webContents.executeJavaScript(`window.bitbot.setMuted(true)`);
        const before = smokeMic.chunks;
        await wait(500);
        shown.mic = {
          chunks: before,
          badSize: smokeMic.badSize,
          hz: Math.round((smokeMic.crossings * 16000) / smokeMic.samples),
          afterMute: smokeMic.chunks - before,
        };
      }
```

- [ ] **Step 6: Run the smoke test**

Run: `npm run smoke -w @bitbot/desktop`
Expected: `smoke ok`. To see the check is real, change `MIC_SAMPLE_RATE` in `capture.ts`'s `AudioContext` to `48000`, rerun, expect `tone read as ...`, then revert.
If no audio or a silent signal arrives, debug with `superpowers:systematic-debugging`; do not loosen the check.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop
git commit -m "feat(desktop): capture the mic with mute in the bar"
```

---

### Task 5: Docs, review and Windows checks

**Files:**
- Modify: `docs/m1/architecture.md`, `docs/m1/media-channel.md`, `docs/m1/ui-spec.md`, `docs/m1/test-plan.md`, `CHANGELOG.md`

- [ ] **Step 1: Update docs**

- `architecture.md` line 32: "No Chromium permission is granted by default. The one exception is audio capture for the bar's own page during a session whose user chose the mic (#12). Screen capture goes through main (#11)." Replace the `setMuted(muted)` row with rows for `setMuted(muted)`, `sendMicAudio(chunk)`, `micFailed(reason)`, `micStatus()` (renderer → main) and `onMicStatus(cb)` (main → renderer).
- `media-channel.md`, Mic audio: replace "Resample in main if the device gives 48 kHz." with "The renderer captures with a 16 kHz `AudioContext`, so Chromium resamples; main only forwards 3,200-byte chunks."
- `ui-spec.md`: note that the Mute button reads "Mic off" and is disabled in a session without the mic, and that the sharing line says whether the mic is sending or muted.
- `test-plan.md` Windows checklist: add
  `[ ] Share screen only: the button reads "Mic off" and typing works` and
  `[ ] Windows microphone privacy setting off: a clear message appears and typing works`.
- `CHANGELOG.md`, Unreleased / Added: "- Open-mic capture at 16 kHz with per-session consent and a Mute button. Audio is sent in 100 ms chunks and typing works without the mic (#12)."

- [ ] **Step 2: Verify everything** (`superpowers:verification-before-completion`)

Run: `npm test; npm test -w @bitbot/desktop; npm run typecheck -w @bitbot/desktop; npm run smoke -w @bitbot/desktop`
Expected: all pass

- [ ] **Step 3: Commit, then Open Code Review**

```bash
git add docs CHANGELOG.md
git commit -m "docs: describe mic capture and mute"
npm run review -- --delegate
```

Fix findings (test first), commit, rerun, and keep the summary block for the PR.

- [ ] **Step 4: Hand over the hardware checks**

Ask the user to run on Windows 11 with a real mic: Mute, Share screen only, and the privacy setting off. Do not tick these yourself. Push and open the PR only when the user asks.
