# Media channel guide for desktop implementers (M1)

Screen frames, mic audio and BitBot's voice are too big and too frequent for the JSON control channel. They travel on a local TCP socket between Electron main and the worker. The worker side is `workers/agent/bitbot_worker/media.py` and is tested; this page is for whoever writes the Electron side (#10, #11, #12, #13).

## Connecting

1. Start the worker. Its first stdout line is `ready`, with `payload.media = { "port": <int>, "token": "<32 hex chars>" }`. Both the fake and the Gemini Live session start the media server, so you can test the desktop media path against the fake session. If the session can't start, the worker sends an `error` with code `session_failed` instead of `ready`, and exits.
2. Connect from **Electron main** to `127.0.0.1:<port>`. Never from the renderer.
3. Send a `HELLO` record whose body is the token as UTF-8, within 5 seconds. A wrong or late token closes the socket.
4. Only one client is accepted. If the socket closes, the session's media is gone; end the session and show a recoverable error.

The token is a secret for the length of the session: don't log it or pass it to the renderer.

## Record format

Every record, in both directions:

```
kind     1 byte
length   4 bytes, unsigned, big-endian (body length, at most 8 MiB)
body     <length> bytes
```

Tagged bodies (FRAME and AUDIO_OUT) start with a tag:

```
tag length  2 bytes, unsigned, big-endian (at least 1)
tag         UTF-8
payload     the rest of the body
```

| Kind | Value | Direction | Body |
| --- | --- | --- | --- |
| `HELLO` | 0 | desktop → worker | Token, UTF-8 |
| `AUDIO_IN` | 1 | desktop → worker | Mic audio: 16-bit signed little-endian mono PCM at 16 kHz |
| `FRAME` | 2 | desktop → worker | Tag = frame ID, payload = JPEG of the whole desktop |
| `AUDIO_OUT` | 3 | worker → desktop | Tag = task ID, payload = BitBot speech: 16-bit signed little-endian mono PCM at 24 kHz |

Node example of writing a record:

```ts
function record(kind: number, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.writeUInt8(kind, 0);
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

function tagged(tag: string, payload: Buffer): Buffer {
  const raw = Buffer.from(tag, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(raw.length, 0);
  return Buffer.concat([len, raw, payload]);
}
```

Reading: buffer incoming data, wait until 5 bytes are there, read the length, wait for the full body, repeat. TCP can split or join records anywhere.

## Frames

- Send at most **1 frame per second**. Gemini Live takes video at 1 fps; more only costs bandwidth.
- On Windows, Electron main captures all displays after the user confirms sharing. Screen images are matched to displays by ID and combined into one JPEG using their physical positions. The longest side is capped at 1280 pixels, and gaps in the layout are black. Multi-monitor capture requires a backend that reports Electron display IDs, such as DXGI. A single display can be matched to a single unnamed source.
- Call `setContentProtection(true)` before showing a BitBot window, including the future overlay. Verify exclusion on Windows hardware. The capture session ends with a recoverable error if the capture backend cannot supply an image for every display.
- The control message `frame` and binary `FRAME` record use the same unique frame ID. `captured_at_ms` is the monotonic time in milliseconds when capture starts. The `bounds` use Electron's conversion to physical Windows desktop pixels, including negative origins and rounding at fractional DPI. `scale_factor` gives that monitor's DPI scale. To map pixels back from the JPEG, use the union of these bounds and the same longest-side scale.
- If the layout changes during capture, skip the snapshot. Skip identical frames and drop frames if either transport is backed up. Task completion requests a new frame at the next permitted capture time, even if the screen is unchanged.
- In-flight captures finishing after Pause sharing or End session are discarded: they do not emit `frame`, send `FRAME`, or update the last-sent hash.
- Frames stay in memory. Ending the session stops new captures and discards any result still in progress. Stop cancels the task and leaves session sharing active. Pause sharing pauses capture and drains queued frames without muting the mic or closing the session.

## Mic audio

- 16 kHz, mono, 16-bit PCM. The renderer captures with a 16 kHz `AudioContext`, so Chromium resamples from the device's rate; main only forwards 3,200-byte chunks.
- Send chunks of 20–100 ms (640–3200 bytes). Smaller chunks cut latency; larger ones cut overhead.
- When muted, stop sending `AUDIO_IN` entirely. Don't send silence.
- The mic stays open during BitBot's speech so the user can interrupt. Use echo cancellation (Chromium's or Windows') so BitBot doesn't hear itself.

## BitBot's voice

- `AUDIO_OUT` is 24 kHz, mono, 16-bit PCM, tagged with the task ID.
- **Play a chunk only if its task ID is the active task in main.** Drop all others. After Stop or a newer request, nothing from the old task may play.
- On `interrupted` (the user talked over BitBot), Stop, or a newer request that replaces the task, flush the playback buffer at once. Chunks already buffered passed the task check when they arrived, so the check alone won't stop them.
- Keep a small jitter buffer (about 100–200 ms) so speech doesn't stutter.

## The desktop client

`apps/desktop/main/session/media-client.ts` is the Electron side (#10). Main creates a `MediaClient` when the worker bridge reports `ready.media`, and closes it when the session ends.

- `connect()` opens `127.0.0.1:<port>` and writes `HELLO` with the token before anything else.
- `sendAudio(pcm)` writes one `AUDIO_IN` record. It refuses empty chunks and odd byte counts. Its bounded queue holds at most **32 KiB** (`MAX_QUEUED_AUDIO_BYTES`); once full, it drops the oldest queued chunk so live speech stays fresh, and reports drops via `mediaNotice`. On Mute, main drains any queued audio immediately without replaying pre-mute chunks.
- `sendFrame(frameId, jpeg)` writes one `FRAME` record. It refuses data that is not a JPEG and keeps only the latest pending frame while a write is in flight (reporting dropped superseded frames). On Pause sharing, main clears any pending frame immediately.
- Incoming `AUDIO_OUT` reaches the `audio` callback only if `canPlay(taskId)` is true when it arrives. Main answers from `WorkerBridge.canPlay`: the active task, or the task that just completed until Stop or a newer request. Main forwards each checked chunk to the renderer on `bitbot:speech-audio`; the renderer plays it through a 24 kHz `AudioContext` and an AudioWorklet whose `SpeechBuffer` waits for a 100 ms prefill (#13). `WorkerBridge` emits `flush` on Stop, a new request, a worker `interrupted` message, failure or shutdown, and main forwards it on the same channel so queued samples are dropped and the next audio needs a fresh prefill. After `flush()` clears queued speech (including when `AudioContext` is unavailable), the renderer sends `bitbot:playback-flushed` so main records `playback_silenced` in the opt-in timing log and clears `lastStoppedTask`. Audio stays in memory and is never logged.
- Any other record kind, a record over 8 MiB or a broken tag from the worker closes the channel. The client reports a channel that closes while in use through `lost`, and main ends the session with a recoverable error. The worker takes no new media connection once the first one has gone, so the client does not reconnect.
- Log lines name a reason or a count. They never contain the token, media or message text.

`apps/desktop/test/media-client.test.mjs` checks the records byte for byte against a local TCP server and runs the real worker's fake session end to end.

## Testing without a key

The worker tests in `workers/agent/tests/test_media.py` and `test_main_process.py` show the handshake and record formats in Python. For the Electron side, write tests against a tiny local TCP server in the test that checks your records byte for byte; don't call Gemini.
