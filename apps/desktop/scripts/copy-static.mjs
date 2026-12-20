// Copies the app icons main uses for its windows into dist/assets.
// Vite builds the renderer, including its own copy of the logo.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(app, "..", "..", "assets", "icons");
const dist = join(app, "dist");

mkdirSync(join(dist, "assets"), { recursive: true });
for (const file of ["bitbot.ico", "bitbot-64.png", "bitbot-256.png"]) {
  cpSync(join(icons, file), join(dist, "assets", file));
}

// Fixed local-only Windows UI Automation host (never run from the renderer).
for (const host of ["uia-snapshot.ps1", "uia-click.ps1"])
  cpSync(join(app, "main", host), join(dist, "main", host));

// Local, capture-protected renderers: the pointer (index.html, pointer.*) and the
// desktop drawing page (overlay.*, geometry.js). Copy only executable view assets.
mkdirSync(join(dist, "overlay"), { recursive: true });
for (const file of [
  "index.html",
  "pointer.css",
  "pointer.js",
  "overlay.html",
  "overlay.css",
  "overlay.js",
  "geometry.js",
]) {
  cpSync(join(app, "overlay", file), join(dist, "overlay", file));
}
