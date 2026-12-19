/**
 * The local memory store (issue #92): one SQLite file that holds text only.
 *
 * Keyword search uses FTS5 and vector search uses sqlite-vec, both inside the
 * same file, so "Forget everything" deletes rows, keyword entries and vectors
 * together. Only Electron main opens this file. The worker never does: it
 * proposes memories and main decides what is saved.
 *
 * Uses Node's built-in node:sqlite driver, so there is no native module to
 * rebuild for Electron. sqlite-vec ships a prebuilt loadable library per
 * platform that the driver loads at run time.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { rmSync } from "node:fs";

export type MemoryKind = "recap" | "preference";

export interface MemoryRecord {
  id: number;
  kind: MemoryKind;
  text: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
}

export interface MemoryHit extends MemoryRecord {
  /** Reciprocal-rank-fusion score: higher is a better match. */
  score: number;
}

export interface MemoryStoreOptions {
  path: string;
  /** Embedding model name. A different name drops saved vectors, not text. */
  model: string;
  /** Embedding length. */
  dims: number;
  /** Most memories kept; the oldest are deleted past this. Default 500. */
  maxRows?: number;
  /** Farthest vector match, as cosine distance (0 identical, 2 opposite). Default 0.5. */
  maxDistance?: number;
  now?: () => number;
  /** Loads sqlite-vec into the connection. Tests replace it to simulate a missing library. */
  loadVec?: (db: DatabaseSync) => void;
}

export const DEFAULT_MAX_ROWS = 500;
export const DEFAULT_MAX_DISTANCE = 0.5;
/** Candidates each search method contributes before the two lists are merged. */
const CANDIDATES = 20;
/** The constant in reciprocal rank fusion; 60 is the usual choice. */
const RRF_K = 60;
const MAX_QUERY_TERMS = 12;

/**
 * A packaged app keeps its files inside app.asar, but SQLite can only load a
 * library from a real file. forge.config.js unpacks the sqlite-vec platform
 * packages next to the archive, so point at that copy.
 */
export function unpackedPath(file: string): string {
  return file.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
}

function defaultLoadVec(db: DatabaseSync): void {
  // Loaded lazily so a platform without the package still gets keyword search.
  const sqliteVec = require("sqlite-vec") as { getLoadablePath(): string };
  db.loadExtension(unpackedPath(sqliteVec.getLoadablePath()));
}

interface Row {
  id: number | bigint;
  kind: string;
  text: string;
  created_at: number | bigint;
}

function toRecord(row: Row): MemoryRecord {
  return {
    id: Number(row.id),
    kind: row.kind as MemoryKind,
    text: row.text,
    createdAt: Number(row.created_at),
  };
}

/** A float32 vector as the bytes sqlite-vec reads. */
function vectorBytes(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

/**
 * Turn free text into a safe FTS5 query: each word quoted, joined with OR.
 * Quoting stops FTS5 operators and punctuation in the text from being read as syntax.
 */
export function ftsQuery(text: string): string | null {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  if (words.length === 0) return null;
  return words
    .slice(0, MAX_QUERY_TERMS)
    .map((w) => `"${w}"`)
    .join(" OR ");
}

export class MemoryStore {
  /** False when sqlite-vec could not load; search then uses keywords only. */
  readonly vectorSearch: boolean;
  private db: DatabaseSync | null;

  private constructor(
    db: DatabaseSync,
    private readonly options: Required<Pick<MemoryStoreOptions, "dims" | "model" | "maxRows">> &
      MemoryStoreOptions,
    vectorSearch: boolean,
  ) {
    this.db = db;
    this.vectorSearch = vectorSearch;
  }

  static open(options: MemoryStoreOptions): MemoryStore {
    const db = new DatabaseSync(options.path, { allowExtension: true });
    let vec = true;
    try {
      (options.loadVec ?? defaultLoadVec)(db);
    } catch {
      vec = false;
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('recap', 'preference')),
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        text, tokenize = 'unicode61 remove_diacritics 2'
      );
    `);
    const store = new MemoryStore(
      db,
      { ...options, maxRows: options.maxRows ?? DEFAULT_MAX_ROWS },
      vec,
    );
    if (vec) store.prepareVectors();
    return store;
  }

  /** Remove the database file and its journal files. Close the store first. */
  static deleteFiles(path: string): void {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      rmSync(path + suffix, { force: true });
    }
  }

  private get conn(): DatabaseSync {
    if (!this.db) throw new Error("the memory store is closed");
    return this.db;
  }

  /** Create the vector table, or recreate it when the embedding model changed. */
  private prepareVectors(): void {
    const { dims, model } = this.options;
    const saved = this.conn.prepare("SELECT value FROM meta WHERE key = 'embedding'").get() as
      | { value: string }
      | undefined;
    const current = `${model}:${dims}`;
    if (saved && saved.value !== current) this.conn.exec("DROP TABLE IF EXISTS memory_vec");
    this.conn.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
         embedding float[${Math.trunc(dims)}] distance_metric = cosine
       )`,
    );
    this.conn
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('embedding', ?)")
      .run(current);
  }

  count(): number {
    const row = this.conn.prepare("SELECT count(*) AS n FROM memories").get() as { n: number };
    return Number(row.n);
  }

  vectorCount(): number {
    if (!this.vectorSearch) return 0;
    const row = this.conn.prepare("SELECT count(*) AS n FROM memory_vec").get() as { n: number };
    return Number(row.n);
  }

  /**
   * Save one memory. Saving the same text again (ignoring case) only moves it
   * to the newest. `embedding` is null when the embedding call failed: the
   * memory is then found by keyword only.
   */
  add(kind: MemoryKind, text: string, embedding: Float32Array | null): MemoryRecord {
    if (embedding && embedding.length !== this.options.dims) {
      throw new Error(
        `embedding has dimension ${embedding.length}, but the store uses ${this.options.dims}`,
      );
    }
    const db = this.conn;
    const now = (this.options.now ?? Date.now)();
    const same = db
      .prepare("SELECT id FROM memories WHERE kind = ? AND lower(text) = lower(?)")
      .get(kind, text) as { id: number | bigint } | undefined;
    if (same) {
      db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(now, same.id);
      // A copy saved while embedding was down gets its vector now.
      if (embedding && this.vectorSearch) {
        const key = BigInt(same.id);
        const has = db.prepare("SELECT 1 AS x FROM memory_vec WHERE rowid = ?").get(key);
        if (!has) {
          db.prepare("INSERT INTO memory_vec (rowid, embedding) VALUES (?, ?)").run(
            key,
            vectorBytes(embedding),
          );
        }
      }
      return toRecord(
        db.prepare("SELECT * FROM memories WHERE id = ?").get(same.id) as unknown as Row,
      );
    }
    db.exec("BEGIN");
    try {
      const result = db
        .prepare("INSERT INTO memories (kind, text, created_at) VALUES (?, ?, ?)")
        .run(kind, text, now);
      const id = BigInt(result.lastInsertRowid);
      db.prepare("INSERT INTO memory_fts (rowid, text) VALUES (?, ?)").run(id, text);
      if (embedding && this.vectorSearch) {
        db.prepare("INSERT INTO memory_vec (rowid, embedding) VALUES (?, ?)").run(
          id,
          vectorBytes(embedding),
        );
      }
      this.prune();
      db.exec("COMMIT");
      return { id: Number(id), kind, text, createdAt: now };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Delete the oldest memories beyond the cap, from every table. */
  private prune(): void {
    const db = this.conn;
    const extra = this.count() - this.options.maxRows;
    if (extra <= 0) return;
    const old = db
      .prepare("SELECT id FROM memories ORDER BY created_at ASC, id ASC LIMIT ?")
      .all(extra) as { id: number | bigint }[];
    for (const { id } of old) this.deleteId(id);
  }

  private deleteId(id: number | bigint): void {
    const db = this.conn;
    const key = BigInt(id);
    db.prepare("DELETE FROM memories WHERE id = ?").run(key);
    db.prepare("DELETE FROM memory_fts WHERE rowid = ?").run(key);
    if (this.vectorSearch) db.prepare("DELETE FROM memory_vec WHERE rowid = ?").run(key);
  }

  /** Newest first. */
  recent(kind: MemoryKind | undefined, limit: number): MemoryRecord[] {
    const sql = kind
      ? "SELECT * FROM memories WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT ?"
      : "SELECT * FROM memories ORDER BY created_at DESC, id DESC LIMIT ?";
    const args: SQLInputValue[] = kind ? [kind, limit] : [limit];
    return (this.conn.prepare(sql).all(...args) as unknown as Row[]).map(toRecord);
  }

  /**
   * Hybrid search: keyword matches and vector matches are merged by reciprocal
   * rank, so a memory both methods find ranks first. Pass a null embedding to
   * search by keyword only.
   */
  search(query: string, embedding: Float32Array | null, limit: number): MemoryHit[] {
    const scores = new Map<number, number>();
    const addRanks = (ids: number[]) =>
      ids.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

    const fts = ftsQuery(query);
    if (fts) {
      const rows = this.conn
        .prepare(
          "SELECT rowid AS id FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT ?",
        )
        .all(fts, CANDIDATES) as { id: number | bigint }[];
      addRanks(rows.map((r) => Number(r.id)));
    }
    if (embedding && this.vectorSearch && embedding.length === this.options.dims) {
      const rows = this.conn
        .prepare(
          "SELECT rowid AS id, distance FROM memory_vec WHERE embedding MATCH ? AND k = ? ORDER BY distance",
        )
        .all(vectorBytes(embedding), CANDIDATES) as { id: number | bigint; distance: number }[];
      const maxDistance = this.options.maxDistance ?? DEFAULT_MAX_DISTANCE;
      addRanks(rows.filter((r) => r.distance <= maxDistance).map((r) => Number(r.id)));
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
    const hits: MemoryHit[] = [];
    for (const [id, score] of ranked) {
      const row = this.conn.prepare("SELECT * FROM memories WHERE id = ?").get(id) as unknown as
        | Row
        | undefined;
      if (row) hits.push({ ...toRecord(row), score });
    }
    return hits;
  }

  /** Delete every memory, keyword entry and vector. */
  clear(): void {
    const db = this.conn;
    db.exec("BEGIN");
    try {
      db.exec("DELETE FROM memories; DELETE FROM memory_fts;");
      if (this.vectorSearch) db.exec("DELETE FROM memory_vec;");
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    // Shrink the file so deleted text does not stay in free pages.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}
