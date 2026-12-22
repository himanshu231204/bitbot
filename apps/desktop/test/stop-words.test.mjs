// Spoken Stop: only when the whole utterance is a stop word (#97).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const { isStopPhrase } = createRequire(import.meta.url)(join(app, "dist/main/voice/stop-words.js"));

const STOP = [
  "stop",
  "Stop.",
  "STOP!",
  "stop stop stop",
  "Bit bot, stop",
  "band kardo",
  "stop kardo",
  "cancel kardo",
  "ruko na",
  "band karo na yaar",
  "bas karo",
  "बस करो",
  "thehro",
  "ठहरो",
  "stop it",
  "please stop",
  "okay, stop",
  "BitBot, stop",
  "hey bitbot stop",
  "cancel",
  "cancel that",
  "ruko",
  "arre ruko",
  "ruko ruko",
  "ruk jao",
  "ruk ja",
  "Ruk jaiye.",
  "band karo",
  "bas band karo",
  "rok do",
  "रुको",
  "रुको।",
  "रुक जाओ",
  "बंद करो",
  "बन्द करो",
  "रोको",
];

const NOT_STOP = [
  "",
  "   ",
  "...",
  "please",
  "bitbot",
  "stop the music",
  "cancel my meeting",
  "don't stop",
  "do not stop",
  "mat ruko",
  "मत रुको",
  "gaana band karo",
  "music band karo",
  "stop and open notepad",
  "ruko mat",
  "na ruko",
  "ruko na mat",
  "gaana band kardo",
  "stop na the music",
  "bit bot",
  "a bit stop",
  "stop the bot",
  "bas",
  "na",
  "how do I stop a process",
  "non-stop",
  "stopwatch",
  "bus stop",
  "band",
  "ruk",
  "cancel karo meeting",
  "unstoppable",
];

test("a whole-utterance stop word is Stop in English, Hinglish and Hindi", () => {
  for (const text of STOP) assert.equal(isStopPhrase(text), true, text);
});

test("a stop word inside a request, or negated, is not Stop", () => {
  for (const text of NOT_STOP) assert.equal(isStopPhrase(text), false, JSON.stringify(text));
});
