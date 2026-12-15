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
- Capture the **whole desktop** across all monitors (#11). Downscale so the longest side is about 1280 px for the regular stream; full-resolution crops come later (M2).
- BitBot's own windows use `setContentProtection(true)` and must not appear in frames.
- For each frame, send the control message `frame` (with `frame_id`, `captured_at_ms` and every display's `bounds` and `scale_factor`) on stdin **and** the `FRAME` record with the same `frame_id` on the media channel. Use a new, never-reused ID for each frame, such as a counter.
- Drop frames instead of queueing them. If the previous frame hasn't been written yet, skip this one.
- Frames stay in memory. Never write them to disk or logs.

## Mic audio

- 16 kHz, mono, 16-bit PCM. Resample in main if the device gives 48 kHz.
- Send chunks of 20–100 ms (640–3200 bytes). Smaller chunks cut latency; larger ones cut overhead.
- When muted, stop sending `AUDIO_IN` entirely. Don't send silence.
- The mic stays open during BitBot's speech so the user can interrupt. Use echo cancellation (Chromium's or Windows') so BitBot doesn't hear itself.

## BitBot's voice

- `AUDIO_OUT` is 24 kHz, mono, 16-bit PCM, tagged with the task ID.
- **Play a chunk only if its task ID is the active task in main.** Drop all others. After Stop or a newer request, nothing from the old task may play.
- On `interrupted` (the user talked over BitBot), Stop, or a newer request that replaces the task, flush the playback buffer at once. Chunks already buffered passed the task check when they arrived, so the check alone won't stop them.
- Keep a small jitter buffer (about 100–200 ms) so speech doesn't stutter.

## The desktop client

`apps/desktop/main/media-client.ts` is the Electron side (#10). Main creates a `MediaClient` when the worker bridge reports `ready.media`, and closes it when the session ends.

- `connect()` opens `127.0.0.1:<port>` and writes `HELLO` with the token before anything else.
- `sendAudio(pcm)` writes one `AUDIO_IN` record. It refuses empty chunks and odd byte counts, and drops audio instead of queueing it once 64 KiB of audio is waiting to be written. Frames don't count toward that limit.
- `sendFrame(frameId, jpeg)` writes one `FRAME` record. It refuses data that is not a JPEG and drops the frame while the previous one is still being written.
- Incoming `AUDIO_OUT` reaches the `audio` callback only if `canPlay(taskId)` is true when it arrives. Main answers from `WorkerBridge.canPlay`: the active task, or the task that just completed until Stop or a newer request. Playback (#13) plugs into that callback in `main.ts`.
- Any other record kind, a record over 8 MiB or a broken tag from the worker closes the channel. The client reports a channel that closes while in use through `lost`, and main ends the session with a recoverable error. The worker takes no new media connection once the first one has gone, so the client does not reconnect.
- Log lines name a reason or a count. They never contain the token, media or message text.

`apps/desktop/test/media-client.test.mjs` checks the records byte for byte against a local TCP server and runs the real worker's fake session end to end.

## Testing without a key

The worker tests in `workers/agent/tests/test_media.py` and `test_main_process.py` show the handshake and record formats in Python. For the Electron side, write tests against a tiny local TCP server in the test that checks your records byte for byte; don't call Gemini.
