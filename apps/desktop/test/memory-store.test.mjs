// The local memory store: SQLite + FTS5 keyword search + sqlite-vec vector
// search in one file. Synthetic memories only.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIMS, vectorFor } from "./helpers/synthetic-embedder.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { MemoryStore, unpackedPath } = require(join(app, "dist/main/memory/memory-store.js"));

let dir;
let store;
let clock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bitbot-memory-"));
  clock = 1_000;
  store = MemoryStore.open({
    path: join(dir, "memory.sqlite"),
    model: "synthetic-1",
    dims: DIMS,
    now: () => clock++,
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("loads sqlite-vec and FTS5", () => {
  assert.equal(store.vectorSearch, true);
});

test("adds a memory and finds it by keyword", () => {
  store.add("recap", "Drew the mic to model flow diagram.", vectorFor("mic model flow diagram"));
  store.add("recap", "Opened the quarterly budget sheet.", null);
  const hits = store.search("budget", null, 5);
  assert.deepEqual(
    hits.map((h) => h.text),
    ["Opened the quarterly budget sheet."],
  );
  assert.equal(hits[0].kind, "recap");
});

test("finds a memory by meaning when no keyword matches", () => {
  store.add("preference", "Uses Brave for everything.", vectorFor("Uses Brave for everything."));
  store.add("recap", "Opened the budget sheet.", vectorFor("Opened the budget sheet."));
  const hits = store.search("which browser", vectorFor("which browser"), 5);
  assert.equal(hits[0].text, "Uses Brave for everything.");
});

test("combines keyword and vector hits and ranks a double match first", () => {
  store.add(
    "recap",
    "Played a song on the music app.",
    vectorFor("Played a song on the music app."),
  );
  store.add(
    "recap",
    "Drew a flow diagram of the music pipeline.",
    vectorFor("Drew a flow diagram of the music pipeline."),
  );
  const hits = store.search("music diagram", vectorFor("music diagram"), 5);
  assert.equal(hits[0].text, "Drew a flow diagram of the music pipeline.");
  assert.equal(hits.length, 2);
});

test("a memory saved without a vector is still found by keyword", () => {
  store.add("recap", "Searched for flights to Pune.", null);
  assert.equal(store.search("Pune", vectorFor("Pune"), 5).length, 1);
});

test("search ignores FTS syntax in the query", () => {
  store.add("recap", "Wrote the release notes.", null);
  for (const q of [
    '"',
    "release AND",
    "NEAR(",
    "notes*",
    "a:b",
    "-",
    "'; DROP TABLE memories;--",
  ]) {
    assert.doesNotThrow(() => store.search(q, null, 5), q);
  }
  assert.equal(store.search("release*", null, 5).length, 1);
});

test("search of an empty store returns nothing", () => {
  assert.deepEqual(store.search("anything", vectorFor("anything"), 5), []);
});

test("the same text is kept once and moves to the newest", () => {
  store.add("preference", "Uses Brave", null);
  store.add("recap", "Did something else.", null);
  store.add("preference", "uses brave", null);
  assert.equal(store.count(), 2);
  assert.equal(store.recent(undefined, 1)[0].text, "Uses Brave");
});

test("recent lists newest first and can filter by kind", () => {
  store.add("recap", "one", null);
  store.add("preference", "two", null);
  store.add("recap", "three", null);
  assert.deepEqual(
    store.recent(undefined, 10).map((m) => m.text),
    ["three", "two", "one"],
  );
  assert.deepEqual(
    store.recent("preference", 10).map((m) => m.text),
    ["two"],
  );
  assert.equal(store.recent(undefined, 2).length, 2);
});

test("the cap removes the oldest memories and their vectors", () => {
  const small = MemoryStore.open({
    path: join(dir, "small.sqlite"),
    model: "synthetic-1",
    dims: DIMS,
    maxRows: 3,
    now: () => clock++,
  });
  for (const n of ["alpha", "bravo", "charlie", "delta"])
    small.add("recap", `note ${n}`, vectorFor(n));
  assert.equal(small.count(), 3);
  assert.deepEqual(
    small
      .search("alpha", vectorFor("alpha"), 5)
      .map((h) => h.text)
      .includes("note alpha"),
    false,
  );
  assert.equal(small.vectorCount(), 3);
  small.close();
});

test("clear deletes every row, keyword entry and vector", () => {
  store.add("recap", "secret plan", vectorFor("secret plan"));
  store.clear();
  assert.equal(store.count(), 0);
  assert.equal(store.vectorCount(), 0);
  assert.deepEqual(store.search("secret", vectorFor("secret"), 5), []);
});

test("memories persist across reopening the file", () => {
  store.add("recap", "Remember the Pune trip.", vectorFor("Remember the Pune trip."));
  store.close();
  store = MemoryStore.open({ path: join(dir, "memory.sqlite"), model: "synthetic-1", dims: DIMS });
  assert.equal(store.search("Pune", null, 5)[0].text, "Remember the Pune trip.");
  assert.equal(store.vectorCount(), 1);
});

test("a new embedding model drops old vectors but keeps the text searchable", () => {
  store.add("recap", "Remember the Pune trip.", vectorFor("Remember the Pune trip."));
  store.close();
  store = MemoryStore.open({ path: join(dir, "memory.sqlite"), model: "other-model", dims: DIMS });
  assert.equal(store.vectorCount(), 0);
  assert.equal(store.search("Pune", null, 5).length, 1);
  store.add("recap", "Booked the train.", vectorFor("Booked the train."));
  assert.equal(store.vectorCount(), 1);
});

test("falls back to keyword search when the vector extension cannot load", () => {
  const plain = MemoryStore.open({
    path: join(dir, "plain.sqlite"),
    model: "synthetic-1",
    dims: DIMS,
    loadVec: () => {
      throw new Error("no vec0 for this platform");
    },
  });
  assert.equal(plain.vectorSearch, false);
  plain.add("recap", "Opened the Pune itinerary.", vectorFor("x"));
  assert.equal(plain.search("Pune", vectorFor("Pune"), 5).length, 1);
  plain.close();
});

test("rejects a vector of the wrong size", () => {
  assert.throws(() => store.add("recap", "x", new Float32Array(3)), /dimension/i);
});

test("deleteFiles removes the database and its journal files", () => {
  store.add("recap", "x", null);
  store.close();
  MemoryStore.deleteFiles(join(dir, "memory.sqlite"));
  assert.equal(existsSync(join(dir, "memory.sqlite")), false);
  assert.equal(existsSync(join(dir, "memory.sqlite-wal")), false);
  store = MemoryStore.open({ path: join(dir, "memory.sqlite"), model: "synthetic-1", dims: DIMS });
});

test("a library inside app.asar is loaded from the unpacked copy", () => {
  assert.equal(
    unpackedPath("C:\\BitBot\\resources\\app.asar\\node_modules\\sqlite-vec-windows-x64\\vec0.dll"),
    "C:\\BitBot\\resources\\app.asar.unpacked\\node_modules\\sqlite-vec-windows-x64\\vec0.dll",
  );
  assert.equal(
    unpackedPath("/opt/bitbot/resources/app.asar/node_modules/sqlite-vec-linux-x64/vec0.so"),
    "/opt/bitbot/resources/app.asar.unpacked/node_modules/sqlite-vec-linux-x64/vec0.so",
  );
  // Already unpacked, or not packaged at all: unchanged.
  for (const p of [
    "/opt/bitbot/resources/app.asar.unpacked/node_modules/x/vec0.so",
    "/home/dev/bitbot/node_modules/sqlite-vec-linux-x64/vec0.so",
  ]) {
    assert.equal(unpackedPath(p), p);
  }
});

test("the packager unpacks the sqlite-vec platform packages", () => {
  const forge = require(join(app, "forge.config.js"));
  assert.equal(forge.packagerConfig.asar.unpackDir, "**/node_modules/{sqlite-vec-*,robotjs}");
});

test("saving the same text again adds the vector it lacked", () => {
  store.add("preference", "Uses Brave", null);
  assert.equal(store.vectorCount(), 0);
  store.add("preference", "Uses Brave", vectorFor("Uses Brave"));
  assert.equal(store.count(), 1);
  assert.equal(store.vectorCount(), 1);
  assert.equal(store.search("which browser", vectorFor("which browser"), 5).length, 1);
});
