// The Gemini API key store, against a fake cipher (no OS key store needed).
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { KeyStore, checkApiKey, redactSecrets, safeStorageCipher } = require(
  join(app, "dist/main/session/key-store.js"),
);
const { workerEnv } = require(join(app, "dist/main/session/worker-config.js"));

const FAKE_KEY = "AIzaFAKEKEYFORTESTS0123456789abcdefg";
const dirs = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Reversible fake: not the plain text, so a test can tell encrypted from plain. */
function fakeCipher(available = true) {
  return {
    isAvailable: () => available,
    encrypt: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
    decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
  };
}
function store(cipher = fakeCipher()) {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-key-"));
  dirs.push(dir);
  return { dir, ks: new KeyStore(join(dir, "gemini-key.bin"), cipher) };
}

test("a missing key reads as null", () => {
  assert.equal(store().ks.get(), null);
  assert.equal(store().ks.has(), false);
});

test("a saved key reads back, and the file holds no plain text", () => {
  const { dir, ks } = store();
  assert.deepEqual(ks.set(FAKE_KEY), { ok: true });
  assert.equal(ks.get(), FAKE_KEY);
  assert.equal(ks.has(), true);
  for (const f of readdirSync(dir)) {
    assert.ok(!readFileSync(join(dir, f)).includes(FAKE_KEY), `${f} holds the key in plain text`);
  }
  assert.deepEqual(readdirSync(dir), ["gemini-key.bin"]); // no temp file left behind
});

test("a replaced key wins, and a removed key is gone", () => {
  const { ks } = store();
  ks.set(FAKE_KEY);
  ks.set(FAKE_KEY + "2");
  assert.equal(ks.get(), FAKE_KEY + "2");
  ks.remove();
  assert.equal(ks.get(), null);
  ks.remove(); // removing twice is fine
});

test("nothing is stored when the OS store is unavailable", () => {
  const { dir, ks } = store(fakeCipher(false));
  const result = ks.set(FAKE_KEY);
  assert.equal(result.ok, false);
  assert.match(result.reason, /secure storage/i);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(ks.get(), null);
});

test("Linux rejects an insecure or unknown storage backend, including existing saved blobs", () => {
  for (const backend of ["basic_text", "unknown"]) {
    const { dir, ks } = store();
    assert.deepEqual(ks.set(FAKE_KEY), { ok: true });
    const file = join(dir, "gemini-key.bin");
    const original = readFileSync(file);
    const cipher = fakeCipher();
    const insecure = new KeyStore(
      file,
      safeStorageCipher(
        {
          isEncryptionAvailable: () => true,
          getSelectedStorageBackend: () => backend,
          encryptString: cipher.encrypt,
          decryptString: cipher.decrypt,
        },
        "linux",
      ),
    );
    assert.equal(insecure.get(), null);
    const result = insecure.set(FAKE_KEY + "2");
    assert.equal(result.ok, false);
    assert.match(result.reason, /secure storage/i);
    assert.deepEqual(readFileSync(file), original);
    assert.deepEqual(readdirSync(dir), ["gemini-key.bin"]);
  }
});

test("OS storage failures report unavailable rather than saving a key", () => {
  const cipher = fakeCipher();
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => {
      throw new Error("backend unavailable");
    },
    encryptString: cipher.encrypt,
    decryptString: cipher.decrypt,
  };
  const { dir, ks } = store(safeStorageCipher(storage, "linux"));
  assert.equal(ks.set(FAKE_KEY).ok, false);
  assert.equal(ks.get(), null);
  assert.deepEqual(readdirSync(dir), []);
  storage.isEncryptionAvailable = () => {
    throw new Error("encryption unavailable");
  };
  assert.equal(ks.set(FAKE_KEY).ok, false);
  assert.equal(ks.get(), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("secure Linux backends and Windows/macOS can still save and read the key", () => {
  for (const [platform, backend] of [
    ["linux", "gnome_libsecret"],
    ["linux", "kwallet"],
    ["linux", "kwallet5"],
    ["linux", "kwallet6"],
    ["win32", null],
    ["darwin", null],
  ]) {
    const cipher = fakeCipher();
    const { ks } = store(
      safeStorageCipher(
        {
          isEncryptionAvailable: () => true,
          getSelectedStorageBackend: () => {
            if (!backend) throw new Error("Linux-specific method must not be called");
            return backend;
          },
          encryptString: cipher.encrypt,
          decryptString: cipher.decrypt,
        },
        platform,
      ),
    );
    assert.deepEqual(ks.set(FAKE_KEY), { ok: true });
    assert.equal(ks.get(), FAKE_KEY);
  }
});

test("a corrupt or foreign file reads as no key", () => {
  const { dir, ks } = store();
  writeFileSync(join(dir, "gemini-key.bin"), "garbage");
  const bad = {
    ...fakeCipher(),
    decrypt: () => {
      throw new Error("bad blob");
    },
  };
  assert.equal(new KeyStore(join(dir, "gemini-key.bin"), bad).get(), null);
  assert.ok(ks);
});

test("checkApiKey rejects empty, spaced and oversized keys, and trims", () => {
  assert.deepEqual(checkApiKey("  " + FAKE_KEY + "\n"), { ok: true, key: FAKE_KEY });
  for (const bad of ["", "   ", "has space inside", "a".repeat(300), 42, null, undefined]) {
    assert.equal(checkApiKey(bad).ok, false, String(bad));
  }
  const { ks } = store();
  assert.equal(ks.set("two words").ok, false);
});

test("redactSecrets removes the key and key-shaped strings from log lines", () => {
  const line = `request failed key=${FAKE_KEY} other AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
  const out = redactSecrets(line, [FAKE_KEY]);
  assert.ok(!out.includes(FAKE_KEY));
  assert.ok(!out.includes("AIzaSyAAAA"));
  assert.match(out, /\[redacted\]/);
  assert.equal(redactSecrets("nothing here", [FAKE_KEY]), "nothing here");
  assert.equal(
    redactSecrets("synthetic-key and synthetic-key-long", ["synthetic-key", "synthetic-key-long"]),
    "[redacted] and [redacted]",
  );
});

test("workerEnv hands the saved key to Gemini workers only", () => {
  const live = {
    BITBOT_SESSION: "gemini_live",
    PATH: "/bin",
    GEMINI_API_KEY: "from-shell",
    Gemini_Api_Key: "case-variant-gemini-shell",
    google_api_key: "case-variant-google-shell",
  };
  const env = workerEnv(live, FAKE_KEY);
  assert.equal(env.GEMINI_API_KEY, FAKE_KEY);
  assert.equal(env.GOOGLE_API_KEY, FAKE_KEY);
  assert.equal(env.Gemini_Api_Key, undefined);
  assert.equal(env.google_api_key, undefined);
  // Without a stored key the developer's shell variable still works.
  assert.equal(workerEnv(live).GEMINI_API_KEY, "from-shell");
  assert.equal(
    workerEnv({ ...live, GEMINI_API_KEY: undefined, GOOGLE_API_KEY: "google-shell" })
      .GOOGLE_API_KEY,
    "google-shell",
  );
  assert.equal(workerEnv({ BITBOT_SESSION: "gemini_live" }, null).GEMINI_API_KEY, undefined);
  assert.equal(live.GEMINI_API_KEY, "from-shell");
});

test("default and fake workers inherit neither API key variable, even if a key is saved", () => {
  for (const session of [undefined, "fake", "invalid"]) {
    for (const saved of [null, FAKE_KEY]) {
      const parent = {
        BITBOT_SESSION: session,
        GEMINI_API_KEY: "from-shell",
        GOOGLE_API_KEY: "from-google-shell",
        Gemini_Api_Key: "case-variant-gemini-shell",
        google_api_key: "case-variant-google-shell",
        PATH: "/bin",
      };
      const env = workerEnv(parent, saved);
      assert.equal(env.GEMINI_API_KEY, undefined);
      assert.equal(env.GOOGLE_API_KEY, undefined);
      assert.equal(env.Gemini_Api_Key, undefined);
      assert.equal(env.google_api_key, undefined);
      assert.equal(env.PATH, "/bin");
      assert.equal(parent.GEMINI_API_KEY, "from-shell");
      assert.equal(parent.GOOGLE_API_KEY, "from-google-shell");
    }
  }
});

test("the renderer API can save or remove a key but has no way to read it", () => {
  const read = (f) => readFileSync(join(app, f), "utf8");
  const { CHANNELS } = require(join(app, "dist/shared/ipc.js"));
  assert.deepEqual(
    Object.keys(CHANNELS)
      .filter((k) => /apikey/i.test(k))
      .sort(),
    ["apiKeyStatus", "removeApiKey", "setApiKey"],
  );
  for (const file of ["shared/ipc.ts", "preload/preload.ts"]) {
    assert.doesNotMatch(read(file), /(get|read|load|reveal)ApiKey/i, file);
  }
  // The status payload's whole shape: two booleans, no key field.
  assert.match(
    read("shared/ipc.ts"),
    /interface ApiKeyStatus \{[^}]*required: boolean;[^}]*configured: boolean;\s*\}/s,
  );
});

test("the key reaches the worker only through its environment, never the renderer or a log call", () => {
  const main = readFileSync(join(app, "main/main.ts"), "utf8");
  // Every call that sends to the renderer or logs must not mention the store.
  for (const line of main.split("\n")) {
    if (/webContents\.send|send\(/.test(line)) assert.doesNotMatch(line, /keyStore|shellKey/, line);
  }
  assert.match(main, /redactSecrets\(line, \[keyStore\?\.get\(\), shellKey\(\)\]\)/);
});
