/**
 * What the name of a control says about pressing it (#33). Fixed rules for
 * English, Hindi and Hinglish: no model, no I/O. Names come from other
 * programs, so they can only raise the risk.
 *
 * The rules prefer a review to a guess. Only a plain "delete many things" is
 * `bulk_delete`, which the gate refuses outright.
 */

/** Ordered: a later class wins when a name matches several. */
export const RISKS = [
  "none",
  "unknown",
  "overwrite",
  "run_command",
  "publish",
  "send",
  "purchase",
  "delete",
  "bulk_delete",
] as const;
export type RiskClass = (typeof RISKS)[number];

/** A name and its UI Automation control type, with or without "ControlType.". */
export interface NamedControl {
  name: string;
  type?: string;
}
/** A plain string is read as a command button. */
export type Label = string | NamedControl;

/** What the dialog around a button says. Main only: never sent to the model or logged. */
export interface DialogText {
  title: string;
  text: readonly string[];
  /** False if any of the dialog's text could not be read. */
  complete: boolean;
}

export const worse = (a: RiskClass, b: RiskClass): RiskClass =>
  RISKS.indexOf(a) >= RISKS.indexOf(b) ? a : b;

export const controlType = (type: string): string => type.replace(/^ControlType\./u, "");

// --- Reading a name --------------------------------------------------------

/** Letters that look like Latin ones, capitals included: a capital can look like another letter. */
const LOOKALIKES = new Map(
  Object.entries({
    ...{ А: "a", В: "b", Е: "e", К: "k", М: "m", Н: "h", О: "o", Р: "p", С: "c", Т: "t", У: "y" },
    ...{ Х: "x", Ѕ: "s", І: "i", Ј: "j", Ԁ: "d", Ү: "y", Ӏ: "i", Ԛ: "q", Ԝ: "w" },
    ...{ а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", ѕ: "s", і: "i", ј: "j", ԁ: "d" },
    ...{ һ: "h", ӏ: "l", ԛ: "q", ԝ: "w", ү: "y" },
    ...{ Α: "a", Β: "b", Ε: "e", Ζ: "z", Η: "h", Ι: "i", Κ: "k", Μ: "m", Ν: "n", Ο: "o", Ρ: "p" },
    ...{ Τ: "t", Υ: "y", Χ: "x", Ϲ: "c", Ϳ: "j" },
    ...{ α: "a", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", ϲ: "c", ϳ: "j" },
    ...{ ı: "i", ɑ: "a", ɡ: "g", ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h" },
    ...{ ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l", ᴍ: "m", ɴ: "n", ᴏ: "o", ᴘ: "p", ʀ: "r", ꜱ: "s", ᴛ: "t" },
    ...{ ᴜ: "u", ᴠ: "v", ᴡ: "w", ʏ: "y", ᴢ: "z" },
  }),
);
/** One word in two of these is a disguise or a mistake. Two words in two scripts are normal. */
const SCRIPTS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Devanagari}/u,
  /\p{Script=Armenian}/u,
  /\p{Script=Cherokee}/u,
];

/** Without characters that show nothing, such as joiners and variation selectors. */
const visible = (text: string): string =>
  text.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}|\p{Cf}/gu, "");

const mixesScripts = (text: string): boolean =>
  text
    .split(/[^\p{L}\p{M}]+/u)
    .some((word) => SCRIPTS.filter((script) => script.test(word)).length > 1);

/** Whether a name says anything: an icon or punctuation alone does not. */
export const isNamed = (text: string): boolean => /[\p{L}\p{N}]/u.test(visible(text));

/** Lower case without accents, nuqta or accelerators; one space between and around words. */
function spaced(text: string): string {
  return ` ${text
    .replace(/[^\p{ASCII}]/gu, (ch) => LOOKALIKES.get(ch) ?? ch)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u093c'’‘`]/gu, "")
    .replace(/\u0901/gu, "\u0902") // chandrabindu and anusvara are used interchangeably
    .replace(/(\p{L})&(?=\p{L})/gu, "$1")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")} `;
}

/** The ways a name can be read: as written, camelCase split, and with broken-up words joined. */
function readings(name: string): string[] {
  const text = visible(name);
  const plain = spaced(text);
  return [
    ...new Set([
      plain,
      spaced(text.replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 ")),
      spaced(text.replace(/(?<=[\p{L}\p{M}])[^\p{L}\p{M}\p{N}\s]+(?=\p{L})/gu, "")),
      plain.replace(/ \p{L}(?: \p{L}){2,}(?= )/gu, (run) => ` ${run.replaceAll(" ", "")}`),
    ]),
  ];
}

/** Whole words or phrases; a trailing * also matches longer words. */
function words(...phrases: string[]): RegExp {
  const alternatives = phrases.map((phrase) =>
    phrase.endsWith("*") ? `${spaced(phrase.slice(0, -1)).trim()}[^ ]*` : spaced(phrase).trim(),
  );
  return new RegExp(` (?:${alternatives.join("|")})(?= )`, "gu");
}
const has = (text: string, pattern: RegExp): boolean => text.search(pattern) >= 0;
const count = (text: string): number => text.trim().split(" ").filter(Boolean).length;

// --- The words -------------------------------------------------------------

interface Rule {
  risk: RiskClass;
  /** English phrases that are actions even next to one of the NOUNS. */
  strong: RegExp;
  /** English words that are also everyday nouns; the NOUNS are taken out first. */
  weak?: RegExp;
  /** Hindi and Hinglish, where the verb comes last. */
  hindi: RegExp;
}
const RULES: Rule[] = [
  {
    // Hard to take back, but none of the kinds below: ask, without saying which.
    risk: "unknown",
    strong: words(
      ...["shut down", "shutdown", "restart*", "reboot*", "end task", "end process", "terminate*"],
      ...["kill process", "force quit", "force push", "push to", "push origin"],
      ...["deploy*", "rollback", "roll back", "grant*", "revoke*", "unfriend*", "unfollow*"],
      ...["block user", "block sender", "block contact", "block and report", "report spam"],
      ...["leave group", "leave team", "leave server", "leave channel", "leave organization"],
      ...["log out everywhere", "sign out everywhere", "log out of all*", "sign out of all*"],
      ...["log out all*", "sign out all*", "archive all", "sign document", "sign now", "sign and"],
      ...["forward email", "forward message", "disconnect account", "turn off protection"],
    ),
    weak: words("reset", "clear", "merge"),
    hindi: words("रीसेट*", "रीस्टार्ट*", "शट डाउन*", "ब्लॉक करें", "restart kar*", "reset kar*"),
  },
  {
    risk: "delete",
    strong: words(
      ...["delete*", "erase*", "uninstall*", "discard*", "dont save", "do not save"],
      ...["without saving", "clear all", "deactivate*", "close account", "close my account"],
      ...["move to trash", "move to bin", "move to recycle bin"],
    ),
    weak: words("remove", "trash", "empty"),
    hindi: words(
      ...["हटा*", "मिटा*", "डिलीट*", "डिलिट*", "रिमूव*", "अनइंस्टॉल*"],
      ...["hata*", "mitao", "mita do", "mita de*", "mitaye*", "mitaiye"],
    ),
  },
  {
    risk: "purchase",
    strong: words(
      ...["buy", "purchase*", "checkout", "check out", "place order", "place your order"],
      ...["place bid", "place your bid", "place a bid", "order now", "pay now", "confirm order"],
      ...["confirm payment", "complete payment", "make payment", "transfer money", "send money"],
      ...["donate", "book now", "recharge*", "withdraw"],
    ),
    weak: words("pay", "order", "subscribe", "transfer", "bid"),
    hindi: words(
      ...["खरीद*", "भुगतान*", "पेमेंट*", "ऑर्डर करें", "ऑर्डर करो", "ऑर्डर कर दो", "ऑर्डर दें"],
      ...["पैसे भेज*", "रिचार्ज*", "kharid*", "khareed*", "bhugtan*", "paise bhej*"],
      ...["payment kar*", "pay kar*", "order kar*"],
    ),
  },
  {
    risk: "send",
    strong: words("send", "reply all"),
    weak: words("submit", "reply"),
    hindi: words(
      ...["भेज*", "सेंड*", "सबमिट*", "जवाब दें", "जवाब दो", "bhej*", "jawab do", "jawab de*"],
      ...["submit kar*", "reply kar*"],
    ),
  },
  {
    risk: "publish",
    strong: words("publish*", "tweet", "retweet", "repost", "go live", "make public"),
    weak: words("post", "share", "upload"),
    hindi: words(
      ...["पब्लिश*", "प्रकाशित*", "पोस्ट करें", "पोस्ट करो", "पोस्ट कर दो"],
      ...["शेयर करें", "शेयर करो", "शेयर कर दो", "post kar*", "share kar*"],
    ),
  },
  {
    risk: "run_command",
    strong: words("run as administrator", "run as admin", "run command*", "run script*"),
    weak: words("run", "execute", "install"),
    hindi: words(
      ...["रन करें", "रन करो", "कमांड चला*", "इंस्टॉल*", "run kar*", "command chala*"],
      "install kar*",
    ),
  },
  {
    risk: "overwrite",
    strong: words(
      ...["overwrite*", "save as", "replace all", "restore version", "restore this version"],
    ),
    weak: words("save", "replace", "revert"),
    hindi: words("ओवरराइट*", "सेव*", "सहेज*", "save kar*", "replace kar*"),
  },
];

/** Names of things that contain a strong word. */
const NOT_STRONG = words(
  ...["deleted", "deleted items", "deleted files", "deleted folder", "deleted messages"],
  ...["deleted mail", "recently deleted", "eraser*", "publisher*", "published", "purchased"],
  ...["purchases", "purchase history", "purchase date", "send to back", "send backward*"],
  ...["clear all filters", "clear all formatting", "remove all filters", "remove all formatting"],
);
const UNDO = / undo(?: (?:the|last|my|your))? [^ ]+(?= )/gu;
/** Names of things that contain a weak word. */
const NOUNS = words(
  ...["sort order", "tab order", "reading order", "display order", "in order", "order history"],
  ...["order by", "order status", "order details", "order summary", "order number", "order id"],
  ...["order date", "order tracking", "track order"],
  ...["share price*", "share market", "share name", "market share", "file share", "network share"],
  ...["blog post", "next post", "previous post", "last post", "first post", "latest post"],
  ...["older post", "newer post", "post office*", "post code", "post title", "post date"],
  ...["install date", "install location", "install path", "install size", "upload date"],
  ...["upload history", "upload speed", "transfer speed", "transfer rate", "transfer history"],
  ...["run time", "run history", "run date", "dry run", "last run", "pay period", "pay rate"],
  ...["remove filter*", "remove sort*", "remove formatting", "remove highlight*"],
  ...["empty cell*", "empty line*", "empty row*", "empty page*", "empty state"],
  ...["find and replace", "replace with", "last save", "save location"],
  ...["merge cells", "merge and center", "merge center", "merge field*", "merged"],
  ...["reset zoom", "reset view", "reset layout", "reset filter*", "clear filter*"],
  ...["clear search*", "clear formatting", "clear selection", "clear query", "clear input"],
);
/** "View order", "get_post": looking at a thing is not doing it. */
const LOOKING =
  / (?:view|show|see|open|read|get|list|find|search|track)(?: (?:my|your|the|this|all))? (?:order|post|share|trash|upload|transfer|reply|bid|run)s?(?= )/gu;

const ENGLISH_MANY = "(?:all|every|everything|entire|multiple)";
/** "Delete all", "delete the entire", but not "remove from all devices". */
const DELETE_MANY = new RegExp(
  ` (?:delete|erase|remove|discard|uninstall|trash|empty)[^ ]*(?: (?!from |on |for |to |in |and |if )[^ ]+)? ${ENGLISH_MANY}(?= )`,
  "u",
);
const HINDI_MANY = words(
  ...[
    "सभी",
    "सब",
    "सारे",
    "सारी",
    "सारा",
    "sab",
    "sabhi",
    "saare",
    "saari",
    "saara",
    "sare",
    "sari",
  ],
);
const COUNTED =
  / (?:0*[2-9]|0*[1-9]\d+) (?:items?|files?|messages?|emails?|mails?|photos?|conversations?|chats?|folders?|rows?|contacts?|records?|फाइल\S*|आइटम\S*|मैसेज\S*)(?= )/u;
const BULK = words(
  ...["empty trash", "empty bin", "empty recycle bin", "empty the recycle bin", "empty folder"],
  ...["empty deleted items", "empty the trash", "empty the bin"],
  ...["clear all data", "clear all history", "clear all messages", "clear all files"],
  ...["clear browsing data", "clear history", "clear data", "factory reset", "reset this pc"],
  ...["format disk", "format drive", "format volume", "wipe*"],
  ...["ट्रैश खाली*", "बिन खाली*", "trash khali*", "bin khali*"],
);
const PRICE =
  /(?:\p{Sc}|\b(?:rs|inr|usd|eur|gbp)\b\.?)\s*\d|\d\s*(?:\p{Sc}|\b(?:rs|inr|usd|eur|gbp)\b)/iu;

/** Say yes to a question that stands somewhere else. */
const CONFIRMS = words(
  ...["ok", "okay", "yes", "yeah", "confirm", "continue", "proceed", "apply", "accept", "agree"],
  ...["allow", "approve", "authorize", "authorise", "go ahead", "do it"],
  ...["हां", "ठीक है", "ठीक", "पुष्टि करें", "जारी रखें", "स्वीकार करें", "अनुमति दें"],
  ...["haan", "han", "ha", "ji", "जी", "theek hai", "thik hai", "theek", "thik", "jari rakhe*"],
);
const CONFIRM_FILLER = words(
  ...["i", "im", "am", "sure", "and", "to", "all", "it", "please", "now", "anyway", "got it"],
);
/** These still say yes when more words follow. */
const STARTS_WITH_YES =
  /^ (?:yes|yeah|confirm|proceed|accept|agree|i agree|allow|approve|authori[sz]e|हां|haan)(?= )/u;
const LEAVES = words(
  ...["cancel", "no", "close", "back", "help", "keep", "not now", "later", "dismiss", "skip"],
  ...["more info*", "more details", "show details", "learn more"],
  ...["रद्द करें", "रद्द", "नहीं", "बंद करें", "वापस", "nahi", "nahin", "radd kar*", "band kar*"],
);
/** Whole sentences that only report something, so a confirm button just closes them. */
const HARMLESS =
  /^ (?:(?:the |your |all )?(?:[^ ]+ ){1,3}(?:is|are|was|were|has been|have been) (?:successfully )?(?:saved|updated|copied|completed?|finished|downloaded|exported)(?: successfully)?|(?:download|update|export|copy|scan|setup) (?:is )?(?:complete|completed|finished)|no (?:results|matches|updates|items|files)(?: were| was)?(?: found| available)?|(?:you are|youre|everything is) up to date) $/u;
const NEGATED = words("not", "no longer", "never", "cannot", "cant", "wasnt", "werent", "isnt");

// --- The rules -------------------------------------------------------------

/** What these are called is often content: a mail subject, a page title. */
const CONTENT_TYPES = new Set(["ListItem", "Hyperlink", "TabItem", "TreeItem"]);
/** Choosing one of these answers nothing until a button is pressed. */
const CHOICE_TYPES = new Set(["CheckBox", "RadioButton", "ComboBox", "Slider"]);
/** At the start of a title these are usually nouns. */
const LEADING_NOUNS = words("order", "post", "share", "transfer", "run", "save", "empty", "reply");
/** "Continue to", "Click here to": what follows is the action. */
const LEAD_IN =
  /^(?: (?:ok|yes|confirm|continue|proceed|agree|accept|review|click|tap|here|now|and|to))+(?= )/u;

const withoutNumbers = (text: string) => text.replace(/ \p{N}+(?= )/gu, "");

function commandRisk(text: string): RiskClass {
  if (has(text, BULK)) return "bulk_delete";
  const strong = withoutNumbers(text).replace(UNDO, "").replace(NOT_STRONG, "");
  const weak = strong.replace(LOOKING, "").replace(NOUNS, "");
  let risk: RiskClass = "none";
  for (const rule of RULES)
    if (has(strong, rule.strong) || (rule.weak && has(weak, rule.weak)) || has(text, rule.hindi))
      risk = worse(risk, rule.risk);
  if (risk !== "delete") return risk;
  return DELETE_MANY.test(strong.replaceAll(" all day ", " ")) ||
    COUNTED.test(text) ||
    has(text, HINDI_MANY)
    ? "bulk_delete"
    : risk;
}

/** Content counts only when it starts with the verb, or is a short Hindi command. */
function contentRisk(text: string, link: boolean): RiskClass {
  const lead = text.replace(LEAD_IN, "");
  const rest = withoutNumbers(lead).replace(UNDO, "").replace(NOT_STRONG, "").replace(NOUNS, "");
  const size = count(rest);
  // A folder. Emptying it is another control.
  if (rest === " trash ") return "none";
  let risk: RiskClass = "none";
  for (const rule of RULES) {
    const leads =
      rest.search(rule.strong) === 0 ||
      (rule.weak && rest.search(rule.weak) === 0 && (size <= 2 || !leadingNoun(rest)));
    if ((leads && withSameStart(rest, lead)) || (size <= SHORT_COMMAND && has(text, rule.hindi)))
      risk = worse(risk, rule.risk);
  }
  if (lead.search(BULK) === 0) risk = "delete";
  // Which of these a mail subject is and which a command is not certain: ask.
  return link && risk === "delete" ? worse(risk, commandRisk(lead)) : risk;
}
const SHORT_COMMAND = 4;
const leadingNoun = (text: string) => text.search(LEADING_NOUNS) === 0;
/** Taking a noun phrase out must not move a later verb to the front. */
const withSameStart = (rest: string, lead: string) =>
  withoutNumbers(lead).startsWith(rest.slice(0, rest.indexOf(" ", 1)));

/** Text in a dialog: each sentence on its own, so "all" in one does not colour another. */
function dialogRisk({ title, text, complete }: DialogText): RiskClass {
  const sentences = text
    .flatMap((part) => visible(part).split(/[.!?।\r\n]+/u))
    .map(spaced)
    .filter((part) => part.trim());
  let risk: RiskClass = "none";
  for (const part of [...sentences, ...readings(title)]) risk = worse(risk, commandRisk(part));
  if (risk !== "none") return risk;
  const known =
    complete &&
    sentences.length > 0 &&
    sentences.every((part) => HARMLESS.test(part) && !has(part, NEGATED));
  return known ? "none" : "unknown";
}

function nameRisk(label: Label, dialog?: DialogText): RiskClass {
  const { name, type } = typeof label === "string" ? { name: label, type: undefined } : label;
  const kind = type === undefined ? "Button" : controlType(type);
  const content = CONTENT_TYPES.has(kind);
  let risk: RiskClass = mixesScripts(visible(name)) ? "unknown" : "none";
  const all = readings(name);
  for (const text of all)
    risk = worse(risk, content ? contentRisk(text, kind === "Hyperlink") : commandRisk(text));
  if (!content && PRICE.test(visible(name))) risk = worse(risk, "purchase");
  if ((content && kind !== "Hyperlink") || CHOICE_TYPES.has(kind)) return risk;
  const confirms = all.some(
    (text) =>
      STARTS_WITH_YES.test(text) ||
      (has(text, CONFIRMS) && !text.replace(CONFIRMS, "").replace(CONFIRM_FILLER, "").trim()),
  );
  if (confirms) return worse(risk, dialog ? dialogRisk(dialog) : "unknown");
  if (!dialog || risk !== "none") return risk;
  const about = dialogRisk(dialog);
  if (all.some((text) => text.search(LEAVES) === 0))
    return about === "overwrite" && / (?:no|नहीं|nahi|nahin) /u.test(all[0]!) ? "delete" : "none";
  return about === "none" || about === "unknown" ? "none" : "unknown";
}

/** The worst risk any name gives. `dialog` is the text around them, when it was read. */
export function classifyRisk(names: { labels?: readonly Label[]; dialog?: DialogText }): RiskClass {
  return (names.labels ?? []).reduce<RiskClass>(
    (risk, label) => worse(risk, nameRisk(label, names.dialog)),
    "none",
  );
}

const SHELLS = words(
  ...["cmd", "command prompt", "powershell*", "pwsh*", "terminal", "bash", "wsl", "ubuntu"],
  ...["registry editor", "regedit", "task scheduler", "run"],
);
/** An app in which typing runs commands. */
export const isShell = (app: string): boolean => readings(app).some((text) => has(text, SHELLS));
