/**
 * Renderer for the BitBot bar. It runs sandboxed with no Node access and
 * talks to main only through `window.bitbot` from the preload.
 *
 * M1 fills this in: session controls (#14), transcript, and the diagram
 * canvas (#15). For now it shows the app version to prove the bridge works.
 */

import type { BitBotApi } from "../shared/ipc";

declare global {
  interface Window {
    bitbot: BitBotApi;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

async function main(): Promise<void> {
  const status = byId<HTMLParagraphElement>("status");
  const about = byId<HTMLElement>("about");
  try {
    const info = await window.bitbot.appInfo();
    about.textContent = `BitBot ${info.version} · Electron ${info.electron} · ${info.platform}`;
    status.textContent = "Worker not connected";
  } catch {
    status.textContent = "Bridge unavailable";
  }
}

void main();
