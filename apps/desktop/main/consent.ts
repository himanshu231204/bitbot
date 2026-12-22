/** What the per-session consent dialog asks, and what each button means. */

import type { ScreenSharing } from "../shared/ipc";
import { displayTitle, type SharedWindow } from "./capture/window-share";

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

const imagesOf = (window: SharedWindow | null) =>
  window
    ? `images of one window, "${displayTitle(window.title)}" (${displayTitle(window.processName)}),`
    : "images of every display, with everything shown on them,";

/** An offline session says so even when there is no screen to share. */
function offlinePrompt(screen: ScreenSharing, window: SharedWindow | null): ConsentPrompt {
  const stays =
    "Your requests go only to the Ollama model on this computer. Nothing is sent to the internet. " +
    "Voice is not available offline yet, so the mic is not used.";
  if (!screen) {
    return {
      message: "Start an offline session?",
      detail: stays,
      buttons: ["Cancel", "Start"],
      choices: [null, { screen: false, mic: false }],
    };
  }
  return {
    message: `Share ${window ? "one window" : "your whole desktop"} with the offline model?`,
    detail: `${stays} If you share the screen, ${imagesOf(window)} go to that model until you end the session.`,
    buttons: ["Cancel", "Start without screen", "Share screen"],
    choices: [null, { screen: false, mic: false }, { screen: true, mic: false }],
  };
}

/**
 * Null when nothing would be captured, so there is nothing to ask. With `window`
 * the session shares only that window; otherwise it shares the whole desktop.
 */
export function consentPrompt(
  screen: ScreenSharing,
  gemini: boolean,
  options: { offline?: boolean; memory?: boolean; window?: SharedWindow | null } = {},
): ConsentPrompt | null {
  const window = options.window ?? null;
  if (options.offline) return offlinePrompt(screen, window);
  // Memory can hold notes from offline sessions; a Gemini worker receives them too.
  const notes =
    gemini && options.memory
      ? " Your saved memory notes, including ones from offline sessions, are shared with Google too."
      : "";
  if (screen) {
    const images = imagesOf(window);
    return {
      message: `Share ${window ? "one window" : "your whole desktop"} for this session?`,
      detail:
        (screen === "gemini"
          ? `BitBot sends ${images} to Google Gemini Live until you end the session. If you share the mic, your microphone audio goes to Google too. Gemini Live usage, including listening time, may be billed while the session is open.`
          : `BitBot sends ${images} and your microphone audio if you share the mic, to the local test worker on this computer until you end the session.`) +
        notes,
      buttons: ["Cancel", "Share screen only", "Share screen and mic"],
      choices: [null, { screen: true, mic: false }, { screen: true, mic: true }],
    };
  }
  if (!gemini) return null;
  return {
    message: "Use the microphone for this session?",
    detail:
      "BitBot sends your microphone audio to Google Gemini Live until you end the session. Gemini Live usage, including listening time, may be billed while the session is open." +
      notes,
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

export interface ConfirmPrompt {
  message: string;
  detail: string;
  /** Cancel is first and is the default. The second button confirms. */
  buttons: [string, string];
}

export function desktopClickPrompt(): ConfirmPrompt {
  return {
    message: "Let BitBot click and use limited native input for this session?",
    detail:
      "BitBot can move your mouse, click controls, and change supported checkbox, selection and expanded states while you share the screen. It can also type, use navigation keys and scroll in the supported focused Notepad editor. Keyboard input cannot press Enter or use unrestricted shortcuts.",
    buttons: ["Keep input off", "Allow clicks and input"],
  };
}

/**
 * Asked before "Remember conversations" is turned on. Says what is kept, where,
 * and what leaves this computer (issue #92).
 */
export function memoryEnablePrompt(embeddings: boolean): ConfirmPrompt {
  const search = embeddings
    ? "To search them by meaning, BitBot sends each saved note's text to Google's Gemini embedding service. "
    : "Search stays on this computer until you start a Gemini session, which tells you before anything is shared. ";
  return {
    message: "Remember your conversations on this computer?",
    detail:
      "BitBot will save short text notes about your tasks (what you asked, what BitBot did, and preferences you state) in a file in BitBot's app data folder. " +
      "It never saves audio, screen images, passwords or keys. " +
      search +
      "You can turn this off at any time, and Forget everything deletes every note.",
    buttons: ["Cancel", "Turn on memory"],
  };
}

/** Asked before every saved memory is deleted. */
export function memoryForgetPrompt(count: number): ConfirmPrompt {
  return {
    message: "Forget everything BitBot remembers?",
    detail: `This deletes ${count} saved ${count === 1 ? "memory" : "memories"} from this computer, and BitBot also forgets what you said earlier in this session. It cannot be undone.`,
    buttons: ["Cancel", "Forget everything"],
  };
}
