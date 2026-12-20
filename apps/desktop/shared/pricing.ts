/**
 * Provider prices for the running cost estimate (#45). This is the only place
 * prices live. Change the numbers and `checkedOn` together, and say where the
 * numbers came from in `note`. The bar shows the reference date next to the estimate.
 */

export interface Pricing {
  /** Reference rate date (YYYY-MM-DD), not verification for the configured model. */
  checkedOn: string;
  /** Where the rates came from and what they do not cover. */
  note: string;
  /** US dollars per one million input tokens. */
  inputUsdPerMillion: number;
  /** US dollars per one million estimated output tokens (including reported thinking tokens). */
  outputUsdPerMillion: number;
}

export const PRICING: Pricing = {
  checkedOn: "2026-12-19",
  note:
    "Gemini Live native-audio rates ($3 audio input, $12 audio output per million tokens, " +
    "from Google's public Gemini 2.5 Flash Live price list). Not yet confirmed for the " +
    "default model, and one rate covers audio, image and text tokens, so treat the total " +
    "as an estimate and compare it with the provider's billing page.",
  inputUsdPerMillion: 3,
  outputUsdPerMillion: 12,
};

/** Dollars for display. Anything under a cent says so instead of showing a false zero. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}
