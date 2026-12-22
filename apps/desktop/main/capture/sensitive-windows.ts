/**
 * Which windows pause screen sharing (#44): built-in patterns for banking, UPI
 * and password tools, plus the user's own block list. Titles are compared here
 * and go no further: not to the worker, the model or a log.
 */

export interface WindowIdentity {
  processName: string;
  title: string;
}

/** Programs that exist to show or ask for secrets. */
const SENSITIVE_PROCESSES = new Set([
  "credentialuibroker.exe",
  "consent.exe",
  "logonui.exe",
  "lockapp.exe",
  "1password.exe",
  "bitwarden.exe",
  "dashlane.exe",
  "enpass.exe",
  "keepass.exe",
  "keepassxc.exe",
  "lastpass.exe",
  "protonpass.exe",
  "nordpass.exe",
  "keeperpasswordmanager.exe",
  "robotaskbaricon.exe",
  "robotaskbaricon-x64.exe",
]);

/**
 * Names that are clear anywhere in a title. All patterns see it lower-cased. A
 * bare "bank" is not enough: it also means a river bank or a power bank.
 */
const SENSITIVE_TITLES: RegExp[] = [
  // Any bank, by what the page does.
  /\bbanking\b|\bnetbanking\b/,
  /\bbank\b.*\b(log ?in|sign ?(in|on)|statements?|payments?|transfers?|my accounts?|accounts? (summary|overview|balance|details|login))\b/,
  /\b(log ?in|sign ?(in|on)|statements?|payments?|transfers?|my accounts?)\b.*\bbank\b/,
  /\b(small finance|payments|co-?operative) bank\b/,
  // Indian banks.
  /\bstate bank\b|\bonlinesbi\b|\byono\b/,
  /\b(hdfc|icici|axis|yes|idbi|rbl|dcb|csb|uco|union|indian|canara|federal|bandhan|indusind|idfc first|au small finance|south indian|karnataka|karur vysya|city union|tamilnad mercantile|dhanlaxmi|indian overseas|punjab national|punjab & sind|jammu & kashmir|j&k|kotak mahindra) bank\b/,
  /\bbank of (india|baroda|maharashtra)\b|\bcentral bank of india\b/,
  /\bpnb one\b|\bbob world\b|\bimobile\b/,
  // UPI: the word alone also appears in news and code, so it needs a payment word.
  /\bupi\b.*\b(pay|payments?|pin|id|collect|qr|scan|transfers?|transactions?|autopay|mandates?|lite|app)\b/,
  /\b(pay|payments?|collect|scan|transfers?|transactions?|bhim)\b.*\bupi\b|\bbhim (app|sbi pay)\b|\bbhim - making india cashless\b/,
  /\b3-?d ?secure\b/,
  // Hindi. \b does not work next to Devanagari letters.
  /बैंक|बैंकिंग|यूपीआई/,
  // Banks elsewhere.
  /\bchase (online|bank|mobile)\b|\bchase\.com\b|\bjpmorgan\b|\bbank of america\b|\bwells fargo\b/,
  /\bcitibank\b|\bciti\.com\b|\bcapital one\b|\bhsbc\b|\bbarclays\b|\b(lloyds|td|dbs) bank\b|\bnatwest\b|\bsantander\b/,
  /\bstandard chartered\b|\bdigibank\b/,
  // Password managers, on a page of theirs or an unlock prompt.
  /\b(1password|bitwarden|dashlane|enpass|keeper®?|lastpass|nordpass|proton pass|roboform)(?!\w).*\b(vaults?|password manager|passwords|log ?in|sign ?in|unlock|web app)\b/,
  /\b(vaults?|password manager|passwords|log ?in|sign ?in|unlock)\b.*\b(1password|bitwarden|dashlane|enpass|keeper|lastpass|nordpass|proton pass|roboform)\b/,
];

/** Names that count as a whole part of a title ("Paytm - Pay") or beside a money word. */
const PAYMENT_NAME =
  "phonepe|paytm|google pay|gpay|amazon pay|mobikwik|razorpay|billdesk|ccavenue|payu|cashfree|paypal|revolut|monzo|kotak|pnb|sbi|citi";
const MONEY =
  "pay|paying|payments?|checkout|gateway|transactions?|transfers?|wallet|log ?in|sign ?(?:in|on)|accounts?|balance|statements?|dashboard|overview|summary|activity|business|cards?|money";
const SENSITIVE_PARTS: RegExp[] = [
  new RegExp(`^(?:${PAYMENT_NAME}|upi)$`),
  new RegExp(`\\b(?:${PAYMENT_NAME}|dbs)\\b.*\\b(?:${MONEY})\\b`),
  new RegExp(`\\b(?:${MONEY})\\b.*\\b(?:${PAYMENT_NAME}|dbs)\\b`),
  /^(1password|bitwarden|dashlane|enpass|lastpass|nordpass|proton pass|roboform)$/,
  // The browsers' own password pages.
  /^((google )?password manager|(logins (&|and) )?passwords|icloud passwords)$/,
];

/** Too common as a folder or a person's name to count beside anything else. */
const WHOLE_TITLE = /^(dbs|bhim)$/;
const BROWSER_PART =
  /^(google chrome|chromium|microsoft edge|mozilla firefox|firefox|brave|opera|vivaldi)( .*)?$/;

/** The only part of the title, apart from a browser's name and profile after it. */
function isWholeTitle(parts: string[]): boolean {
  const [, second, third] = parts;
  const inBrowser =
    parts.length === 1 ||
    (parts.length === 2 && BROWSER_PART.test(second!)) ||
    // An Edge profile, as in "DBS - Personal - Microsoft Edge".
    (parts.length === 3 && third === "microsoft edge");
  if (!inBrowser) return false;
  return WHOLE_TITLE.test(parts[0] ?? "");
}

/** A file open in an editor, such as "● upi-payment.ts": its name says nothing private. */
const CODE_FILE =
  /^\W*\S+\.(c|cc|cpp|cs|css|go|h|html|java|js|json|jsx|kt|md|mjs|php|py|rb|rs|scss|sh|sql|swift|toml|ts|tsx|vue|xml|ya?ml)\W*$/;

/** "(2) Paytm and 3 more pages - Personal" → "paytm", "personal". */
function titleParts(title: string): string[] {
  return title
    .replace(/^\(\d+\) ?/, "")
    .split(/ [-–—|·•] | ?\| ?|: /)
    .map((part) => part.replace(/ and \d+ more (pages?|tabs?)$/, "").trim())
    .filter((part) => part && !CODE_FILE.test(part));
}

/** Same letters, one form: no invisible characters, single spaces, lower case. */
function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

export function isBuiltInSensitive(window: WindowIdentity): boolean {
  if (SENSITIVE_PROCESSES.has(normalise(window.processName))) return true;
  const parts = titleParts(normalise(window.title));
  const title = parts.join(" - ");
  return (
    isWholeTitle(parts) ||
    SENSITIVE_TITLES.some((pattern) => pattern.test(title)) ||
    parts.some((part) => SENSITIVE_PARTS.some((pattern) => pattern.test(part))) ||
    // "Some Local Bank | Accounts"
    (/\bbank\b/.test(title) && parts.some((part) => /^(my )?accounts?$/.test(part)))
  );
}

/** An entry matches any part of the title or the program's file name. */
export function matchesBlockList(window: WindowIdentity, entries: readonly string[]): boolean {
  const title = normalise(window.title);
  const processName = normalise(window.processName);
  return entries.some((entry) => {
    const wanted = normalise(entry);
    return wanted !== "" && (title.includes(wanted) || processName.includes(wanted));
  });
}

export const MAX_BLOCK_ENTRIES = 100;
export const MAX_BLOCK_ENTRY_LENGTH = 100;

export type BlockListCheck = { ok: true; entries: string[] } | { ok: false; reason: string };

/** Check a list from the renderer or from disk. Blank lines and repeats are dropped. */
export function checkBlockList(value: unknown): BlockListCheck {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))
    return { ok: false, reason: "The block list must be a list of names." };
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const raw of value as string[]) {
    const entry = raw.replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, " ").trim();
    if (!entry) continue;
    const key = normalise(entry);
    if (key.length < 2 || entry.length > MAX_BLOCK_ENTRY_LENGTH)
      return {
        ok: false,
        reason: `Each entry needs 2 to ${MAX_BLOCK_ENTRY_LENGTH} visible characters.`,
      };
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  if (entries.length > MAX_BLOCK_ENTRIES)
    return { ok: false, reason: `The block list can hold ${MAX_BLOCK_ENTRIES} entries.` };
  return { ok: true, entries };
}
