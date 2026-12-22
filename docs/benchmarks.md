# Benchmarks

The same synthetic tasks on each route: the demo (`fake`), a local model (`ollama`) and Gemini Live (`gemini_live`). Each route runs the real Python worker and speaks the desktop's message protocol to it.

**Only the demo route has been measured. Its numbers are the overhead of the test harness and the worker, not product latency.** No model ran, and there was no desktop, mic, screen or network. The Ollama and Gemini Live routes, and every run on Windows, are still to be done.

## Run it

From the repository root:

```bash
node scripts/benchmark.mjs --runs 50 --network "wifi"
node scripts/benchmark.mjs --routes ollama --ollama-model gemma3:4b
GEMINI_API_KEY=... node scripts/benchmark.mjs --routes gemini_live --live --runs 5
```

A route that cannot run is listed as "not run" with the reason. Gemini Live is billed, so it also needs `--live`; its cost column needs `npm run build -w @bitbot/desktop` first. Only the Gemini Live worker receives the key.

## What counts

| Measure | Definition |
| --- | --- |
| Tasks passed | A diagram request ends with `complete` after a diagram with at least three boxes, whose arrows all join existing boxes. There are four such requests in each run. |
| Stops clean | `cancel` is sent at the first model output, or after 2 s. The worker answers `cancel_ack` and sends nothing more for that task for 500 ms. |
| Messages after Stop | Task messages the worker sent after `cancel_ack`. Electron main also drops these; this counts what reaches it. |
| First output, Proposal, Complete | From writing the request to reading the first model output, the first diagram and `complete`, on the script's clock. |
| Stop ack | From writing `cancel` to reading `cancel_ack`. |
| Cost per task | Reported tokens at the rates in `apps/desktop/shared/pricing.ts`. An estimate, not a bill. |

Each run starts a fresh worker, so a local model's history does not grow from run to run. Worker start-up time is not measured.

## Results

### Demo route, Linux container (harness overhead only)

Date: 2026-12-22
Machine: linux 6.18.44-fc-v4990 x64, 4 x Intel(R) Xeon(R) Processor @ 2.10GHz, 16 GiB RAM, Node 22.24.0, Python 3.13.18
Network: none (loopback only)

| Route | Tasks passed | Stops clean | Messages after Stop | First output p50 / p95 ms | Proposal p50 / p95 ms | Complete p50 / p95 ms | Stop ack p50 / p95 ms | Cost per task (estimate) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fake | 200/200 | 50/50 | 0 | 0.52 / 1.64 (n=200) | 0.58 / 1.79 (n=200) | 0.68 / 1.91 (n=200) | 0.17 / 0.39 (n=50) | $0 (no API charge) |
| ollama | not run: Ollama is not reachable at http://127.0.0.1:11434 | | | | | | | |
| gemini_live | not run: billed; pass --live to run it | | | | | | | |

## Timing log from the desktop

The app can write a timing log with stage names, task IDs and monotonic timestamps, and no audio, frames or text. Set `BITBOT_TIMING_LOG` to a file path (and `BITBOT_TIMING_NETWORK` to a label), use the app, then:

```bash
node scripts/timing-summary.mjs path/to/timing.jsonl
```

Spans are computed within one clock (desktop or worker) and one run, and a span with a missing end is left out, not counted as zero. Keep one log per route: a mixed log is labelled as such.

Example output, **measured** on the same Linux container with no network. It drove Electron main's worker bridge and the demo worker from a script, without Electron, audio or a screen, so `stop_detected -> playback_silenced` here has no real playback in it, and `first_audio` is the demo script's built-in 30 ms delay.

```text
Machine: linux 6.18.44-fc-v4990 (x64, 4 cpus, node 22.24.0)
Network: none (loopback only)
Provider: fake
Desktop spans (monotonic desktop clock):
  frame_capture -> frame_sent: n=0 p50=n/a p95=n/a
  request_sent -> proposal_shown: n=20 p50=1.329 ms p95=1.575 ms
  speech_end -> proposal_shown: n=20 p50=1.329 ms p95=1.575 ms
  stop_detected -> playback_silenced: n=20 p50=0.164 ms p95=0.265 ms
Worker spans (monotonic worker clock):
  frame_arrived -> provider_send: n=0 p50=n/a p95=n/a
  turn_start -> first_response: n=0 p50=n/a p95=n/a
  turn_start -> first_audio: n=20 p50=30.567 ms p95=30.73 ms
  turn_start -> first_tool_call: n=20 p50=0.316 ms p95=0.49 ms
  speech_end -> first_audio: n=0 p50=n/a p95=n/a
  reconnect_start -> reconnect_done: n=0 p50=n/a p95=n/a
```
