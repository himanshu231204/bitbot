/**
 * Connector credentials, encrypted with the OS key store through the same
 * Cipher as the Gemini key (session/key-store.ts). Without an OS key store
 * nothing is saved. Only Electron main reads them; none crosses IPC.
 * Each entry has its own file, so a damaged one cannot take another with it.
 */

import fs from "node:fs";
import path from "node:path";

import type { Cipher } from "../session/key-store";

export interface GmailCredential {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  scopes: string[];
  account: string;
}
export interface BufferCredential {
  apiKey: string;
  account: string;
}
export interface Credentials {
  gmail: GmailCredential;
  buffer: BufferCredential;
}
export type ConnectorId = keyof Credentials;

/** A change that may have been applied: when, and a hash of what. Never its content. */
export interface SendRecord {
  at: number;
  hash: string;
}
interface Entries extends Credentials {
  sends: SendRecord[];
}
export type EntryId = keyof Entries;

export class ConnectorStore {
  /** Disconnected in this run, even if the disk refused both the delete and the mark. */
  private readonly off = new Set<EntryId>();

  /** `file` is the base name: connectors.bin keeps Gmail in connectors-gmail.bin. */
  constructor(
    private readonly file: string,
    private readonly cipher: Cipher,
  ) {}

  available(): boolean {
    return this.cipher.isAvailable();
  }

  /** Null when nothing is saved. Throws when something is saved but cannot be read. */
  get<K extends EntryId>(id: K): Entries[K] | null {
    const { data, mark } = this.paths(id);
    if (this.off.has(id) || fs.existsSync(mark)) {
      this.remove(id); // an earlier delete failed: try again
      return null;
    }
    if (!fs.existsSync(data)) return null;
    try {
      const value: unknown = JSON.parse(this.cipher.decrypt(fs.readFileSync(data)));
      if (value && typeof value === "object") return value as Entries[K];
    } catch {
      // Reported below, without what the key store said.
    }
    throw new Error(`the saved ${id} entry could not be read`);
  }

  /** False when it could not be saved; the credential must not be used then. */
  set<K extends EntryId>(id: K, value: Entries[K]): boolean {
    if (!this.cipher.isAvailable()) return false;
    const { data, mark } = this.paths(id);
    try {
      fs.mkdirSync(path.dirname(data), { recursive: true });
      fs.writeFileSync(`${data}.tmp`, this.cipher.encrypt(JSON.stringify(value)), { mode: 0o600 });
      fs.renameSync(`${data}.tmp`, data);
      fs.rmSync(mark, { force: true });
      this.off.delete(id);
      return true;
    } catch {
      return false;
    }
  }

  /** False when the entry may still be on disk. It is marked, so it is not used again. */
  remove(id: EntryId): boolean {
    const { data, mark } = this.paths(id);
    try {
      fs.rmSync(`${data}.tmp`, { force: true });
      fs.rmSync(data, { force: true });
      fs.rmSync(mark, { force: true });
      this.off.delete(id);
      return true;
    } catch {
      this.off.add(id);
      try {
        fs.writeFileSync(mark, "");
      } catch {
        // `off` still covers this run, and the caller tells the user.
      }
      return false;
    }
  }

  private paths(id: EntryId): { data: string; mark: string } {
    const { dir, name, ext } = path.parse(this.file);
    const base = path.join(dir, `${name}-${id}`);
    return { data: base + ext, mark: `${base}.off` };
  }
}
