/**
 * Spoken Stop (#97). An utterance is Stop only when nothing but a stop phrase
 * is left once greetings and fillers are taken off: "ruko" and "please stop"
 * are; "stop the music", "cancel my meeting" and "don't stop" are requests.
 */

import { words } from "./words";

const PHRASES: string[][] = [
  "stop",
  "stop it",
  "stop that",
  "stop this",
  "stop now",
  "stop talking",
  "stop karo",
  "stop kar do",
  "cancel",
  "cancel it",
  "cancel that",
  "cancel karo",
  "cancel kar do",
  "ruko",
  "rukiye",
  "ruk jao",
  "ruk jaao",
  "ruk ja",
  "ruk jaiye",
  "roko",
  "rok do",
  "band karo",
  "band kar do",
  "band kardo",
  "stop kardo",
  "cancel kardo",
  "bandh karo",
  "bas karo",
  "thehro",
  "band kijiye",
]
  .map((phrase) => phrase.split(" "))
  .sort((a, b) => b.length - a.length);

const FILLERS = new Set(
  "hey hi ok okay please plz bitbot arre are arey bas yaar bhai abhi now oh".split(" "),
);

export function isStopPhrase(text: string): boolean {
  const said = words(text);
  let at = 0;
  let stopped = false;
  while (at < said.length) {
    const phrase = PHRASES.find((p) => p.every((word, i) => said[at + i] === word));
    if (phrase) {
      stopped = true;
      at += phrase.length;
    } else if (FILLERS.has(said[at]!)) at++;
    // Recognisers also write the name as two words.
    else if (said[at] === "bit" && said[at + 1] === "bot") at += 2;
    // After the stop word "na" insists ("ruko na"); before it, it negates.
    else if (stopped && said[at] === "na") at++;
    else return false;
  }
  return stopped;
}
