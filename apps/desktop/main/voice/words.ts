/**
 * Words from a speech transcript in one comparable form: lower case, no
 * apostrophes or accents, and the few Hindi words the voice commands know
 * written in Latin letters. Punctuation comes back as separate tokens.
 */

/** Hindi command words and app names a recogniser may write in Devanagari. */
const DEVANAGARI: Record<string, string> = {
  रुको: "ruko",
  रुकिए: "rukiye",
  रुकिये: "rukiye",
  रुक: "ruk",
  रोको: "roko",
  रोक: "rok",
  जाओ: "jao",
  जा: "ja",
  जाइए: "jaiye",
  जाइये: "jaiye",
  बंद: "band",
  बन्द: "band",
  स्टॉप: "stop",
  कैंसल: "cancel",
  कैंसिल: "cancel",
  खोलो: "kholo",
  खोल: "khol",
  खोलिए: "kholiye",
  खोलिये: "kholiye",
  ओपन: "open",
  करो: "karo",
  कर: "kar",
  कीजिए: "kijiye",
  दो: "do",
  दीजिए: "dijiye",
  मत: "mat",
  नहीं: "nahi",
  नही: "nahi",
  ना: "na",
  न: "na",
  और: "aur",
  फिर: "phir",
  को: "ko",
  लेकिन: "lekin",
  मगर: "magar",
  अगर: "agar",
  सॉरी: "sorry",
  रहने: "rehne",
  बाद: "baad",
  पहले: "pehle",
  बस: "bas",
  ठहरो: "thehro",
  चलाओ: "chalao",
  बजाओ: "bajao",
  लिखो: "likho",
  दिखाओ: "dikhao",
  ऐप: "app",
  प्लीज: "please",
  जरा: "zara",
  अरे: "arre",
  अभी: "abhi",
  बिटबॉट: "bitbot",
  ब्रेव: "brave",
  क्रोम: "chrome",
  नोटपैड: "notepad",
  कैलकुलेटर: "calculator",
  पेंट: "paint",
  वर्ड: "word",
  एक्सेल: "excel",
};

/** Marks that end or join clauses; "." and "?" only when they end a word. */
const TOKENS = /[,;!।…]|[.?]+(?=\s|$)|(?:(?![.?]+(?:\s|$))[^\s,;!।…])+/gu;

export function isPunctuation(token: string): boolean {
  return /^[,;!।….?]+$/u.test(token);
}

export function tokenize(text: string): string[] {
  const plain = text
    .normalize("NFD")
    .toLowerCase()
    .replace(/['’‘`"“”\u0300-\u036f\u093c]/gu, "");
  return (plain.match(TOKENS) ?? []).map((token) => DEVANAGARI[token] ?? token);
}

/** The words alone. */
export function words(text: string): string[] {
  return tokenize(text).filter((token) => !isPunctuation(token));
}
