/**
 * The typed bridge between the sandboxed renderer and Electron main.
 *
 * Keep this surface small: each entry is one operation the renderer may ask
 * for. Main validates every argument again; the renderer is untrusted.
 * Sandboxed preload scripts cannot load local modules, so preload repeats
 * the channel names and a test checks that they match.
 */

export const CHANNELS = {
  appInfo: "bitbot:app-info",
  setBarView: "bitbot:set-bar-view",
  startSession: "bitbot:start-session",
  endSession: "bitbot:end-session",
  stopTask: "bitbot:stop-task",
  sendText: "bitbot:send-text",
  sessionState: "bitbot:session-state",
  screenStatus: "bitbot:screen-status",
  costStatus: "bitbot:cost-status",
  setScreenPaused: "bitbot:set-screen-paused",
  playbackFlushed: "bitbot:playback-flushed",
  micStatus: "bitbot:mic-status",
  setMuted: "bitbot:set-muted",
  micAudio: "bitbot:mic-audio",
  micFailed: "bitbot:mic-failed",
  memoryStatus: "bitbot:memory-status",
  setMemoryEnabled: "bitbot:set-memory-enabled",
  forgetMemory: "bitbot:forget-memory",
  apiKeyStatus: "bitbot:api-key-status",
  setApiKey: "bitbot:set-api-key",
  removeApiKey: "bitbot:remove-api-key",
  connectorStatus: "bitbot:connector-status",
  connectConnector: "bitbot:connect-connector",
  disconnectConnector: "bitbot:disconnect-connector",
  blockList: "bitbot:block-list",
  setBlockList: "bitbot:set-block-list",
  windowShare: "bitbot:window-share",
  shareableWindows: "bitbot:shareable-windows",
  chooseWindow: "bitbot:choose-window",
  sessionChoice: "bitbot:session-choice",
  setSessionChoice: "bitbot:set-session-choice",
  controlStatus: "bitbot:control-status",
  answerReview: "bitbot:answer-review",
  holdReview: "bitbot:hold-review",
  resumeControl: "bitbot:resume-control",
  actionLog: "bitbot:action-log",
  clearActionLog: "bitbot:clear-action-log",
  pointerSpeed: "bitbot:pointer-speed",
  setPointerSpeed: "bitbot:set-pointer-speed",
  setDryRun: "bitbot:set-dry-run",
  welcomeNeeded: "bitbot:welcome-needed",
  finishWelcome: "bitbot:finish-welcome",
} as const;

/** Main → renderer events. */
export const EVENTS = {
  state: "bitbot:state",
  screen: "bitbot:screen",
  mediaNotice: "bitbot:media-notice",
  cost: "bitbot:cost",
  transcript: "bitbot:transcript",
  speech: "bitbot:speech",
  diagram: "bitbot:diagram",
  error: "bitbot:error",
  mic: "bitbot:mic",
  speechAudio: "bitbot:speech-audio",
  connectors: "bitbot:connectors",
  control: "bitbot:control",
} as const;

/** Longest typed request, in characters. Main and the bar both enforce it. */
export const MAX_TEXT_LENGTH = 2000;

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  platform: string;
}

/**
 * Whether a Gemini API key is saved. The key itself never crosses to the
 * renderer: it can be sent to main once and never read back.
 */
export interface ApiKeyStatus {
  /** A Gemini session is selected, so a key is needed. */
  required: boolean;
  configured: boolean;
}

export type SetApiKeyResult = { ok: true } | { ok: false; reason: string };

/** Demo (no AI), Gemini Live, or a local model through Ollama. */
export type SessionKind = "fake" | "gemini_live" | "ollama";

export interface SessionChoiceStatus {
  /** What the next session will run. */
  selected: SessionKind;
  ollamaModel: string;
  /** BITBOT_SESSION is set, so the choice cannot change. */
  locked: boolean;
}

export type SetSessionResult =
  { ok: true; status: SessionChoiceStatus } | { ok: false; reason: string };

/** Session state, as main sees it (docs/m1/architecture.md). */
export type BridgeState = "idle" | "starting" | "listening" | "working" | "error";

export type ScreenSharing = "local" | "ollama" | "gemini" | null;

export type ScreenDestination = "gemini" | "ollama" | "local";
export type ScreenState = "off" | "active" | "paused";
/** Why the privacy guard is holding sharing back (docs/privacy.md). */
export type PrivacyReason =
  | "checking"
  | "check_failed"
  | "window_unseen"
  | "password"
  | "sensitive_window"
  | "blocked_window"
  | "list_unreadable"
  | "window_closed"
  | "window_minimized";
/** Screen sharing state and where frames go. */
export interface ScreenStatus {
  state: ScreenState;
  to: ScreenDestination;
  /** Set only when the privacy guard paused sharing; absent when the user did. */
  reason?: PrivacyReason;
  /** The title of the one window being shared; absent for the whole desktop. */
  window?: string;
}

/** An open window the user can choose to share. */
export interface ShareableWindow {
  id: string;
  title: string;
}
/** What the next session will ask to share. Null chosen means the whole desktop. */
export interface WindowShareStatus {
  /** False when this computer or session cannot share its screen at all. */
  available: boolean;
  chosen: ShareableWindow | null;
}

/**
 * The user's own list of windows that pause sharing. Null means the saved list
 * could not be read, so sharing stays paused until it is saved again.
 */
export type BlockList = string[] | null;
export type SetBlockListResult = { ok: true; entries: string[] } | { ok: false; reason: string };

export type MediaNoticeEvent =
  "audio_dropped" | "frame_dropped" | "discontinuity" | "reconnecting" | "reconnected";

export type MediaNoticeReason =
  "backpressure" | "mute" | "pause" | "reconnect" | "go_away" | "stream_error" | "timeout";

/** Fixed-enum diagnostic notice about media drops, discontinuities, or reconnects. */
export interface MediaNotice {
  event: MediaNoticeEvent;
  count: number;
  reason?: MediaNoticeReason;
}

/** The running cost estimate for this session. Main prices the worker's token counts. */
export interface CostStatus {
  inputTokens: number;
  outputTokens: number;
  /** US dollars, unrounded. Null when missing usage makes the session estimate incomplete. */
  estimatedUsd: number | null;
  /** waiting: no usage yet. tracking: usage arriving. unavailable: a completion had no new usage. */
  tracking: "waiting" | "tracking" | "unavailable";
  limitUsd: number | null;
  limitReached: boolean;
  /** When the reference rates were last checked (YYYY-MM-DD), not a quote for the current model. */
  ratesCheckedOn: string;
}

export type MicState = "off" | "live" | "muted";
export type MicDestination = ScreenDestination;
/** Mic state and where its audio goes. */
export interface MicStatus {
  state: MicState;
  to: MicDestination;
}
export type MicFailure = "blocked" | "missing" | "ended";

export interface TextEvent {
  taskId: string;
  text: string;
}

export interface TranscriptEvent extends TextEvent {
  role: "user" | "model";
  final: boolean;
}

export interface DiagramEvent {
  taskId: string;
  /** The screen frame the model was looking at, or null if it had none. */
  basedOnFrameId: string | null;
  diagram: {
    nodes: { id: string; label: string }[];
    edges: { from: string; to: string; label?: string }[];
  };
  /** Set by main: true when the diagram was also drawn on the desktop overlay. */
  onDesktop?: boolean;
}

/** Model speech for playback: one PCM chunk, or a request to drop queued audio. */
export type SpeechAudioEvent =
  | {
      kind: "chunk";
      /** 24 kHz, 16-bit signed little-endian mono PCM, already checked by main. */
      pcm: Uint8Array;
    }
  | { kind: "flush" };

export interface BridgeError {
  code:
    | "malformed_message"
    | "invalid_diagram"
    | "invalid_arguments"
    | "unknown_tool"
    | "session_failed"
    | "mic_unavailable"
    | "spend_limit"
    | "api_key_missing"
    | "internal";
  message: string;
  recoverable: boolean;
}

/** Long-term memory (issue #92): whether "Remember conversations" is on, and how many memories are saved. */
export interface MemoryStatus {
  enabled: boolean;
  count: number;
}

/** One connector row in the bar (#41, #49, #50). Never contains a credential. */
export interface ConnectorStatus {
  id: "gmail" | "buffer" | "git";
  title: string;
  /** expired: the provider no longer accepts the sign-in; connect again. */
  state: "off" | "connecting" | "on" | "expired";
  /** The connected account, or the folder for Git status. */
  account: string | null;
}

export type ConnectorResult = { ok: true } | { ok: false; reason: string };
/** One labelled part of what an action will send or do. */
export interface ReviewField {
  label: string;
  value: string;
}

/** An action that waits for the user's answer (#39). Text is shown whole, never cut. */
export interface ReviewView {
  /** Single use. An answer must carry it and the digest of what was shown. */
  id: string;
  digest: string;
  kind: string;
  destination: string;
  summary: string;
  content: ReviewField[];
  /** Why it is reviewed: send, publish, delete, purchase and so on. */
  risk: string;
  warning?: string;
  /** Time left when this was sent. When it runs out, nothing is done. */
  closesInMs: number;
  /** Main ignores Approve before this, so a stray click cannot approve. */
  approveInMs: number;
  /** The user is reading, so the short countdown no longer runs. */
  held: boolean;
}

/** Who is acting: an open review, and whether the user took over (#38, #39). */
export interface ControlStatus {
  review: ReviewView | null;
  /** The user has control. Nothing acts and no frame is sent until they press Resume. */
  takenOver: boolean;
  /** BitBot shows what it would do and changes nothing. On until the user turns it off. */
  dryRun: boolean;
}

/** One line of the on-device action log (#99). Never typed text, content or full addresses. */
export interface ActionLogEntry {
  at: string;
  kind: string;
  operation?: string;
  app?: string;
  element?: string;
  outcome: string;
  /** The gate's reason code for anything that did not run. */
  reason?: string;
  textLength?: number;
}

export const POINTER_SPEEDS = ["deliberate", "balanced", "fast"] as const;
export type PointerSpeedChoice = (typeof POINTER_SPEEDS)[number];

export type Unsubscribe = () => void;

/** What the preload exposes on `window.bitbot`. */
export type BarView = "compact" | "expanded";

export interface BitBotApi {
  setBarView(view: BarView): Promise<void>;
  appInfo(): Promise<AppInfo>;
  /** The session state now, for a page that (re)loads while a session runs. */
  sessionState(): Promise<BridgeState>;
  screenStatus(): Promise<ScreenStatus>;
  setScreenPaused(paused: boolean): Promise<void>;
  /** Fire-and-forget notification after playback.flush() clears queued speech. */
  playbackFlushed(): void;
  apiKeyStatus(): Promise<ApiKeyStatus>;
  /** Save the key in the OS key store. There is no way to read it back. */
  setApiKey(key: string): Promise<SetApiKeyResult>;
  removeApiKey(): Promise<void>;
  /** Windows that pause sharing, by part of a title or program name. */
  blockList(): Promise<BlockList>;
  setBlockList(entries: string[]): Promise<SetBlockListResult>;
  windowShare(): Promise<WindowShareStatus>;
  /** Open windows other than BitBot's. Empty while a session runs. */
  shareableWindows(): Promise<ShareableWindow[]>;
  /** Choose one window from the last list, or null for the whole desktop. Ignored while a session runs. */
  chooseWindow(id: string | null): Promise<WindowShareStatus>;
  sessionChoice(): Promise<SessionChoiceStatus>;
  /** Applies to the next session. `ollamaModel` is checked by main. */
  setSessionChoice(kind: SessionKind, ollamaModel?: string): Promise<SetSessionResult>;
  controlStatus(): Promise<ControlStatus>;
  /** False if that review is closed, was changed, or appeared too recently to approve. */
  answerReview(id: string, digest: string, approve: boolean): Promise<boolean>;
  /** The user is still reading: stop the short countdown. */
  holdReview(id: string): Promise<boolean>;
  /** Give control back to BitBot after a takeover. */
  resumeControl(): Promise<boolean>;
  /** What BitBot did on this computer, newest first. */
  actionLog(): Promise<ActionLogEntry[]>;
  /** Resolves to false if the log could not be deleted. */
  clearActionLog(): Promise<boolean>;
  pointerSpeed(): Promise<PointerSpeedChoice>;
  setPointerSpeed(speed: PointerSpeedChoice): Promise<boolean>;
  /** Applies at once, also to a running session. False if it could not be saved. */
  setDryRun(on: boolean): Promise<boolean>;
  /** True until the user has chosen something, or "Not now", in the welcome. */
  welcomeNeeded(): Promise<boolean>;
  finishWelcome(): Promise<void>;
  startSession(): Promise<void>;
  endSession(): Promise<void>;
  stopTask(): Promise<void>;
  /** Resolves to false when no session is ready or the text is empty or too long. */
  sendText(text: string): Promise<boolean>;
  micStatus(): Promise<MicStatus>;
  setMuted(muted: boolean): Promise<void>;
  /** One 3,200-byte chunk. Main drops it unless the mic is live. */
  sendMicAudio(chunk: ArrayBuffer): void;
  /** The renderer could not capture, or the mic stopped. */
  micFailed(reason: MicFailure): Promise<void>;
  memoryStatus(): Promise<MemoryStatus>;
  /**
   * Turn "Remember conversations" on or off. Turning it on asks the user to
   * confirm in a dialog that main shows. Resolves to the status afterwards,
   * which is unchanged if the user said no.
   */
  setMemoryEnabled(enabled: boolean): Promise<MemoryStatus>;
  /** Ask main to delete every saved memory, after the user confirms in a dialog main shows. */
  forgetMemory(): Promise<MemoryStatus>;
  onMicStatus(cb: (status: MicStatus) => void): Unsubscribe;
  onState(cb: (state: BridgeState) => void): Unsubscribe;
  onScreenStatus(cb: (status: ScreenStatus) => void): Unsubscribe;
  onMediaNotice(cb: (notice: MediaNotice) => void): Unsubscribe;
  /** The estimate so far, or null before a session has ever started. */
  costStatus(): Promise<CostStatus | null>;
  onCost(cb: (status: CostStatus) => void): Unsubscribe;
  onTranscript(cb: (event: TranscriptEvent) => void): Unsubscribe;
  onSpeech(cb: (event: TextEvent) => void): Unsubscribe;
  onSpeechAudio(cb: (event: SpeechAudioEvent) => void): Unsubscribe;
  onDiagram(cb: (event: DiagramEvent) => void): Unsubscribe;
  onError(cb: (error: BridgeError) => void): Unsubscribe;
  connectorStatus(): Promise<ConnectorStatus[]>;
  /**
   * Connect one connector. Main asks the user to confirm in its own dialog.
   * Credentials go to main once and cannot be read back.
   */
  connectConnector(
    id: ConnectorStatus["id"],
    input?: Record<string, string>,
  ): Promise<ConnectorResult>;
  /** Cancels pending work and deletes the saved credential. Says so if it could not be deleted. */
  disconnectConnector(id: ConnectorStatus["id"]): Promise<ConnectorResult>;
  onConnectors(cb: (status: ConnectorStatus[]) => void): Unsubscribe;
  onControl(cb: (status: ControlStatus) => void): Unsubscribe;
}
