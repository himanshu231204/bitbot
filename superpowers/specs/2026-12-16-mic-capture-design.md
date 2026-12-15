# Open-mic capture at 16 kHz with mute (#12)

Status: design agreed on 2026-12-16, waiting for review of this document.

## Goal

Stream the default microphone into the live session as 16 kHz, 16-bit
little-endian mono PCM in 100 ms chunks, with a Mute button that stops it at
once. Typing works whether or not the mic does.

`MediaClient.sendAudio()` and the worker's handling of `AUDIO_IN` already
exist. This change gets audio from the microphone to that call.

## Consent

Main asks before each session, in one dialog.

| Situation | Buttons |
| --- | --- |
| Screen can be shared | Cancel, Share screen only, Share screen and mic |
| Gemini session, screen cannot be shared | Cancel, No mic, Use mic |
| Fake session without `BITBOT_CAPTURE_FAKE_SCREEN=1` | No dialog, no mic |

Cancel stays the default button and starts no session. For Gemini, the dialog
says that mic audio goes to Google and that listening time may be billed. For
the fake worker, it says that audio stays on this computer.

The answer lasts for one session and is not saved. To turn the mic on after
declining it, start a new session.

## Permission

The renderer may capture audio only when all of these are true:

- the permission is `media` and the only media type asked for is audio,
- the request comes from the bar window showing BitBot's own page,
- the current session's user chose the mic.

Every other permission, including video, stays denied. The rule is a pure
function in `main/security.ts`, used by both Electron permission handlers.

## Audio path

```
getUserMedia -> AudioContext (16 kHz) -> AudioWorklet (Int16, 100 ms)
  -> preload sendMicAudio -> main gate -> MediaClient.sendAudio -> worker
```

- Chromium resamples from the device rate, because the `AudioContext` runs at
  16 kHz. `getUserMedia` asks for one channel with echo cancellation, so BitBot
  does not hear itself once playback (#13) arrives.
- The worklet turns samples into 16-bit little-endian integers, clamping values
  outside -1 to 1, and posts chunks of 1,600 samples (3,200 bytes).
- Main accepts a chunk only if it comes from the bar, is exactly 3,200 bytes,
  the session has the mic, it is not muted and the media channel is open.
- Audio stays in memory. It is never logged or written to disk.

## Components

| Unit | Does |
| --- | --- |
| `shared/pcm.ts` | Float samples to 16-bit little-endian chunks. No Electron or DOM, so `node:test` drives it |
| `renderer/src/mic/worklet.ts` | Feeds `shared/pcm.ts` from the audio thread |
| `renderer/src/mic/capture.ts` | Starts and stops the stream and reports failures |
| `main/mic.ts` | The session's mic state and the chunk gate. No Electron |
| `main/main.ts` | Dialog, permission handlers, IPC wiring |
| `Bar.tsx` | Mute button, sharing line and messages |

## Mic state and bridge

Main owns the state: `off`, `live` or `muted`. It becomes `live` when the media
channel connects in a session with the mic, and `off` when that session ends.
Each new session starts unmuted.

| Operation | Direction |
| --- | --- |
| `onMicState(cb)`, `micState()` | main to renderer; the query covers a page reload |
| `setMuted(muted)` | renderer to main |
| `sendMicAudio(chunk)` | renderer to main |
| `micFailed(reason)` | renderer to main; reason is `blocked`, `missing` or `ended` |

The renderer captures while the state is `live` or `muted`, and releases the
microphone when it is `off`.

## Mute

The renderer stops passing chunks as soon as the button is pressed, and main
drops any that arrive once it has the mute request. No silence is sent. After unmute, main also drops the first chunk, because the worklet was
still filling it while muted. Screen
sharing and typing carry on. With the state `off`, the button reads "Mic off"
and is disabled.

The sharing line is visible whenever frames or audio leave the machine, and
says whether the mic is sending or muted.

## Errors

A mic failure sets the state to `off` and shows a message in the bar. The
session continues. Failures use a new recoverable error code,
`mic_unavailable`.

| Cause | Message says |
| --- | --- |
| Windows privacy setting off (`getMediaAccessStatus` is `denied`, or capture is refused) | Turn on microphone access in Settings > Privacy & security > Microphone, then start a new session. You can keep typing. |
| No microphone | Connect a microphone, then start a new session. You can keep typing. |
| Microphone unplugged or stopped | The microphone stopped. Start a new session to use it again. You can keep typing. |

## Testing

Tests are written first.

- `shared/pcm.ts`: a synthetic tone gives 3,200-byte chunks in little-endian
  order, keeps samples across chunk boundaries and clamps out-of-range values.
- `main/mic.ts`: chunks are dropped when the mic is off, muted or the wrong
  size, including the first chunk after mute.
- Permission rule: audio from the bar in a mic session is allowed; video,
  other pages, other permissions and sessions without the mic are refused.
- Existing preload and IPC channel tests cover the new channels.
- Electron smoke check with Chromium's fake microphone: main receives 3,200-byte
  chunks and the tone's frequency matches when read as 16 kHz, which proves the
  sample rate. The smoke run answers the consent dialog through a test-only
  setting that works only with the fake worker and `BITBOT_SMOKE_TEST=1`.
- By hand on Windows 11: a real microphone, Mute, and the privacy setting off.

The first implementation step checks that an AudioWorklet module loads from the
built `file://` page under the current Content Security Policy.

## Docs to update

`docs/m1/architecture.md` says mic access goes through main and not
`getUserMedia` in the renderer; issue #12 changes that. Also update its bridge
table, the resampling note in `docs/m1/media-channel.md`, the mic rows in
`docs/m1/ui-spec.md` and `docs/m1/test-plan.md`, and `CHANGELOG.md`.

## Out of scope

The `Ctrl+M` shortcut and mic level meter (#14), choosing a microphone, and
speech playback (#13).
