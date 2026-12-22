// The local fast path's router on synthetic transcripts (#96). It only names
// an app; nothing here opens one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const { IntentRouter } = createRequire(import.meta.url)(
  join(app, "dist/main/voice/intent-router.js"),
);

const final = (text) => new IntentRouter().update(text, true);
/** Every partial, then the last text again as final. Returns what each step committed. */
const stream = (...partials) => {
  const router = new IntentRouter();
  const steps = partials.map((text) => router.update(text, false));
  steps.push(router.update(partials.at(-1), true));
  return steps;
};

test("a complete command commits when the utterance is final", () => {
  for (const [text, name] of [
    ["open notepad", "notepad"],
    ["Open Notepad.", "notepad"],
    ["please open the notepad app", "notepad"],
    ["hey BitBot, can you open Brave please", "brave"],
    ["launch visual studio code", "visual studio code"],
    ["Brave kholo", "brave"],
    ["brave ko kholo", "brave"],
    ["Brave khol do", "brave"],
    ["zara notepad kholiye", "notepad"],
    ["Chrome open karo", "chrome"],
    ["notepad open kar do", "notepad"],
    ["Brave खोलो", "brave"],
    ["ब्रेव खोलो", "brave"],
    ["नोटपैड खोल दो।", "notepad"],
  ])
    assert.deepEqual(final(text), [name], text);
});

test("Brave opens while the user is still speaking the rest of the request", () => {
  assert.deepEqual(
    stream(
      "Bra",
      "Brave",
      "Brave kholo",
      "Brave kholo aur",
      "Brave kholo aur YouTube",
      "Brave kholo aur YouTube pe lo-fi chalao",
    ),
    [[], [], [], [], ["brave"], [], []],
  );
});

test("a partial that could still change meaning never commits", () => {
  for (const text of [
    "open",
    "open note",
    "open notepad",
    "Brave",
    "Brave kholo",
    "Brave kholo aur",
    "open notepad and",
    "open notepad,",
    "open notepad.",
  ])
    assert.deepEqual(new IntentRouter().update(text, false), [], text);
});

test("an incomplete final phrase never commits", () => {
  for (const text of [
    "open",
    "open the",
    "please open",
    "kholo",
    "Brave",
    "Brave ko",
    "Brave khol",
    "open notepad and",
    "Brave kholo aur",
    "",
    " ",
    "…",
  ])
    assert.deepEqual(final(text), [], JSON.stringify(text));
});

test("a negated, corrected or questioned command never commits", () => {
  for (const text of [
    "Brave mat kholo",
    "Brave kholo mat",
    "Brave nahi kholna",
    "Brave na kholo",
    "ब्रेव मत खोलो",
    "don't open Brave",
    "Don’t open Brave",
    "do not open notepad",
    "never open notepad",
    "open notepad, no wait",
    "open notepad, no, open Brave",
    "Brave kholo, nahi Chrome kholo",
    "open notepad. Actually don't",
    "open Brave but only after lunch",
    "open Brave, but only after lunch",
    "open notepad?",
    "should I open notepad",
    "if it rains, open notepad",
    "agar time ho to Brave kholo",
    "tomorrow open notepad",
    "he said open notepad",
  ]) {
    assert.deepEqual(final(text), [], text);
    // The same words arriving one at a time.
    const words = text.split(" ");
    const router = new IntentRouter();
    for (let i = 1; i <= words.length; i++)
      assert.deepEqual(router.update(words.slice(0, i).join(" "), false), [], `${text} @${i}`);
  }
});

test("ambiguous or non-app targets are left to the model", () => {
  for (const text of [
    "open notepad and calculator",
    "open it",
    "open the file",
    "open that window",
    "open a new tab",
    "open my mail",
    "open report in word",
    "open C:\\Windows\\System32\\cmd.exe",
    "open notepad plus plus and some other very long name",
    "YouTube pe gaana chalao",
    "gaana chalao",
    "darwaza ke bahar wala kholo",
    "wo kholo",
    "play some music and open notepad",
    "open vs",
  ])
    assert.deepEqual(final(text), [], text);
});

test("several complete commands commit in order, each once", () => {
  assert.deepEqual(final("open notepad and open brave"), ["notepad", "brave"]);
  assert.deepEqual(
    stream(
      "open notepad and open",
      "open notepad and open brave",
      "open notepad and open brave then write hello",
    ),
    [["notepad"], [], ["brave"], []],
  );
});

test("revised partials never commit the same clause or the same app twice", () => {
  assert.deepEqual(
    stream(
      "Brave kholo aur kuch",
      "brave, kholo aur kuch",
      "Brave kholo aur kuch gaana",
      "Hey Brave kholo aur kuch gaana chalao",
      "Notepad kholo aur kuch gaana chalao",
    ),
    [["brave"], [], [], [], [], []],
  );
  assert.deepEqual(final("open brave. open brave"), ["brave"]);
});

test("after reset a new utterance may ask again", () => {
  const router = new IntentRouter();
  assert.deepEqual(router.update("open notepad", true), ["notepad"]);
  assert.deepEqual(router.update("open notepad", true), []);
  router.reset();
  assert.deepEqual(router.update("open notepad", true), ["notepad"]);
});
