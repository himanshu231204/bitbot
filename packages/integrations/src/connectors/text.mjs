// Text rules shared by the reviewed tool schemas.
import { HostError } from "../errors.mjs";

const INDIC_SCRIPTS =
  "Devanagari Bengali Gurmukhi Gujarati Oriya Tamil Telugu Kannada Malayalam Sinhala";
const INDIC = `[${INDIC_SCRIPTS.split(" ")
  .map((script) => `\\p{Script=${script}}`)
  .join("")}]`;
const PICTURE = "\\p{Extended_Pictographic}";
// Invisible characters that ordinary Hindi and emoji text needs, only where it needs them.
const NEEDED = [
  `(?<=${INDIC})[\\u200C\\u200D](?=${INDIC})`, // half forms, visible halant
  `(?<=[${PICTURE}\\p{Emoji_Modifier}\\uFE0F])\\u200D(?=${PICTURE})`, // joined emoji
  `(?<=${PICTURE})[\\uFE0E\\uFE0F]`, // text or emoji style
  "(?<=[0-9#*])\\uFE0F(?=\\u20E3)", // keycaps
].join("|");
/**
 * Characters a review cannot show: controls, direction marks, zero-width and
 * tag characters, odd line breaks, lone surrogates, private use and blanks that
 * look empty. With them, approved text can differ from what is sent.
 */
const HIDDEN = `(?!${NEEDED})(?![\\n\\t])[\\p{C}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]`;
const hidden = new RegExp(HIDDEN, "u");
const allHidden = new RegExp(HIDDEN, "gu");

/** The text without anything a reader could not see. For showing, never for sending. */
export const visibleText = (value) => value.replace(allHidden, "");

/** JSON Schema formats for text that the user reviews. Text that fails is refused, not cleaned. */
export const FORMATS = {
  "visible-text": (value) => !hidden.test(value),
  "visible-line": (value) => !/[\n\t]/.test(value) && !hidden.test(value),
};

export const object = (properties, required = [], rest = {}) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
  ...rest,
});

export const unresolved = (what) =>
  new HostError("permission_denied", `BitBot could not confirm the ${what}, so nothing was sent`);
