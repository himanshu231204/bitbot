// Launch the built desktop app under Playwright and drive it through the same
// window a person uses. The Python worker runs its fake session, so no
// credentials, microphone or network are needed.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const require = createRequire(import.meta.url);
// No trailing separator: on Windows Playwright quotes each argument by hand, and a final backslash
// would escape the closing quote.
const appDir = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
export const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
export const fixture = (name) => `${repoRoot}tests/fixtures/live/${name}`;

/**
 * Start the app. `env` overrides the defaults: BITBOT_FAKE_SCRIPT picks the
 * script, BITBOT_PYTHON a different worker command. Every launch is a first
 * run in its own empty profile; the welcome is closed unless `welcome` is set.
 */
export async function launch(env = {}, { welcome = false } = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), "bitbot-e2e-"));
  const args = [appDir, `--user-data-dir=${profile}`];
  if (process.platform === "linux") args.push("--no-sandbox"); // CI containers lack the setuid sandbox helper
  const app = await electron.launch({
    executablePath: require("electron"),
    args,
    timeout: 30_000,
    env: {
      ...process.env,
      BITBOT_SESSION: "fake",
      BITBOT_CAPTURE_FAKE_SCREEN: "0",
      // These tests check the bar's editable canvas. On Windows diagrams go to the desktop
      // by default and the canvas stays closed, so turn desktop drawing off here.
      BITBOT_DESKTOP_DRAW: "0",
      // Playwright waits for the "DevTools listening on" line on stderr; Windows prints it only with logging on.
      ELECTRON_ENABLE_LOGGING: "1",
      ...env,
    },
  });
  // Close the app if it never gets as far as showing the bar, so no Electron process is left behind.
  try {
    const page = await app.firstWindow();
    const logs = [];
    page.on("console", (m) => logs.push(`console.${m.type()}: ${m.text()}`));
    page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
    const proc = app.process();
    proc.stderr?.on("data", (d) => logs.push(`stderr: ${d}`.trimEnd()));
    await page.locator("#about").waitFor({ state: "attached" });
    app.once("close", () => {
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Windows may still hold a file; the system cleans its temp folder.
      }
    });
    await page.locator("#welcome").waitFor();
    if (!welcome) {
      await page.getByRole("button", { name: "Not now" }).click();
      await page.locator("#welcome").waitFor({ state: "detached" });
    }
    return { app, page, logs };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

/** Wait with a message that says what the bar showed when it ran out of time. */
export async function expectEventually(page, label, check, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    last = await check();
    if (last.ok) return last.value;
    if (Date.now() > deadline) {
      const shown = await page
        .evaluate(() => ({
          status: document.getElementById("status")?.textContent,
          notice: document.getElementById("notice")?.textContent,
          reply: document.getElementById("reply")?.textContent,
          nodes: [...document.querySelectorAll("#canvas .react-flow__node")].map(
            (n) => n.dataset.id,
          ),
        }))
        .catch((e) => ({ unreadable: String(e) }));
      throw new Error(
        `timed out waiting for ${label}; last: ${JSON.stringify(last.seen)}; bar: ${JSON.stringify(shown)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const nodeIds = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#canvas .react-flow__node")].map((n) => n.dataset.id).sort(),
  );

export async function waitForNodes(page, ids, timeout) {
  const want = [...ids].sort();
  return expectEventually(
    page,
    `diagram with nodes ${want.join(", ")}`,
    async () => {
      const got = await nodeIds(page);
      return { ok: JSON.stringify(got) === JSON.stringify(want), seen: got };
    },
    timeout,
  );
}

export async function startSession(page) {
  await page.locator("#session").click();
  if ((await page.locator("#bar-expand").getAttribute("aria-expanded")) === "false")
    await page.locator("#bar-expand").click();
  await page.locator("#ask-text").waitFor({ state: "visible" });
  await expectEventually(page, "the session to be listening", async () => {
    const enabled = await page.locator("#ask-text").isEnabled();
    return { ok: enabled, seen: { enabled } };
  });
}

export async function ask(page, text) {
  if ((await page.locator("#bar-expand").getAttribute("aria-expanded")) === "false")
    await page.locator("#bar-expand").click();
  await page.locator("#ask-text").fill(text);
  await page.locator("button[aria-label=Send]").click();
}

/** Record speech-audio events the renderer receives, so a test can see chunks and flushes. */
export async function recordSpeechAudio(page) {
  await page.evaluate(() => {
    window.__speech = [];
    window.bitbot.onSpeechAudio((e) => {
      window.__speech.push(e.kind === "chunk" ? "chunk" : "flush");
    });
  });
  return () => page.evaluate(() => [...window.__speech]);
}

/** On failure, say what the app logged; always close the app. */
export async function finish(session, error) {
  try {
    if (error) console.error(`app log:\n${session.logs.join("\n")}`);
  } finally {
    await session.app.close().catch(() => {});
  }
}
