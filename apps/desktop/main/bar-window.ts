import type { Rectangle } from "electron";
import type { BarView, BridgeState, MicState, ScreenState } from "../shared/ipc";

export function isBarView(value: unknown): value is BarView {
  return value === "compact" || value === "expanded";
}

export function barBounds(area: Rectangle, view: BarView, current?: Rectangle): Rectangle {
  const width = Math.min(area.width, view === "compact" ? 520 : 720);
  const height = Math.min(area.height, view === "compact" ? 180 : 640);
  return {
    x: Math.max(
      area.x,
      Math.min(
        current?.x ?? area.x + Math.round((area.width - width) / 2),
        area.x + area.width - width,
      ),
    ),
    y: Math.max(area.y, Math.min(current?.y ?? area.y + 16, area.y + area.height - height)),
    width,
    height,
  };
}

type ShortcutWindow = {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  hide(): void;
};

export function toggleBarShortcut(win: ShortcutWindow, mayHide: boolean): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  else if (mayHide && win.isVisible() && win.isFocused()) {
    win.hide();
    return;
  }
  win.show();
  win.focus();
}

export function mayHideBar(state: {
  starting: boolean;
  playbackPending: boolean;
  bridgeState: BridgeState;
  mic: MicState;
  screen: ScreenState;
}): boolean {
  // Listening also covers post-turn speech; idle follows the worker's shutdown
  // and media teardown. An error also tears media down and stays until the next
  // start, so it may hide once mic and screen are off. Pending consent may not.
  return (
    !state.starting &&
    !state.playbackPending &&
    (state.bridgeState === "idle" || state.bridgeState === "error") &&
    state.mic === "off" &&
    state.screen === "off"
  );
}

export function registerBarShortcut(
  accelerator: string,
  register: (key: string, callback: () => void) => boolean,
  unregister: (key: string) => void,
  callback: () => void,
): (() => void) | null {
  try {
    if (register(accelerator, callback)) return () => unregister(accelerator);
  } catch {
    // Another app or the OS may reserve this combination.
  }
  return null;
}
