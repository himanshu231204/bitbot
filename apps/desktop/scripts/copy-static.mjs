// Copies the app icons main uses for its windows into dist/assets.
// Vite builds the renderer, including its own copy of the logo.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(app, "..", "..", "assets", "icons");
const dist = join(app, "dist");

mkdirSync(join(dist, "assets"), { recursive: true });
for (const file of ["bitbot.ico", "bitbot-64.png", "bitbot-256.png"]) {
  cpSync(join(icons, file), join(dist, "assets", file));
}

// Fixed local-only PowerShell hosts (UI Automation, Start Menu shortcuts,
// foreground window), never run from the renderer. Copy every one, so a new
// host cannot be left out of the build.
const actionSource = join(app, "main", "actions");
const actionDist = join(dist, "main", "actions");
mkdirSync(actionDist, { recursive: true });
for (const host of readdirSync(actionSource).filter((f) => f.endsWith(".ps1"))) {
  cpSync(join(actionSource, host), join(actionDist, host));
}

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
