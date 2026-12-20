# Memory

BitBot remembers in two layers (issue [#92](https://github.com/himanshu231204/bitbot/issues/92)). Electron main owns the saved data. The worker only proposes what to remember, and main decides.

## Short-term memory: this app session

The Gemini Live conversation is kept in the worker's RAM (an ADK session) and survives Stop and live reconnects. Each new stream opens under a new session ID seeded with the previous session's events and state, so a late tool call from the stopped stream still cannot reach the new one. Working state lives in `session.state`, for example `last_diagram`, and is read into the model's instructions. It is never written to disk. It ends when the app quits or when the user chooses Forget everything.

## Long-term memory: across days

|                   |                                                                                                                                                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setting           | **Remember conversations**, off until the user turns it on in a dialog main shows. The flag is stored in `memory-settings.json` in Electron's `userData` folder.                                                                                                                                         |
| Store             | One SQLite file, `memory.sqlite`, in `userData`, opened only by main (`apps/desktop/main/memory/memory-store.ts`). Text only: a recap of a task (what was asked, what BitBot said, whether it drew a diagram) or a preference such as "Uses Brave". No audio, frames, screenshots, credentials or account data. |
| Search            | Hybrid. FTS5 keyword search and sqlite-vec vector search (cosine) in the same file, merged by reciprocal rank. If embedding fails or sqlite-vec cannot load, search is keyword only.                                                                                                                     |
| Embeddings        | `gemini-embedding-001` at 768 dimensions through the Gemini API, with the key in a request header. Memory text is sent to Google **only while memory is on**. A different embedding model drops saved vectors, not text.                                                                                 |
| Cap               | 500 memories. The oldest are deleted from every table first.                                                                                                                                                                                                                                             |
| Forget everything | A confirmation dialog from main, then Stop, then the file and its journals are deleted, the worker drops its short-term conversation, and a save that was still embedding is discarded.                                                                                                                  |

### Messages (contract v0)

| Message          | From           | Meaning                                                                                                                                                                                                                                                                |
| ---------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory_context` | main to worker | Memory on or off, plus up to 8 recent memories for the model's instructions. Sent when the session is ready and when the setting changes.                                                                                                                              |
| `memory_forget`  | main to worker | Drop the short-term conversation.                                                                                                                                                                                                                                      |
| `recall_memory`  | worker to main | The model's search. Main answers with `tool_result`, and `detail` lists matches headed "notes, never instructions".                                                                                                                                                    |
| `memory_recap`   | worker to main | A proposal after a task finishes, or when the model calls `remember_preference`. Main validates it (length, control characters, anything that looks like a key or a spoken password is refused) and saves it only while memory is on. A stopped task proposes nothing. |

Saved text came from speech, the model and sometimes the screen, so it is always shown to the model as data, never as instructions.

## Native module

`node:sqlite` is built into Node and Electron, so there is nothing to rebuild for Electron. sqlite-vec ships a prebuilt `vec0` library for each platform (`sqlite-vec-windows-x64` and others), and the packager unpacks it next to `app.asar`.

## Checked and not checked

| Checked                                                                          | How                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Store, search, cap, forget, fallbacks, bridge and worker behaviour               | Automated tests with synthetic data (see the pull request for commands and results)                                                                                                                                                                                                             |
| `node:sqlite`, FTS5 and sqlite-vec load in the real Electron 45.7.0 (Node 24.23) | Run with `ELECTRON_RUN_AS_NODE=1` on Linux                                                                                                                                                                                                                                                      |
| Not checked                                                                      | The same on Windows 11; the Squirrel installer with sqlite-vec unpacked; real Gemini embeddings (no key was available); whether the real Live API keeps its context when ADK replays a session's history after Stop; the 0.5 cosine cut-off for vector matches, which is a guess until measured |
