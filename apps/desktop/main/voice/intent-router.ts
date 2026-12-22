/**
 * The local fast path's intent router (#96): finds complete, unambiguous
 * "open <app>" commands in a transcript while it is still being spoken.
 *
 * Pure text in, app names out. It never opens anything; the caller sends the
 * name through the same open_app check, consent and allowlist as a proposal
 * from the model.
 *
 * It works from what it knows, not from a list of things that go wrong. A
 * command counts only when everything around it is understood too: each clause
 * after it must be another command, or only polite words, and no word anywhere
 * in the utterance may negate, delay, question or report it. "Open notepad,
 * scrap that" is left to the model because "scrap that" is not a command.
 *
 * In a partial transcript a command commits only once another command has
 * followed it ("open notepad and write..."). Otherwise it waits until the
 * utterance is final or the user pauses. What remains: a retraction that comes
 * after a second command, or after the pause, is too late for this router.
 */

import { isPunctuation, tokenize } from "./words";

const set = (list: string) => new Set(list.split(" "));

/** Words before a command that do not change it. */
const OPENERS = set(
  "hey hi hello ok okay please plz bitbot now just zara jara arre arey acha accha haan yes",
);
const ASKS = [
  ["can", "you"],
  ["could", "you"],
  ["will", "you"],
  ["would", "you"],
];
const CLOSERS = set("please plz now abhi jaldi yaar bhai");
const OPEN_VERBS = set("open launch");
/** Verb-final commands: "Brave kholo", "Chrome open kar do". */
const HINDI_VERBS = [
  "khol do",
  "khol dijiye",
  "kholo",
  "kholdo",
  "kholiye",
  "open karo",
  "open kar do",
  "open kardo",
  "open kijiye",
  "launch karo",
  "launch kar do",
]
  .map((verb) => verb.split(" "))
  .sort((a, b) => b.length - a.length);

/** Other verb-final commands, so "Brave kholo aur YouTube chalao" is two commands. */
const OTHER_HINDI_VERBS = [
  "chalao",
  "chala do",
  "bajao",
  "baja do",
  "likho",
  "likh do",
  "banao",
  "bana do",
  "dikhao",
  "dikha do",
  "dhundo",
  "search karo",
  "play karo",
  "type karo",
].map((verb) => verb.split(" "));
/** Commands that take free text, which may itself hold commas and joining words. */
const TEXT_VERBS = set("play search type write draw create calculate");

/** After one of these the clause before is finished. */
const JOINERS = set("aur phir fir then");
/**
 * Any of these, anywhere, may negate, take back, delay, limit, question or
 * report the command. The clause rule above does most of the work; this catches
 * the ones inside a clause that otherwise looks like a command.
 */
const UNSAFE = set(
  "no nope nah not nahi nahin nahii nai na mat dont wont cant cannot never without " +
    "wait ruko ruk rukiye rukna roko rok hold stop cancel band bandh close quit exit undo leave forget skip " +
    "actually sorry instead rather mean meant kidding joking joke but lekin magar matlab except rehne " +
    "chhodo chodo maybe perhaps shayad or ya only unless until till if whether agar jab when while " +
    "after before later baad pehle kal tomorrow tonight " +
    "how what why who which whose where kaise kya kyu kyun kaun kahan " +
    "said says say saying told asked bola bole boli bolta bolti kaha kehta kehti",
);
/** Words that are not part of an app's name: references, places, conditions, other verbs. */
const NOT_A_NAME = set(
  "it this that these those them one ones wo woh vo ye yeh isko usko ise use something anything " +
    "a an my your our new last next previous same other another file files folder folders tab tabs " +
    "window windows door page pages link links email emails mail message messages document documents " +
    "website site url image photo video song music gaana " +
    "in on at to of for from with by into mein me pe par se ka ke ki ko wala wali and or ya aur then phir fir " +
    "if agar jab when whenever while unless until after before baad pehle later tomorrow today kal aaj but lekin only " +
    "no not nahi nahin na mat dont do never without " +
    "should would could can will kya kyu kyun kaise how why what which who kaun " +
    "open launch start karo kar kholo khol close band stop cancel play chalao he she they said i we you",
);
const NAME_WORD = /^[a-z0-9][a-z0-9+&-]*$/;
const MAX_NAME_WORDS = 3;
/** The launcher also matches the start of a name, so very short ones say too little. */
const MIN_NAME_LENGTH = 3;
const MAX_NAME_LENGTH = 40;

export class IntentRouter {
  /** How many commands of this utterance were passed on. */
  private committed = 0;
  private readonly apps = new Set<string>();

  /** The next utterance starts from nothing. */
  reset(): void {
    this.committed = 0;
    this.apps.clear();
  }

  /**
   * The utterance so far. `final` means nothing more is coming for now. Returns
   * the apps to open that no earlier update returned.
   */
  update(text: string, final: boolean): string[] {
    const found: string[] = [];
    let command = 0;
    for (const app of commands(tokenize(text), final)) {
      if (command++ < this.committed) continue;
      this.committed = command;
      if (this.apps.has(app)) continue;
      this.apps.add(app);
      found.push(app);
    }
    return found;
  }
}

/** The apps to open, in order, or none when any part of the utterance is in doubt. */
function commands(tokens: string[], final: boolean): string[] {
  if (tokens.some((token) => UNSAFE.has(token))) return [];
  const clauses = split(tokens).filter((clause) => !clause.every(isPolite));
  const apps: string[] = [];
  for (const [i, clause] of clauses.entries()) {
    const app = appToOpen(clause);
    if (app === null) {
      // Free text runs to the end of the utterance. It was asked for only if
      // everything before it was understood, so the commands so far stand.
      if (takesText(clause)) return apps;
      if (!isOtherCommand(clause)) return [];
    } else if (final || i < clauses.length - 1) apps.push(app);
  }
  return apps;
}

/** The clauses. One that trails off, asks or is left open keeps the mark, so it matches nothing. */
function split(tokens: string[]): string[][] {
  const clauses: string[][] = [];
  let current: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    let end = i;
    while (end < tokens.length && isJoin(tokens[end]!)) end++;
    if (end === i) {
      current.push(tokens[i++]!);
      continue;
    }
    const joins = tokens.slice(i, end);
    const next = tokens[end];
    // "?" asks about the command and "..." trails off before saying more.
    current.push(...joins.filter((join) => /[?…]|\.\./u.test(join)));
    // A joining word or comma at the end promises more.
    if (next === undefined) current.push(...joins.filter((join) => !/^[.!।]$/u.test(join)));
    // "and" also appears in names and lists; it joins commands only before a new one.
    else if (joins.every((join) => join === "and") && !startsCommand(next)) current.push("and");
    else {
      clauses.push(current);
      current = [];
    }
    i = end;
  }
  if (current.length > 0) clauses.push(current);
  return clauses;
}

function isJoin(token: string): boolean {
  return token === "and" || JOINERS.has(token) || isPunctuation(token);
}

function isPolite(token: string): boolean {
  return OPENERS.has(token) || CLOSERS.has(token);
}

function startsCommand(token: string): boolean {
  return OPEN_VERBS.has(token) || TEXT_VERBS.has(token);
}

function withoutOpeners(tokens: string[]): string[] {
  let said = tokens;
  for (;;) {
    if (OPENERS.has(said[0]!)) said = said.slice(1);
    else if (ASKS.some((ask) => ask.every((word, i) => said[i] === word))) said = said.slice(2);
    else return said;
  }
}

/** "write hello": a known verb with something to act on. */
function takesText(clause: string[]): boolean {
  const said = withoutOpeners(clause);
  return TEXT_VERBS.has(said[0]!) && said.length > 1 && said.every((word) => !isPunctuation(word));
}

/** "YouTube pe lo-fi chalao". */
function isOtherCommand(clause: string[]): boolean {
  const said = [...clause];
  while (CLOSERS.has(said.at(-1)!)) said.pop();
  return OTHER_HINDI_VERBS.some((verb) => said.length > verb.length && endsWith(said, verb));
}

function endsWith(said: string[], verb: string[]): boolean {
  return verb.every((word, i) => said[said.length - verb.length + i] === word);
}

/** The app this whole clause asks to open, or null for anything else. */
function appToOpen(tokens: string[]): string | null {
  const said = [...withoutOpeners(tokens)];
  while (CLOSERS.has(said.at(-1)!)) said.pop();
  let name: string[] | null = null;
  if (OPEN_VERBS.has(said[0]!)) {
    name = said.slice(1);
    if (name[0] === "up") name = name.slice(1);
    if (name[0] === "the") name = name.slice(1);
  } else {
    const verb = HINDI_VERBS.find((v) => endsWith(said, v));
    if (!verb) return null;
    name = said.slice(0, -verb.length);
    while (CLOSERS.has(name.at(-1)!) || OPENERS.has(name.at(-1)!)) name.pop();
    if (name.at(-1) === "ko") name.pop();
  }
  if (name.at(-1) === "app" || name.at(-1) === "application") name.pop();
  if (name.length === 0 || name.length > MAX_NAME_WORDS) return null;
  if (name.some((word) => NOT_A_NAME.has(word) || !NAME_WORD.test(word))) return null;
  const app = name.join(" ");
  return app.length >= MIN_NAME_LENGTH && app.length <= MAX_NAME_LENGTH ? app : null;
}
