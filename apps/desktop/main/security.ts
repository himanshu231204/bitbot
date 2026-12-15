/**
 * Security settings for every BitBot window, kept in one place so tests can
 * check them without starting Electron.
 */

import type { WebPreferences } from "electron";

/** Renderer settings: sandboxed, isolated, no Node. */
export function secureWebPreferences(preload: string): WebPreferences {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
  };
}

/** Content Security Policy for BitBot's own pages: local files only. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * BitBot's windows only ever show its own bundled pages. Any other
 * navigation (a link, a redirect, a script) is refused.
 */
export function isAllowedNavigation(target: string, appPageUrl: string): boolean {
  try {
    const to = new URL(target);
    const own = new URL(appPageUrl);
    return to.protocol === "file:" && to.pathname === own.pathname;
  } catch {
    return false;
  }
}

/**
 * Permissions a page may get. M1 needs none in the renderer yet; the
 * microphone is added with the mic capture issue (#12), behind its own
 * user setting.
 */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<string>();
