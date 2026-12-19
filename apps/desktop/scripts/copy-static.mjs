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
cpSync(join(app, "main", "uia-snapshot.ps1"), join(dist, "main", "uia-snapshot.ps1"));

// The desktop overlay's own page and scripts (render only; see overlay/README.md).
mkdirSync(join(dist, "overlay"), { recursive: true });
for (const file of ["overlay.html", "overlay.css", "overlay.js", "geometry.js"]) {
  cpSync(join(app, "overlay", file), join(dist, "overlay", file));
}
