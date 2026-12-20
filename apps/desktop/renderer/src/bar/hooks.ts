import { useEffect, useRef, type MutableRefObject } from "react";
import { startCapture } from "../mic/capture";
import { startPlayback } from "../speech/playback";

/** Capture the mic while main has it on; Mute is read from the ref on every chunk. */
export function useMicCapture(capturing: boolean, muted: MutableRefObject<boolean>): void {
  useEffect(() => {
    if (!capturing) return;
    return startCapture(
      (chunk) => {
        if (!muted.current) window.bitbot.sendMicAudio(chunk);
      },
      (reason) => void window.bitbot.micFailed(reason),
    );
  }, [capturing]);
}

/** Play model speech during a session and report whether queued speech is still playing. */
export function useSpeechPlayback(inSession: boolean, setSpeaking: (speaking: boolean) => void) {
  useEffect(() => {
    if (!inSession) return;
    const playback = startPlayback({
      onFlushed: () => window.bitbot.playbackFlushed(),
    });
    // Main sends no "speech ended" event, so estimate when the queued audio
    // runs out: 24 kHz 16-bit mono is 48 bytes per millisecond.
    let speakingUntil = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = () => {
      clearTimeout(timer);
      speakingUntil = 0;
      setSpeaking(false);
    };
    const off = window.bitbot.onSpeechAudio((event) => {
      if (event.kind === "flush") {
        playback.flush();
        quiet();
      } else if (event.kind === "chunk") {
        playback.push(event.pcm);
        const now = performance.now();
        speakingUntil = Math.max(now, speakingUntil) + event.pcm.byteLength / 48;
        clearTimeout(timer);
        timer = setTimeout(quiet, speakingUntil - now);
        setSpeaking(true);
      }
    });
    return () => {
      off();
      quiet();
      playback.close();
    };
  }, [inSession]);
}

/** Two Escape presses within one second act as Stop. A single Escape does nothing. */
export function useDoubleEscapeStop(): void {
  useEffect(() => {
    let lastEscape: number | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      const now = performance.now();
      if (lastEscape !== null && now - lastEscape <= 1000) {
        lastEscape = null;
        void window.bitbot.stopTask();
      } else {
        lastEscape = now;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Ctrl+M mutes/unmutes, but not while typing in the request box. */
export function useMuteShortcut(toggleMute: () => void): void {
  // The listener is added once and calls the latest handler, which Bar makes anew each render.
  const latest = useRef(toggleMute);
  useEffect(() => {
    latest.current = toggleMute;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.code !== "KeyM" && event.key.toLowerCase() !== "m") return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      )
        return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
