/** What the per-session consent dialog asks, and what each button means. */

import type { ScreenSharing } from "../shared/ipc";

export interface Consent {
  screen: boolean;
  mic: boolean;
  actions?: boolean;
  workspace?: boolean;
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

/**
 * The separate, default-off actions consent dialog, shown after the
 * mic/screen consent when a session actually starts. The first button is the
 * cancel-equivalent for actions: it starts the session with no actions grant.
 * `workspace` is only meaningful when `actions` is true.
 */
export function actionsPrompt(): ConsentPrompt {
  return {
    message: "Let BitBot open apps and edit files for this session?",
    detail:
      "Allowing actions lets BitBot open apps from your Start menu and edit files in a " +
      "workspace folder you pick. Edits need your confirmation first, and nothing is " +
      "remembered after the session ends.",
    buttons: ["No actions", "Allow open apps only", "Allow actions and choose a folder"],
    choices: [
      { screen: false, mic: false, actions: false },
      { screen: false, mic: false, actions: true, workspace: false },
      { screen: false, mic: false, actions: true, workspace: true },
    ],
  };
}
