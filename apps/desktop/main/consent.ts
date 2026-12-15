/** What the per-session consent dialog asks, and what each button means. */

import type { ScreenSharing } from "../shared/ipc";

export interface Consent {
  screen: boolean;
  mic: boolean;
}

export interface ConsentPrompt {
  message: string;
  detail: string;
  buttons: string[];
  /** One per button; null means start no session. */
  choices: (Consent | null)[];
}

/** Null when nothing would be captured, so there is nothing to ask. */
export function consentPrompt(screen: ScreenSharing, gemini: boolean): ConsentPrompt | null {
  if (screen) {
    return {
      message: "Share all displays for this session?",
      detail:
        screen === "gemini"
          ? "BitBot sends images of every display to Google Gemini Live until you end the session. If you share the mic, your microphone audio goes to Google too. Gemini Live usage, including listening time, may be billed while the session is open."
          : "BitBot sends images of every display, and your microphone audio if you share the mic, to the local test worker on this computer until you end the session.",
      buttons: ["Cancel", "Share screen only", "Share screen and mic"],
      choices: [null, { screen: true, mic: false }, { screen: true, mic: true }],
    };
  }
  if (!gemini) return null;
  return {
    message: "Use the microphone for this session?",
    detail:
      "BitBot sends your microphone audio to Google Gemini Live until you end the session. Gemini Live usage, including listening time, may be billed while the session is open.",
    buttons: ["Cancel", "No mic", "Use mic"],
    choices: [null, { screen: false, mic: false }, { screen: false, mic: true }],
  };
}
