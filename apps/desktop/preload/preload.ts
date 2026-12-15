/**
 * Preload: the only bridge between the sandboxed renderer and main.
 *
 * Sandboxed preloads can load only a few built-in modules, so the channel
 * names are repeated here from shared/ipc.ts (a test keeps them in step).
 * Expose single operations, never ipcRenderer itself.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  AppInfo,
  BitBotApi,
  BridgeState,
  MicFailure,
  MicStatus,
  ScreenSharing,
  SpeechAudioEvent,
  Unsubscribe,
} from "../shared/ipc";

const APP_INFO = "bitbot:app-info";
const START_SESSION = "bitbot:start-session";
const END_SESSION = "bitbot:end-session";
const STOP_TASK = "bitbot:stop-task";
const SEND_TEXT = "bitbot:send-text";
const SESSION_STATE = "bitbot:session-state";
const SCREEN_SHARING = "bitbot:screen-sharing";
const MIC_STATUS = "bitbot:mic-status";
const SET_MUTED = "bitbot:set-muted";
const MIC_AUDIO = "bitbot:mic-audio";
const MIC_FAILED = "bitbot:mic-failed";

const STATE = "bitbot:state";
const SHARING = "bitbot:sharing";
const TRANSCRIPT = "bitbot:transcript";
const SPEECH = "bitbot:speech";
const DIAGRAM = "bitbot:diagram";
const ERROR = "bitbot:error";
const MIC = "bitbot:mic";
const SPEECH_AUDIO = "bitbot:speech-audio";

/** Subscribe to one main → renderer event; the callback never sees the IPC event object. */
function on<T>(channel: string, cb: (value: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: BitBotApi = {
  appInfo: () => ipcRenderer.invoke(APP_INFO) as Promise<AppInfo>,
  sessionState: () => ipcRenderer.invoke(SESSION_STATE) as Promise<BridgeState>,
  screenSharing: () => ipcRenderer.invoke(SCREEN_SHARING) as Promise<ScreenSharing>,
  startSession: () => ipcRenderer.invoke(START_SESSION) as Promise<void>,
  endSession: () => ipcRenderer.invoke(END_SESSION) as Promise<void>,
  stopTask: () => ipcRenderer.invoke(STOP_TASK) as Promise<void>,
  sendText: (text) => ipcRenderer.invoke(SEND_TEXT, text) as Promise<boolean>,
  micStatus: () => ipcRenderer.invoke(MIC_STATUS) as Promise<MicStatus>,
  setMuted: (muted) => ipcRenderer.invoke(SET_MUTED, muted) as Promise<void>,
  sendMicAudio: (chunk: ArrayBuffer) => ipcRenderer.send(MIC_AUDIO, chunk),
  micFailed: (reason: MicFailure) => ipcRenderer.invoke(MIC_FAILED, reason) as Promise<void>,
  onMicStatus: (cb) => on(MIC, cb),
  onState: (cb) => on(STATE, cb),
  onScreenSharing: (cb) => on(SHARING, cb),
  onTranscript: (cb) => on(TRANSCRIPT, cb),
  onSpeech: (cb) => on(SPEECH, cb),
  onSpeechAudio: (cb) => on<SpeechAudioEvent>(SPEECH_AUDIO, cb),
  onDiagram: (cb) => on(DIAGRAM, cb),
  onError: (cb) => on(ERROR, cb),
};

contextBridge.exposeInMainWorld("bitbot", api);
