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

/** Permissions every BitBot page gets. The mic is not here: see allowsPermission. */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<string>();

export interface PermissionRequest {
  permission: string;
  mediaTypes: readonly string[];
  /** The request comes from the bar window. */
  fromBar: boolean;
  url: string;
  pageUrl: string;
  /** This session's user chose the mic. */
  micAllowed: boolean;
}

/** Audio only, for the bar's own page, in a session with the mic. */
export function allowsPermission(r: PermissionRequest): boolean {
  if (ALLOWED_PERMISSIONS.has(r.permission)) return true;
  return (
    r.permission === "media" &&
    r.mediaTypes.length === 1 &&
    r.mediaTypes[0] === "audio" &&
    r.fromBar &&
    r.micAllowed &&
    isAllowedNavigation(r.url, r.pageUrl)
  );
}
