/**
 * Connector credentials, encrypted with the OS key store through the same
 * Cipher as the Gemini key (session/key-store.ts). Without an OS key store
 * nothing is saved. Only Electron main reads them; none crosses IPC.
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

export class ConnectorStore {
  constructor(
    private readonly file: string,
    private readonly cipher: Cipher,
  ) {}

  available(): boolean {
    return this.cipher.isAvailable();
  }

  get<K extends ConnectorId>(id: K): Credentials[K] | null {
    return this.read()[id] ?? null;
  }

  /** False when it could not be saved; the credential must not be used then. */
  set<K extends ConnectorId>(id: K, value: Credentials[K]): boolean {
    return this.write({ ...this.read(), [id]: value });
  }

  /** False when the credential may still be on disk. */
  remove(id: ConnectorId): boolean {
    const rest = this.read();
    delete rest[id];
    try {
      if (Object.keys(rest).length === 0) {
        fs.rmSync(this.file, { force: true });
        return true;
      }
    } catch {
      return false;
    }
    return this.write(rest);
  }

  private read(): Partial<Credentials> {
    try {
      if (!this.cipher.isAvailable()) return {};
      const value: unknown = JSON.parse(this.cipher.decrypt(fs.readFileSync(this.file)));
      return value && typeof value === "object" ? (value as Partial<Credentials>) : {};
    } catch {
      return {};
    }
  }

  private write(value: Partial<Credentials>): boolean {
    if (!this.cipher.isAvailable()) return false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, this.cipher.encrypt(JSON.stringify(value)), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      return true;
    } catch {
      return false;
    }
  }
}
