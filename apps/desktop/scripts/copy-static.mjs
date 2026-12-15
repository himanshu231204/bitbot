// Copies the renderer's static files and the app icons into dist/.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(app, "..", "..", "assets", "icons");
const dist = join(app, "dist");

mkdirSync(join(dist, "renderer"), { recursive: true });
mkdirSync(join(dist, "assets"), { recursive: true });
for (const file of ["index.html", "styles.css"]) {
  cpSync(join(app, "renderer", file), join(dist, "renderer", file));
}
for (const file of ["bitbot.ico", "bitbot-64.png", "bitbot-256.png"]) {
  cpSync(join(icons, file), join(dist, "assets", file));
}
