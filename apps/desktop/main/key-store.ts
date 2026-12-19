/**
 * The Gemini API key, kept encrypted with the OS key store.
 *
 * Electron's safeStorage uses DPAPI on Windows: the key is encrypted for the
 * signed-in Windows user and the encrypted blob is kept in BitBot's user-data
 * folder. We chose it over keytar (archived, a native module that must be
 * rebuilt for each Electron release) and over Windows Credential Manager
 * (needs a native binding or a PowerShell shell-out that would put the key in
 * a process command line). Where no OS store is available the key is NOT
 * saved; BitBot never falls back to a plain-text file.
 *
 * Only Electron main imports this. The key never goes to the renderer: the
 * IPC surface reports "configured or not" and accepts a new key.
 */

import fs from "node:fs";
import path from "node:path";

/** Encrypts and decrypts one string; Electron's safeStorage in the app, a fake in tests. */
export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

type SafeStorage = Pick<
  Electron.SafeStorage,
  "isEncryptionAvailable" | "getSelectedStorageBackend" | "encryptString" | "decryptString"
>;

/** Require actual OS-backed encryption; Electron on Linux may use a well-known password. */
export function safeStorageCipher(storage: SafeStorage, platform = process.platform): Cipher {
  return {
    isAvailable: () => {
      try {
        if (!storage.isEncryptionAvailable()) return false;
        if (platform !== "linux") return true;
        const backend = storage.getSelectedStorageBackend();
        return (
          backend === "gnome_libsecret" ||
          backend === "kwallet" ||
          backend === "kwallet5" ||
          backend === "kwallet6"
        );
      } catch {
        return false;
      }
    },
    encrypt: (plain) => storage.encryptString(plain),
    decrypt: (blob) => storage.decryptString(blob),
  };
}

export type SetResult = { ok: true } | { ok: false; reason: string };
export type CheckResult = { ok: true; key: string } | { ok: false; reason: string };

const MAX_KEY_LENGTH = 200;

/** Trim and sanity-check what the user typed. Google decides whether the key really works. */
export function checkApiKey(value: unknown): CheckResult {
  if (typeof value !== "string") return { ok: false, reason: "Enter your Gemini API key." };
  const key = value.trim();
  if (!key) return { ok: false, reason: "Enter your Gemini API key." };
  if (key.length > MAX_KEY_LENGTH || /\s/.test(key)) {
    return { ok: false, reason: "That does not look like a Gemini API key. Copy it again." };
  }
  return { ok: true, key };
}

export class KeyStore {
  constructor(
    private readonly file: string,
    private readonly cipher: Cipher,
  ) {}

  has(): boolean {
    return this.get() !== null;
  }

  /** The saved key, or null when none is saved or it cannot be decrypted. */
  get(): string | null {
    try {
      if (!this.cipher.isAvailable()) return null;
      const key = this.cipher.decrypt(fs.readFileSync(this.file));
      return key || null;
    } catch {
      return null;
    }
  }

  set(value: unknown): SetResult {
    const checked = checkApiKey(value);
    if (!checked.ok) return checked;
    if (!this.cipher.isAvailable()) {
      return {
        ok: false,
        reason: "This computer has no secure storage for the key, so BitBot did not save it.",
      };
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, this.cipher.encrypt(checked.key), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      return { ok: true };
    } catch {
      return {
        ok: false,
        reason: "BitBot could not save the key. Check disk space and try again.",
      };
    }
  }

  remove(): void {
    fs.rmSync(this.file, { force: true });
  }
}

const KEY_SHAPE = /AIza[0-9A-Za-z_-]{20,}/g;

/** Remove the key, and anything shaped like a Google API key, from a log line. */
export function redactSecrets(
  line: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let out = line;
  const values = secrets.filter((s): s is string => Boolean(s)).sort((a, b) => b.length - a.length);
  for (const s of values) out = out.split(s).join("[redacted]");
  return out.replace(KEY_SHAPE, "[redacted]");
}
