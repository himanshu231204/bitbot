/**
 * The local fast path's intent router (#96): finds complete, unambiguous
 * "open <app>" commands in a transcript while it is still being spoken.
 *
 * Pure text in, app names out. It never opens anything; the caller sends the
 * name through the same open_app check, consent and allowlist as a proposal
 * from the model. When in doubt it returns nothing and the model handles the
 * request, so every unknown, negated, conditional or unfinished phrase is a
 * "no".
 *
 * In a partial transcript a command commits only once the next clause has
 * begun ("Brave kholo aur YouTube..."), because "Brave kholo mat" and "open
 * notepad plus plus" both start with a complete command. Otherwise it waits
 * until the utterance is final. A commit cannot be taken back if the
 * recogniser later changes words it had already reported.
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

/** After one of these the clause before is finished. */
const JOINERS = set("aur phir fir then");
/** "and" also appears inside app names and lists, so what follows must be a new command. */
const AFTER_AND = set(
  "open launch start play search go write type then show tell find make draw create read click let give help close send set put turn",
);
/** A next clause that starts like this may take back or limit the one before it. */
const TAKEBACKS = set(
  "no not nahi nahin nahii na mat dont do never wait ruko stop cancel actually sorry instead but lekin par magar matlab only unless if agar jab when after before except rehne nope",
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

interface Clause {
  tokens: string[];
  /** Something after it shows that it is finished. */
  closed: boolean;
}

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
   * The utterance so far. `final` means nothing more is coming. Returns the
   * apps to open that no earlier update returned.
   */
  update(text: string, final: boolean): string[] {
    const found: string[] = [];
    let command = 0;
    for (const clause of split(tokenize(text), final)) {
      if (clause.tokens.every((token) => OPENERS.has(token))) continue;
      const app = clause.closed ? appToOpen(clause.tokens) : null;
      // What follows a clause this router does not understand may depend on it.
      if (app === null) break;
      if (command++ < this.committed) continue;
      this.committed = command;
      if (this.apps.has(app)) continue;
      this.apps.add(app);
      found.push(app);
    }
    return found;
  }
}

function split(tokens: string[], final: boolean): Clause[] {
  const clauses: Clause[] = [];
  let current: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    let end = i;
    while (end < tokens.length && isJoin(tokens[end]!)) end++;
    if (end === i) {
      current.push(tokens[i]!);
      i++;
      continue;
    }
    const joins = tokens.slice(i, end);
    const next = tokens[end];
    // A question asks about the command; it does not give it.
    if (joins.some((join) => join.includes("?"))) current.push("?");
    if (next === undefined) {
      // A full stop ends the last sentence. A joining word or comma leaves it open.
      if (!joins.every((join) => isPunctuation(join) && !/[,;…]/u.test(join)))
        current.push(...joins);
      break;
    }
    const onlyAnd = joins.every((join) => join === "and");
    if (onlyAnd && !AFTER_AND.has(next)) {
      current.push(...joins);
    } else if (takesBack(next, !final && end === tokens.length - 1)) {
      // The rest may undo this clause, so nothing from here on is safe.
      clauses.push({ tokens: current, closed: false });
      return clauses;
    } else {
      clauses.push({ tokens: current, closed: true });
      current = [];
    }
    i = end;
  }
  if (current.length > 0) clauses.push({ tokens: current, closed: final });
  return clauses;
}

function isJoin(token: string): boolean {
  return token === "and" || JOINERS.has(token) || isPunctuation(token);
}

/** `cut` when the word is the last of a partial transcript and may be half a word. */
function takesBack(word: string, cut: boolean): boolean {
  if (TAKEBACKS.has(word)) return true;
  return cut && [...TAKEBACKS].some((takeback) => takeback.startsWith(word));
}

/** The app this whole clause asks to open, or null for anything else. */
function appToOpen(tokens: string[]): string | null {
  let said = [...tokens];
  for (;;) {
    if (OPENERS.has(said[0]!)) said = said.slice(1);
    else if (ASKS.some((ask) => ask.every((word, i) => said[i] === word))) said = said.slice(2);
    else break;
  }
  while (CLOSERS.has(said.at(-1)!)) said.pop();
  let name: string[] | null = null;
  if (OPEN_VERBS.has(said[0]!)) {
    name = said.slice(1);
    if (name[0] === "up") name = name.slice(1);
    if (name[0] === "the") name = name.slice(1);
  } else {
    const verb = HINDI_VERBS.find((v) =>
      v.every((word, i) => said[said.length - v.length + i] === word),
    );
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
