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
      "Brave kholo aur YouTube pe lo-fi chalao awaaz ke saath",
    ),
    [[], [], [], [], [], ["brave"], [], []],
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
      "open notepad and open brave then write",
    ),
    [[], ["notepad"], [], []],
  );
});

test("revised partials never commit the same clause or the same app twice", () => {
  assert.deepEqual(
    stream(
      "Brave kholo aur gaana chalao",
      "brave, kholo aur gaana chalao",
      "Brave kholo aur gaana chalao phir",
      "Hey Brave kholo aur gaana chalao",
      "Notepad kholo aur gaana chalao",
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

// Written from what people say after changing their mind, not from the router's
// word lists: a phrase it has never seen must also count as "not a command".
const AFTERTHOUGHTS = [
  "Brave kholo, abhi nahi",
  "Brave kholo, bilkul mat",
  "Brave kholo abhi nahi",
  "Brave kholo, ruk jao",
  "Brave kholo, usne bola",
  "Brave kholo. Aisa usne bola",
  "Brave kholo, chhodo",
  "Brave kholo, rehne do",
  "Brave kholo, baad mein dekhte hain",
  "Brave kholo, band karo",
  "Brave kholo, galti se bol diya",
  "Brave kholo, woh wala nahi",
  "Brave kholo, kaise karte hain",
  "ब्रेव खोलो, लेकिन अभी नहीं",
  "ब्रेव खोलो, अगर टाइम हो",
  "ब्रेव खोलो, रहने दो",
  "ब्रेव खोलो, उसने बोला",
  "ब्रेव खोलो, सॉरी",
  "ब्रेव खोलो, थोड़ी देर में",
  "ब्रेव खोलो और यूट्यूब चलाओ, मगर बाद में",
  "open notepad, please don't",
  "open notepad, oh no",
  "open notepad, ok no",
  "open notepad, or maybe not",
  "open notepad, hold on",
  "open notepad, forget it",
  "open notepad, leave it",
  "open notepad, scrap that",
  "open notepad, on second thought",
  "open notepad, I mean chrome",
  "open notepad, my bad",
  "open notepad, wrong one",
  "open notepad, he said",
  "open notepad. She told me that",
  "open notepad, how do I do that",
  "open notepad, is that a real command",
  "open notepad, that is what it says",
  "open notepad, let me think",
  "open notepad, start over",
  "open notepad, close it",
  "open notepad, give me a second",
  "open notepad, just kidding",
  "open notepad, open",
  "open notepad, open brave, he whispered",
  "open notepad, open brave, scratch that",
  "open notepad and write hello, no wait",
  "open notepad, open brave?",
  "open notepad... open brave",
  "open notepad...",
  "open notepad..",
  "open notepad…",
  '"Open notepad", is that what you said',
];

test("anything after a command that is not itself a command leaves it to the model", () => {
  for (const text of AFTERTHOUGHTS) assert.deepEqual(final(text), [], text);
});

test("while it is being spoken, an afterthought never lets the command before it through", () => {
  for (const text of AFTERTHOUGHTS) {
    // Two real commands followed by a retraction have already been given; see the header.
    if (/open brave,|hello,|चलाओ/.test(text)) continue;
    const router = new IntentRouter();
    const words = text.split(" ");
    for (let i = 1; i <= words.length; i++)
      assert.deepEqual(router.update(words.slice(0, i).join(" "), false), [], `${text} @${i}`);
  }
});

test("polite words after a command do not hide it", () => {
  for (const text of ["open notepad, please", "Brave kholo, please.", "Notepad kholo, jaldi"])
    assert.equal(final(text).length, 1, text);
});

test("a command followed by another command commits", () => {
  for (const [text, names] of [
    ["open notepad and write hello", ["notepad"]],
    ["open notepad, then type my name", ["notepad"]],
    ["Brave kholo aur YouTube pe lo-fi chalao", ["brave"]],
    ["ब्रेव खोलो और यूट्यूब चलाओ", ["brave"]],
    ["Brave kholo, Chrome kholo", ["brave", "chrome"]],
  ])
    assert.deepEqual(final(text), names, text);
});
