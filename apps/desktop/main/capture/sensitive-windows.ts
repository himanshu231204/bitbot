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
]);

/**
 * Compared with the whole title, lower-cased. A false match only pauses
 * sharing, so names are broad, but a bare "bank" is not enough: it also means
 * a river bank, a power bank or bank.py.
 */
const SENSITIVE_TITLES: RegExp[] = [
  // Any bank, by what the page does.
  /\bbanking\b|\bnet ?banking\b|\bnetbanking\b/,
  /\bbank\b.*\b(log ?in|sign ?(in|on)|account|statement|payment|transfer)\b/,
  /\b(log ?in|sign ?(in|on)|account|statement|payment|transfer)\b.*\bbank\b/,
  /\b(small finance|payments|co-?operative) bank\b/,
  // Indian banks.
  /\bstate bank\b|\bonlinesbi\b|\bsbi\b|\byono\b/,
  /\b(hdfc|icici|axis|yes|idbi|rbl|dcb|csb|uco|indian|canara|federal|bandhan|indusind|idfc first|au small finance|south indian|karnataka|karur vysya|city union|tamilnad mercantile|dhanlaxmi|indian overseas|punjab national|punjab & sind|jammu & kashmir|j&k|kotak mahindra) bank\b/,
  /\bbank of (india|baroda|maharashtra)\b|\b(union|central) bank of india\b/,
  /\bkotak\b|\bpnb\b|\bbob world\b|\bimobile\b/,
  // UPI, wallets and Indian payment pages.
  /\bupi\b|\bbhim\b|\bphonepe\b|\bpaytm\b|\bgoogle pay\b|\bgpay\b|\bamazon pay\b|\bmobikwik\b/,
  /\brazorpay\b|\bbilldesk\b|\bccavenue\b|\bpayu\b|\bcashfree\b|\b3-?d ?secure\b/,
  // Hindi. \b does not work next to Devanagari letters.
  /बैंक|बैंकिंग|यूपीआई/,
  // Banks and wallets elsewhere.
  /\bchase (online|bank|mobile)\b|\bchase\.com\b|\bjpmorgan\b|\bbank of america\b|\bwells fargo\b/,
  /\bciti(bank)?\b|\bcapital one\b|\bhsbc\b|\bbarclays\b|\blloyds bank\b|\bnatwest\b|\bsantander\b/,
  /\bstandard chartered\b|\bdbs\b|\bdigibank\b|\brevolut\b|\bmonzo\b|\bpaypal\b/,
];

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
  const title = normalise(window.title);
  return SENSITIVE_TITLES.some((pattern) => pattern.test(title));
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
