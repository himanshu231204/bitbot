// The preload bridge and the renderer page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const read = (p) => readFileSync(join(app, p), "utf8");

test("preload uses the same channel names as main", () => {
  const { CHANNELS, EVENTS } = require(join(app, "dist/shared/ipc.js"));
  const preload = read("preload/preload.ts");
  for (const channel of [...Object.values(CHANNELS), ...Object.values(EVENTS)]) {
    assert.ok(preload.includes(`"${channel}"`), `preload is missing ${channel}`);
  }
});

test("preload exposes one API object and never ipcRenderer itself", () => {
  const preload = read("preload/preload.ts");
  assert.equal(preload.match(/exposeInMainWorld\(/g).length, 1);
  assert.match(preload, /exposeInMainWorld\("bitbot", api\)/);
  assert.doesNotMatch(preload, /exposeInMainWorld\([^)]*ipcRenderer/);
});

test("sandboxed preload loads no local modules at run time", () => {
  const compiled = read("dist/preload/preload.js");
  const required = [...compiled.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(required, ["electron"]);
});

test("the renderer page has no inline scripts or styles, before or after the build", () => {
  for (const file of ["renderer/index.html", "dist/renderer/index.html"]) {
    const html = read(file);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, file);
    assert.doesNotMatch(html, /<style[\s>]/, file);
    assert.doesNotMatch(html, /\sstyle="/, file);
    assert.doesNotMatch(html, /\son[a-z]+="/, file);
  }
});

test("the built renderer loads only local files", () => {
  const html = read("dist/renderer/index.html");
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.match(url, /^\.\//, `${url} is not a relative local path`);
  }
});

test("icons the app and installer need are in the build", () => {
  for (const file of ["bitbot.ico", "bitbot-64.png", "bitbot-256.png"]) {
    assert.ok(existsSync(join(app, "dist/assets", file)), file);
  }
});
