// Security settings of the desktop app, checked on the compiled output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const security = require(join(app, "dist/main/security.js"));
const directives = (csp) =>
  new Map(
    csp
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .map(([k, ...v]) => [k, v.join(" ")]),
  );

test("renderer windows are sandboxed and isolated, with no Node", () => {
  const prefs = security.secureWebPreferences("/x/preload.js");
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.nodeIntegrationInWorker, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.preload, "/x/preload.js");
});

test("the content security policy allows no inline or remote code", () => {
  const csp = directives(security.CONTENT_SECURITY_POLICY);
  assert.equal(csp.get("default-src"), "'none'");
  assert.equal(csp.get("script-src"), "'self'");
  assert.equal(csp.get("connect-src"), "'none'");
  assert.doesNotMatch(security.CONTENT_SECURITY_POLICY, /unsafe-inline|unsafe-eval|https?:/);
});

test("the page's meta CSP matches main's, apart from header-only directives", () => {
  const html = readFileSync(join(app, "renderer/index.html"), "utf8");
  const meta = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
  const fromMain = directives(security.CONTENT_SECURITY_POLICY);
  fromMain.delete("frame-ancestors"); // ignored in a meta tag
  assert.deepEqual(directives(meta), fromMain);
});

test("navigation is limited to BitBot's own page", () => {
  const own = "file:///C:/BitBot/resources/app.asar/dist/renderer/index.html";
  assert.equal(security.isAllowedNavigation(own, own), true);
  assert.equal(security.isAllowedNavigation("https://example.com/", own), false);
  assert.equal(security.isAllowedNavigation("file:///C:/Windows/win.ini", own), false);
  assert.equal(security.isAllowedNavigation("not a url", own), false);
});

test("no web permission is granted by default", () => {
  assert.equal(security.ALLOWED_PERMISSIONS.size, 0);
});

test("only the bar's own page gets the mic, and only in a mic session", () => {
  const page = "file:///C:/BitBot/dist/renderer/index.html";
  const ok = {
    permission: "media",
    mediaTypes: ["audio"],
    fromBar: true,
    url: page,
    pageUrl: page,
    micAllowed: true,
  };
  assert.equal(security.allowsPermission(ok), true);
  for (const change of [
    { permission: "display-capture" },
    { mediaTypes: ["video"] },
    { mediaTypes: ["audio", "video"] },
    { mediaTypes: [] },
    { fromBar: false },
    { url: "https://example.com/" },
    { micAllowed: false },
  ])
    assert.equal(security.allowsPermission({ ...ok, ...change }), false, JSON.stringify(change));
});
