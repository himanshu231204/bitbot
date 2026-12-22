// The site page works on its own, loads nothing from elsewhere and its links exist.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const html = read("site/index.html").toString();
const refs = (attr) => [...html.matchAll(new RegExp(`\\s${attr}="([^"]+)"`, "g"))].map((m) => m[1]);

test("the page loads only files in its own folder", () => {
  const css = read("site/style.css").toString();
  const loaded = [...refs("src"), ...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((m) =>
    Array.isArray(m) ? m[1] : m,
  );
  assert.ok(loaded.length >= 4);
  for (const path of loaded) {
    assert.doesNotMatch(path, /^(?:https?:)?\/\//);
    assert.ok(existsSync(new URL(`site/${path}`, root)), path);
  }
  assert.doesNotMatch(css, /url\(|@import/);
  assert.doesNotMatch(read("site/script.js").toString(), /fetch|XMLHttp|sendBeacon|cookie|Storage/);
});

test("links in the page and to this repository's files lead somewhere", () => {
  for (const href of refs("href")) {
    if (href.startsWith("#")) assert.ok(html.includes(`id="${href.slice(1)}"`), href);
    const file = /\/bitbot\/blob\/main\/([^#]+)/.exec(href);
    if (file) assert.ok(existsSync(new URL(file[1], root)), href);
  }
  assert.match(read("README.md").toString(), /^## Try it in a minute$/m);
});

test("the page's pictures are the ones in assets", () => {
  for (const [copy, source] of [
    ["site/img/demo.png", "assets/screenshots/demo.png"],
    ["site/img/bitbot-64.png", "assets/icons/bitbot-64.png"],
  ])
    assert.ok(read(copy).equals(read(source)), copy);
});
