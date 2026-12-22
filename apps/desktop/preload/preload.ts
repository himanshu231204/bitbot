/**
 * Preload: the only bridge between the sandboxed renderer and main.
 *
 * Sandboxed preloads can load only a few built-in modules, so the channel
 * names are repeated here from shared/ipc.ts (a test keeps them in step).
 * Expose single operations, never ipcRenderer itself.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  ActionLogEntry,
  ApiKeyStatus,
  AppInfo,
  BitBotApi,
  BlockList,
  BridgeState,
  ConnectorResult,
  ConnectorStatus,
  ControlStatus,
  CostStatus,
  MediaNotice,
  MemoryStatus,
  MicFailure,
  MicStatus,
  PointerSpeedChoice,
  ScreenStatus,
  SessionChoiceStatus,
  SetApiKeyResult,
  SetBlockListResult,
  ShareableWindow,
  SetSessionResult,
  SpeechAudioEvent,
  Unsubscribe,
  WindowShareStatus,
} from "../shared/ipc";

const SET_BAR_VIEW = "bitbot:set-bar-view";
const APP_INFO = "bitbot:app-info";
const START_SESSION = "bitbot:start-session";
const END_SESSION = "bitbot:end-session";
const STOP_TASK = "bitbot:stop-task";
const SEND_TEXT = "bitbot:send-text";
const SESSION_STATE = "bitbot:session-state";
const SCREEN_STATUS = "bitbot:screen-status";
const COST_STATUS = "bitbot:cost-status";
const SET_SCREEN_PAUSED = "bitbot:set-screen-paused";
const PLAYBACK_FLUSHED = "bitbot:playback-flushed";
const MIC_STATUS = "bitbot:mic-status";
const SET_MUTED = "bitbot:set-muted";
const MIC_AUDIO = "bitbot:mic-audio";
const MIC_FAILED = "bitbot:mic-failed";
const MEMORY_STATUS = "bitbot:memory-status";
const SET_MEMORY_ENABLED = "bitbot:set-memory-enabled";
const FORGET_MEMORY = "bitbot:forget-memory";
const API_KEY_STATUS = "bitbot:api-key-status";
const SET_API_KEY = "bitbot:set-api-key";
const REMOVE_API_KEY = "bitbot:remove-api-key";
const CONNECTOR_STATUS = "bitbot:connector-status";
const CONNECT_CONNECTOR = "bitbot:connect-connector";
const DISCONNECT_CONNECTOR = "bitbot:disconnect-connector";
const BLOCK_LIST = "bitbot:block-list";
const SET_BLOCK_LIST = "bitbot:set-block-list";
const WINDOW_SHARE = "bitbot:window-share";
const SHAREABLE_WINDOWS = "bitbot:shareable-windows";
const CHOOSE_WINDOW = "bitbot:choose-window";
const SESSION_CHOICE = "bitbot:session-choice";
const SET_SESSION_CHOICE = "bitbot:set-session-choice";
const CONTROL_STATUS = "bitbot:control-status";
const ANSWER_REVIEW = "bitbot:answer-review";
const HOLD_REVIEW = "bitbot:hold-review";
const RESUME_CONTROL = "bitbot:resume-control";
const ACTION_LOG = "bitbot:action-log";
const CLEAR_ACTION_LOG = "bitbot:clear-action-log";
const POINTER_SPEED = "bitbot:pointer-speed";
const SET_POINTER_SPEED = "bitbot:set-pointer-speed";
const SET_DRY_RUN = "bitbot:set-dry-run";
const WELCOME_NEEDED = "bitbot:welcome-needed";
const FINISH_WELCOME = "bitbot:finish-welcome";

const STATE = "bitbot:state";
const SCREEN = "bitbot:screen";
const MEDIA_NOTICE = "bitbot:media-notice";
const COST = "bitbot:cost";
const TRANSCRIPT = "bitbot:transcript";
const SPEECH = "bitbot:speech";
const DIAGRAM = "bitbot:diagram";
const ERROR = "bitbot:error";
const MIC = "bitbot:mic";
const SPEECH_AUDIO = "bitbot:speech-audio";
const CONNECTORS = "bitbot:connectors";
const CONTROL = "bitbot:control";

/** Subscribe to one main → renderer event; the callback never sees the IPC event object. */
function on<T>(channel: string, cb: (value: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: BitBotApi = {
  setBarView: (view) => ipcRenderer.invoke(SET_BAR_VIEW, view) as Promise<void>,
  appInfo: () => ipcRenderer.invoke(APP_INFO) as Promise<AppInfo>,
  sessionState: () => ipcRenderer.invoke(SESSION_STATE) as Promise<BridgeState>,
  screenStatus: () => ipcRenderer.invoke(SCREEN_STATUS) as Promise<ScreenStatus>,
  setScreenPaused: (paused) => ipcRenderer.invoke(SET_SCREEN_PAUSED, paused) as Promise<void>,
  playbackFlushed: () => ipcRenderer.send(PLAYBACK_FLUSHED),
  apiKeyStatus: () => ipcRenderer.invoke(API_KEY_STATUS) as Promise<ApiKeyStatus>,
  setApiKey: (key) => ipcRenderer.invoke(SET_API_KEY, key) as Promise<SetApiKeyResult>,
  removeApiKey: () => ipcRenderer.invoke(REMOVE_API_KEY) as Promise<void>,
  blockList: () => ipcRenderer.invoke(BLOCK_LIST) as Promise<BlockList>,
  setBlockList: (entries) =>
    ipcRenderer.invoke(SET_BLOCK_LIST, entries) as Promise<SetBlockListResult>,
  windowShare: () => ipcRenderer.invoke(WINDOW_SHARE) as Promise<WindowShareStatus>,
  shareableWindows: () => ipcRenderer.invoke(SHAREABLE_WINDOWS) as Promise<ShareableWindow[]>,
  chooseWindow: (id) => ipcRenderer.invoke(CHOOSE_WINDOW, id) as Promise<WindowShareStatus>,
  sessionChoice: () => ipcRenderer.invoke(SESSION_CHOICE) as Promise<SessionChoiceStatus>,
  setSessionChoice: (kind, ollamaModel) =>
    ipcRenderer.invoke(SET_SESSION_CHOICE, kind, ollamaModel) as Promise<SetSessionResult>,
  controlStatus: () => ipcRenderer.invoke(CONTROL_STATUS) as Promise<ControlStatus>,
  answerReview: (id, digest, approve) =>
    ipcRenderer.invoke(ANSWER_REVIEW, id, digest, approve) as Promise<boolean>,
  holdReview: (id) => ipcRenderer.invoke(HOLD_REVIEW, id) as Promise<boolean>,
  resumeControl: () => ipcRenderer.invoke(RESUME_CONTROL) as Promise<boolean>,
  actionLog: () => ipcRenderer.invoke(ACTION_LOG) as Promise<ActionLogEntry[]>,
  clearActionLog: () => ipcRenderer.invoke(CLEAR_ACTION_LOG) as Promise<boolean>,
  pointerSpeed: () => ipcRenderer.invoke(POINTER_SPEED) as Promise<PointerSpeedChoice>,
  setPointerSpeed: (speed) => ipcRenderer.invoke(SET_POINTER_SPEED, speed) as Promise<boolean>,
  setDryRun: (on) => ipcRenderer.invoke(SET_DRY_RUN, on) as Promise<boolean>,
  welcomeNeeded: () => ipcRenderer.invoke(WELCOME_NEEDED) as Promise<boolean>,
  finishWelcome: () => ipcRenderer.invoke(FINISH_WELCOME) as Promise<void>,
  startSession: () => ipcRenderer.invoke(START_SESSION) as Promise<void>,
  endSession: () => ipcRenderer.invoke(END_SESSION) as Promise<void>,
  stopTask: () => ipcRenderer.invoke(STOP_TASK) as Promise<void>,
  sendText: (text) => ipcRenderer.invoke(SEND_TEXT, text) as Promise<boolean>,
  micStatus: () => ipcRenderer.invoke(MIC_STATUS) as Promise<MicStatus>,
  setMuted: (muted) => ipcRenderer.invoke(SET_MUTED, muted) as Promise<void>,
  sendMicAudio: (chunk: ArrayBuffer) => ipcRenderer.send(MIC_AUDIO, chunk),
  micFailed: (reason: MicFailure) => ipcRenderer.invoke(MIC_FAILED, reason) as Promise<void>,
  memoryStatus: () => ipcRenderer.invoke(MEMORY_STATUS) as Promise<MemoryStatus>,
  setMemoryEnabled: (enabled) =>
    ipcRenderer.invoke(SET_MEMORY_ENABLED, enabled) as Promise<MemoryStatus>,
  forgetMemory: () => ipcRenderer.invoke(FORGET_MEMORY) as Promise<MemoryStatus>,
  onMicStatus: (cb) => on(MIC, cb),
  onState: (cb) => on(STATE, cb),
  onScreenStatus: (cb) => on<ScreenStatus>(SCREEN, cb),
  onMediaNotice: (cb) => on<MediaNotice>(MEDIA_NOTICE, cb),
  costStatus: () => ipcRenderer.invoke(COST_STATUS) as Promise<CostStatus | null>,
  onCost: (cb) => on<CostStatus>(COST, cb),
  onTranscript: (cb) => on(TRANSCRIPT, cb),
  onSpeech: (cb) => on(SPEECH, cb),
  onSpeechAudio: (cb) => on<SpeechAudioEvent>(SPEECH_AUDIO, cb),
  onDiagram: (cb) => on(DIAGRAM, cb),
  onError: (cb) => on(ERROR, cb),
  connectorStatus: () => ipcRenderer.invoke(CONNECTOR_STATUS) as Promise<ConnectorStatus[]>,
  connectConnector: (id, input) =>
    ipcRenderer.invoke(CONNECT_CONNECTOR, id, input) as Promise<ConnectorResult>,
  disconnectConnector: (id) =>
    ipcRenderer.invoke(DISCONNECT_CONNECTOR, id) as Promise<ConnectorResult>,
  onConnectors: (cb) => on<ConnectorStatus[]>(CONNECTORS, cb),
  onControl: (cb) => on<ControlStatus>(CONTROL, cb),
};

contextBridge.exposeInMainWorld("bitbot", api);
