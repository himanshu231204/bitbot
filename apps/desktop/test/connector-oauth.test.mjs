// Connector sign-in and credential storage (#49, #50): PKCE, loopback redirect,
// state check. A local server stands in for Google; no account is used.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeGoogle } from "./helpers/fake-google.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { OAuthError, refreshAccess, signIn } = require(join(app, "dist/main/connectors/oauth.js"));
const { ConnectorStore } = require(join(app, "dist/main/connectors/connector-store.js"));

const cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const fail = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => e,
  );
const CLIENT = { clientId: "id.apps.googleusercontent.com", clientSecret: "test-secret" };

async function setup(options) {
  const google = await startFakeGoogle(options);
  cleanup.push(() => google.stop());
  const start = (over = {}) =>
    signIn({
      ...google.endpoints,
      ...CLIENT,
      scopes: ["scope.read", "scope.write"],
      signal: new AbortController().signal,
      openExternal: google.browser,
      ...over,
    });
  return { google, start };
}

test("signs in through the system browser with PKCE, a loopback redirect and a state", async () => {
  const { google, start } = await setup();
  const tokens = await start();
  assert.equal(tokens.accessToken, "access-1");
  assert.equal(tokens.refreshToken, "refresh-1");
  assert.deepEqual(tokens.scopes, ["scope.read", "scope.write"]);
  assert.ok(tokens.expiresInMs > 0);

  const q = google.opened[0].searchParams;
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("scope"), "scope.read scope.write");
  assert.match(q.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(q.get("state").length >= 32);
  assert.equal(google.opened[0].href.includes("test-secret"), false);
  const [exchange] = google.tokenRequests;
  assert.equal(exchange.grant_type, "authorization_code");
  assert.equal(exchange.redirect_uri, q.get("redirect_uri"));
  assert.equal(
    createHash("sha256").update(exchange.code_verifier).digest("base64url"),
    q.get("code_challenge"),
  );
  // The loopback server is gone.
  await assert.rejects(fetch(q.get("redirect_uri")));
});

test("a redirect with a wrong or missing state is ignored; the real one still works", async () => {
  const { google, start } = await setup();
  const tokens = await start({
    openExternal: async (url) => {
      const q = new URL(url).searchParams;
      const back = q.get("redirect_uri");
      for (const query of [
        "?code=evil&state=wrong",
        "?code=evil",
        `?state=${q.get("state")}x&code=e`,
      ])
        assert.equal((await fetch(back + "/" + query)).status, 404);
      const post = await fetch(`${back}/?code=evil&state=${q.get("state")}`, { method: "POST" });
      assert.equal(post.status, 404);
      await google.browser(url);
    },
  });
  assert.equal(tokens.accessToken, "access-1");
  assert.equal(google.tokenRequests.length, 1);
});

test("a user who says no ends the sign-in without a token request", async () => {
  const { google, start } = await setup({ consent: "access_denied" });
  const e = await fail(start());
  assert.ok(e instanceof OAuthError);
  assert.equal(e.code, "access_denied");
  assert.equal(google.tokenRequests.length, 0);
});

test("cancelling or timing out closes the loopback server", async () => {
  for (const [over, code] of [
    [{ timeoutMs: 30 }, "timeout"],
    [{ signal: AbortSignal.timeout(30) }, "cancelled"],
  ]) {
    const { google, start } = await setup();
    let back;
    const e = await fail(
      start({
        ...over,
        openExternal: async (url) => void (back = new URL(url).searchParams.get("redirect_uri")),
      }),
    );
    assert.equal(e.code, code);
    await assert.rejects(fetch(back));
    assert.equal(google.tokenRequests.length, 0);
  }
});

test("a cancel during the token exchange yields no tokens", async () => {
  const stop = new AbortController();
  const { start } = await setup({ onToken: () => stop.abort() });
  const granted = [];
  const onGrant = (token) => granted.push(token);
  assert.equal((await fail(start({ signal: stop.signal, onGrant }))).code, "cancelled");
  assert.deepEqual(granted, ["refresh-1"], "the caller can still revoke what Google issued");
});

test("a refresh returns a new access token; a revoked grant is told apart from an outage", async () => {
  const { google } = await setup();
  const refresh = () =>
    refreshAccess({
      ...google.endpoints,
      ...CLIENT,
      refreshToken: "refresh-1",
      signal: new AbortController().signal,
    });
  assert.equal((await refresh()).accessToken, "access-1");
  google.next = { status: 400, body: { error: "invalid_grant", error_description: "SECRET" } };
  const revoked = await fail(refresh());
  assert.equal(revoked.code, "invalid_grant");
  assert.doesNotMatch(revoked.message, /SECRET/);
  google.next = { status: 503, body: {} };
  assert.equal((await fail(refresh())).code, "unavailable");
});

const cipher = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s) => Buffer.from(s).map((b) => b ^ 0x5a),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString(),
});
function storeIn() {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-conn-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, "sub");
  const file = join(folder, "connectors.bin");
  return { folder, open: (c = cipher()) => new ConnectorStore(file, c) };
}
/** Deletes fail while `on`, as when another program holds the file open on Windows. */
function lockedFiles(match) {
  const { rmSync: real } = fs;
  const lock = { on: true };
  fs.rmSync = (file, ...rest) => {
    if (lock.on && match.test(String(file))) throw new Error("EBUSY");
    return real(file, ...rest);
  };
  cleanup.push(() => (fs.rmSync = real));
  return lock;
}

test("credentials are stored encrypted, each connector on its own", () => {
  const { folder, open } = storeIn();
  const store = open();
  assert.equal(store.get("buffer"), null);
  assert.equal(store.set("buffer", { apiKey: "test-key" }), true);
  assert.equal(store.set("gmail", { refreshToken: "test-refresh" }), true);
  for (const name of readdirSync(folder)) {
    assert.equal(readFileSync(join(folder, name)).includes("test-"), false);
    if (process.platform !== "win32")
      assert.equal(statSync(join(folder, name)).mode & 0o777, 0o600);
  }
  assert.deepEqual(open().get("buffer"), { apiKey: "test-key" });
  assert.equal(store.remove("buffer"), true);
  assert.equal(store.get("buffer"), null);
  assert.deepEqual(store.get("gmail"), { refreshToken: "test-refresh" });
  assert.equal(store.remove("gmail"), true);
  assert.deepEqual(readdirSync(folder), []);
});

test("an unreadable credential is told apart from a missing one and harms no other", () => {
  const { open } = storeIn();
  const good = open();
  good.set("gmail", { refreshToken: "test-refresh" });
  good.set("buffer", { apiKey: "test-key" });
  const bad = open({
    ...cipher(),
    decrypt: () => {
      throw new Error("DPAPI");
    },
  });
  assert.throws(() => bad.get("gmail"), /could not be read/);
  assert.equal(bad.get("sends"), null, "missing is not an error");
  bad.remove("buffer");
  bad.set("buffer", { apiKey: "test-other" });
  assert.deepEqual(open().get("gmail"), { refreshToken: "test-refresh" });
});

test("a credential that cannot be deleted stays disconnected, also after a restart", () => {
  const { folder, open } = storeIn();
  const store = open();
  store.set("gmail", { refreshToken: "test-refresh" });
  const lock = lockedFiles(/gmail\.bin$/);
  assert.equal(store.remove("gmail"), false);
  assert.equal(store.get("gmail"), null);
  assert.equal(open().get("gmail"), null, "after a restart");
  assert.ok(readdirSync(folder).some((n) => n.endsWith("gmail.bin")));
  lock.on = false;
  assert.equal(open().get("gmail"), null);
  assert.deepEqual(readdirSync(folder), [], "the delete was tried again");
  // Connecting again ends the disconnected mark.
  assert.equal(store.set("gmail", { refreshToken: "test-2" }), true);
  assert.deepEqual(open().get("gmail"), { refreshToken: "test-2" });
});

test("without an OS key store nothing is saved", () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-conn-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ConnectorStore(join(dir, "c.bin"), cipher(false));
  assert.equal(store.available(), false);
  assert.equal(store.set("buffer", { apiKey: "test-key" }), false);
  assert.throws(() => statSync(join(dir, "c.bin")));
});
