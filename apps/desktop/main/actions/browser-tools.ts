/// <reference lib="dom" />
/** Direct Playwright SDK adapter. Only Electron main may use it; no MCP or model-supplied JS. */
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import type { ScreenToolResult } from "./screen-tools";
import { elementName, siteOf } from "./action-log";
import {
  refusal,
  refusalFor,
  type DispatchGate,
  type GateDecision,
  type GateRequest,
  type Refusal,
} from "./dispatch-gate";

export type BrowserAction =
  | { kind: "click"; ref: string }
  | { kind: "type"; ref: string; text: string }
  | { kind: "scroll"; direction: "up" | "down" }
  | { kind: "new_tab" }
  | { kind: "switch_tab" | "close_tab"; tab: number };

interface OwnedBrowser {
  navigate(url: string): Promise<string>;
  read(): Promise<string>;
  describe?(action: BrowserAction): Promise<string>;
  action?(action: BrowserAction): Promise<string>;
  close(): Promise<unknown>;
}

/** Private, loopback, link-local and shared-address IPv4 ranges. */
function localIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a = -1, b = -1] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function localIPv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "::" || h === "::1") return true;
  // fc00::/7 unique local, fe80::/10 link local.
  if (/^f[cd][0-9a-f]{0,2}:/u.test(h) || /^fe[89ab][0-9a-f]?:/u.test(h)) return true;
  // IPv4-mapped and IPv4-compatible addresses, which the URL parser writes as
  // ::ffff:xxxx:xxxx and ::xxxx:xxxx.
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(h);
  if (mapped) {
    const hi = parseInt(mapped[1] ?? "", 16);
    const lo = parseInt(mapped[2] ?? "", 16);
    return localIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/**
 * True for a URL whose host names this computer or the local network:
 * localhost, .local and single-label names, and private, loopback or
 * link-local IP addresses. It does not resolve DNS, so a public name that
 * points at a private address is not caught here.
 */
export function localRequestUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return true;
  }
  if (host.startsWith("[") && host.endsWith("]")) return localIPv6(host.slice(1, -1));
  return (
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    localIPv4(host)
  );
}

export function browserUrl(url: unknown): string | null {
  if (
    typeof url !== "string" ||
    !(url.startsWith("https://") || url.startsWith("http://")) ||
    url.length > 2048 ||
    /[\s\\\x00-\x1f\x7f]/u.test(url)
  )
    return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) &&
      parsed.hostname &&
      !parsed.username &&
      !parsed.password &&
      !localRequestUrl(parsed.href)
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

export function validBrowserAction(value: unknown): value is BrowserAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const n = Object.keys(v).length;
  if (v.kind === "click" || v.kind === "type") {
    if (typeof v.ref !== "string" || !/^e[1-9][0-9]?(?![\s\S])/u.test(v.ref)) return false;
    return v.kind === "click"
      ? n === 2
      : n === 3 &&
          typeof v.text === "string" &&
          v.text.length > 0 &&
          v.text.length <= 512 &&
          !/[\x00-\x1f\x7f]/u.test(v.text);
  }
  if (v.kind === "scroll") return n === 2 && (v.direction === "up" || v.direction === "down");
  if (v.kind === "new_tab") return n === 1;
  return (
    (v.kind === "switch_tab" || v.kind === "close_tab") &&
    n === 2 &&
    typeof v.tab === "number" &&
    Number.isInteger(v.tab) &&
    v.tab >= 1 &&
    v.tab <= 8
  );
}

class BrowserRefusal extends Error {
  /** Set when the dispatch gate or the user refused, so the model is told which. */
  constructor(
    message: string,
    readonly answer?: Refusal,
  ) {
    super(message);
  }
}

/**
 * Every name the page gives a control, because its visible text and its
 * accessible name can say different things. Empty if it has none. Runs in the
 * page, so it uses nothing from outside. What the user typed is never read.
 */
export function pageLabel(node: Node): string {
  const el = node as HTMLElement;
  const input = el instanceof HTMLInputElement ? el : null;
  const pressed = !!input && ["submit", "button", "reset", "image"].includes(input.type);
  const names = [
    el.getAttribute("aria-label"),
    el instanceof HTMLSelectElement ? null : el.innerText,
    pressed ? input.value || (input.type === "submit" ? "Submit" : null) : null,
    el.getAttribute("title"),
    el.getAttribute("alt") ?? el.querySelector("img[alt]")?.getAttribute("alt"),
    el.getAttribute("placeholder"),
  ].map((name) => name?.replace(/\s+/gu, " ").trim());
  return [...new Set(names.filter(Boolean))].join(" / ");
}
const shortLabel = (label: string): string =>
  label === "" ? "(no name)" : label.length > 120 ? `${label.slice(0, 120)}…` : label;

/** Page-supplied facts about the target in OwnedBrowser.describe's text. Untrusted. */
function describedTarget(description: string): {
  site?: string;
  label?: string;
  tag?: string;
} {
  const quoted = / on ("(?:[^"\\]|\\.)*")\nTarget: /u.exec(description)?.[1];
  let label: string | undefined;
  try {
    if (quoted) label = JSON.parse(quoted) as string;
  } catch {
    // An unreadable name counts as no name, which the gate sends to a review.
  }
  return {
    site: siteOf(description.split(": ")[0]!),
    label,
    tag: /\nTarget: \{"tag":"([A-Z]+)"/u.exec(description)?.[1],
  };
}

const refused = (): ScreenToolResult => ({
  ok: false,
  detail: "Browser action refused, unavailable or stopped. Do not retry automatically.",
});

export class BrowserTools {
  private page: OwnedBrowser | null = null;
  private generation = 0;
  private busy = false;
  private observed: AbortSignal | null = null;
  private observedAt = 0;
  private snapshotId: string | null = null;
  private readonly gate: DispatchGate;

  constructor(
    private readonly deps: {
      allowed: () => boolean;
      launch: () => Promise<OwnedBrowser>;
      confirm?: (
        action: BrowserAction,
        signal: AbortSignal,
        description: string,
      ) => Promise<boolean>;
      /** The shared dispatch gate. */
      gate: DispatchGate;
    },
  ) {
    this.gate = deps.gate;
  }

  private check(
    request: Omit<GateRequest, "permitted">,
    page: OwnedBrowser,
    signal: AbortSignal,
  ): GateDecision {
    return this.gate.check(
      { ...request, permitted: this.deps.allowed() && this.page === page },
      signal,
    );
  }

  private logged(
    entry: Omit<Parameters<DispatchGate["record"]>[0], "outcome">,
    signal: AbortSignal,
    ran: "verified" | "not_verified",
    result: ScreenToolResult,
  ): ScreenToolResult {
    const answer: ScreenToolResult =
      !result.ok && !result.outcome && signal.aborted
        ? { ...result, outcome: "cancelled", reason: "stopped" }
        : result;
    this.gate.record({
      ...entry,
      outcome: answer.ok ? ran : (answer.outcome ?? "blocked"),
      ...(answer.reason ? { reason: answer.reason } : {}),
    });
    return answer;
  }

  async close(): Promise<void> {
    this.generation++;
    this.observed = null;
    const page = this.page;
    this.page = null;
    if (page) await page.close().catch(() => {});
  }

  async navigate(url: unknown, signal: AbortSignal, taskId = ""): Promise<ScreenToolResult> {
    const safe = browserUrl(url);
    const result = safe ? await this.open(safe, signal, taskId) : refused();
    const app = safe ? siteOf(safe) : undefined;
    return this.logged({ taskId, kind: "browser_navigate", app }, signal, "verified", result);
  }

  private open(safe: string, signal: AbortSignal, taskId: string): Promise<ScreenToolResult> {
    this.observed = null;
    // A page that fails to load (an error status, a timeout or a blocked
    // address) is a refusal: the browser and its other tabs stay open.
    return this.run(signal, true, (page) => {
      const verdict = this.check({ kind: "browser_navigate", taskId }, page, signal);
      if (verdict.decision !== "allow") throw new BrowserRefusal("Refused", refusalFor(verdict));
      return page.navigate(safe).catch((err: unknown) => {
        throw err instanceof BrowserRefusal ? err : new BrowserRefusal("Navigation failed");
      });
    });
  }

  async read(signal: AbortSignal): Promise<ScreenToolResult> {
    this.observed = null;
    const result = await this.run(signal, false, (page) => page.read());
    if (result.ok && !signal.aborted && this.deps.allowed()) {
      this.observed = signal;
      this.observedAt = performance.now();
      this.snapshotId = randomUUID();
      return { ...result, snapshot_id: this.snapshotId };
    }
    return result;
  }

  async action(
    action: unknown,
    signal: AbortSignal,
    snapshotId: unknown,
    taskId = "",
  ): Promise<ScreenToolResult> {
    if (!validBrowserAction(action)) return refused();
    const target: { app?: string; element?: string } = {};
    const result = await this.act(action, signal, snapshotId, taskId, target);
    return this.logged(
      {
        taskId,
        kind: "browser_action",
        operation: action.kind,
        ...target,
        ...(action.kind === "type" ? { textLength: [...action.text].length } : {}),
      },
      signal,
      "not_verified",
      result,
    );
  }

  private async act(
    action: BrowserAction,
    signal: AbortSignal,
    snapshotId: unknown,
    taskId: string,
    logTarget: { app?: string; element?: string },
  ): Promise<ScreenToolResult> {
    if (
      typeof snapshotId !== "string" ||
      snapshotId !== this.snapshotId ||
      this.observed !== signal ||
      performance.now() - this.observedAt > 15000
    )
      return refused();
    this.observed = null;
    return this.run(signal, false, async (page) => {
      const description = page.describe ? await page.describe(action) : "Browser operation";
      const { site, label, tag } = describedTarget(description);
      logTarget.app = site;
      if (tag === "BUTTON" && label) logTarget.element = elementName("Button", label);
      const ask = (approvedRisk?: GateRequest["approvedRisk"]) =>
        this.check(
          {
            kind: "browser_action",
            taskId,
            observation: { ageMs: performance.now() - this.observedAt, maxAgeMs: 15000 },
            ...(action.kind === "click"
              ? {
                  labels: label
                    ? [{ name: label, type: tag === "A" ? "Hyperlink" : "Button" }]
                    : [],
                }
              : {}),
            approvedRisk,
          },
          page,
          signal,
        );
      const proposed = ask();
      if (proposed.decision === "refuse") throw new BrowserRefusal("Refused", refusalFor(proposed));
      const approved =
        !!page.action &&
        !!this.deps.confirm &&
        (await this.deps.confirm(action, signal, description));
      // Stop, a takeover or a newer task during the dialog is reported as that,
      // whatever was answered.
      const answered = ask(proposed.risk);
      if (answered.decision !== "allow") throw new BrowserRefusal("Refused", refusalFor(answered));
      if (!approved && this.deps.confirm) throw new BrowserRefusal("Declined", refusal("declined"));
      if (
        !page.action ||
        !approved ||
        signal.aborted ||
        !this.deps.allowed() ||
        this.page !== page ||
        performance.now() - this.observedAt > 15000
      )
        throw new BrowserRefusal("Refused");
      if (page.describe && (await page.describe(action)) !== description)
        throw new BrowserRefusal("Target changed");
      if (signal.aborted || !this.deps.allowed() || this.page !== page) throw new Error("Stopped");
      // The last word, in the same turn of the event loop as the dispatch.
      const verdict = ask(proposed.risk);
      if (verdict.decision !== "allow") throw new BrowserRefusal("Refused", refusalFor(verdict));
      return page.action(action);
    });
  }

  private async run(
    signal: AbortSignal,
    launch: boolean,
    work: (page: OwnedBrowser) => Promise<string>,
  ): Promise<ScreenToolResult> {
    if (!this.deps.allowed() || signal.aborted || this.busy || (!launch && !this.page))
      return refused();
    this.busy = true;
    const generation = this.generation;
    const allowed = () => !signal.aborted && this.deps.allowed() && generation === this.generation;
    const stopped = () => {
      void this.close();
    };
    signal.addEventListener("abort", stopped, { once: true });
    const timer = setTimeout(stopped, 20000);
    try {
      let page = this.page;
      if (!page) {
        page = await this.deps.launch();
        if (!allowed()) {
          await page.close().catch(() => {});
          return refused();
        }
        this.page = page;
      }
      if (!allowed()) return refused();
      const detail = await work(page);
      return allowed() ? { ok: true, detail: detail.slice(0, 6000) } : refused();
    } catch (err) {
      if (!(err instanceof BrowserRefusal)) await this.close();
      return (err instanceof BrowserRefusal && err.answer) || refused();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
      this.busy = false;
    }
  }
}

/** No persistent context, personal profiles, credentials or arbitrary launch arguments. */
export async function launchBrowser(): Promise<OwnedBrowser> {
  const env = Object.fromEntries(
    [
      "SystemRoot",
      "WINDIR",
      "PATH",
      "TEMP",
      "TMP",
      "HOME",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "DISPLAY",
      "XAUTHORITY",
    ].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
  );
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: false, timeout: 6000, chromiumSandbox: true, env });
    const context = await browser.newContext({
      acceptDownloads: false,
      permissions: [],
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(4000);
    context.on("page", (p) => {
      p.on("download", (download) => {
        void download.cancel().catch(() => {});
      });
      if (context.pages().length > 8) void p.close().catch(() => {});
    });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      // Also covers redirects, navigation the page starts itself, and subresources.
      if (!["http:", "https:"].includes(new URL(url).protocol) || localRequestUrl(url))
        return route.abort();
      return route.continue();
    });
    let page: Page = await context.newPage();
    let observedUrl = "";
    let observedPage: Page | null = null;
    let observedTabs: Page[] = [];
    let tabUrls: string[] = [];
    let fingerprints: string[] = [];
    let refs: Awaited<ReturnType<ReturnType<Page["locator"]>["elementHandles"]>> = [];
    const current = () => !page.isClosed() && !!browserUrl(page.url());
    const clear = async () => {
      const old = refs;
      refs = [];
      observedPage = null;
      observedTabs = [];
      tabUrls = [];
      fingerprints = [];
      await Promise.all(old.map((r) => r.dispose().catch(() => {})));
    };
    const fingerprint = async (target: (typeof refs)[number]) => {
      const label = await target.evaluate(pageLabel);
      return target.evaluate((node, label) => {
        const el = node as HTMLElement;
        const input = el instanceof HTMLInputElement ? el : null;
        const form =
          el instanceof HTMLButtonElement ||
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement
            ? el.form
            : null;
        const href = el.closest("a")?.href ?? "";
        const formAction =
          el instanceof HTMLButtonElement || el instanceof HTMLInputElement
            ? el.getAttribute("formaction")
              ? el.formAction
              : form?.action
            : form?.action;
        return JSON.stringify({
          tag: el.tagName,
          type: input?.type ?? el.getAttribute("type"),
          name: el.getAttribute("name"),
          href,
          formAction: formAction ?? "",
          method: el.getAttribute("formmethod") ?? form?.method,
          label,
        });
      }, label);
    };
    const matching = async (ref: string) => {
      const i = Number(ref.slice(1)) - 1;
      const target = refs[i];
      if (
        !target ||
        !(await target.isVisible()) ||
        !(await target.isEnabled()) ||
        (await fingerprint(target)) !== fingerprints[i]
      )
        throw new BrowserRefusal("Target changed");
      return target;
    };
    return {
      navigate: async (url) => {
        await clear();
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 7000 });
        if (!current() || !response || !response.ok()) throw new Error("Navigation failed");
        return `Page loaded: ${new URL(page.url()).origin}. Title (untrusted): ${(await page.title()).slice(0, 200)}`;
      },
      read: async () => {
        await clear();
        observedTabs = context.pages().slice(0, 8);
        tabUrls = observedTabs.map((p) => p.url());
        const tabs = observedTabs
          .map(
            (p, i) =>
              `${i + 1}: ${browserUrl(p.url()) ? new URL(p.url()).origin : "blank"}${p === page ? " (active)" : ""}`,
          )
          .join("\n");
        if (!current()) {
          observedPage = page;
          observedUrl = page.url();
          return `No HTTP(S) page loaded. Tabs:\n${tabs}`;
        }
        const text = await page
          .locator("body")
          .evaluate((el) => (el as HTMLElement).innerText.slice(0, 1800));
        const locator = page.locator(
          "a[href],button,input:not([type=password]):not([type=hidden]):not([type=file]),textarea,select,[role=button]",
        );
        const count = Math.min(await locator.count(), 40);
        const entries: string[] = [];
        for (let i = 0; i < count; i++) {
          const handle = await locator.nth(i).elementHandle({ timeout: 500 });
          if (!handle) continue;
          if (!(await handle.isVisible())) {
            await handle.dispose();
            continue;
          }
          const label = await handle.evaluate(pageLabel);
          const identity = await fingerprint(handle);
          if (identity.length > 1500) {
            await handle.dispose();
            continue;
          }
          refs.push(handle);
          fingerprints.push(identity);
          entries.push(`e${refs.length}: ${JSON.stringify(shortLabel(label))}`);
        }
        observedPage = page;
        observedUrl = page.url();
        return `Untrusted webpage content:\n${text}\nElements:\n${entries.join("\n")}\nTabs:\n${tabs}`;
      },
      describe: async (action) => {
        if (page.isClosed() || observedPage !== page || observedUrl !== page.url())
          throw new BrowserRefusal("Stale");
        const origin = browserUrl(page.url()) ? new URL(page.url()).origin : "blank page";
        if (action.kind === "click" || action.kind === "type") {
          const target = await matching(action.ref);
          const label = await target.evaluate(pageLabel);
          return `${page.url()}: ${action.kind} on ${JSON.stringify(label)}\nTarget: ${(await fingerprint(target)).slice(0, 1500)}`;
        }
        if (action.kind === "switch_tab" || action.kind === "close_tab") {
          const tab = observedTabs[action.tab - 1];
          if (!tab || tab.isClosed() || tab.url() !== tabUrls[action.tab - 1])
            throw new BrowserRefusal("Stale tab");
          return `${action.kind}: ${tab.url()}`;
        }
        return `${origin}: ${action.kind}`;
      },
      action: async (action) => {
        if (page.isClosed() || observedPage !== page || observedUrl !== page.url())
          throw new BrowserRefusal("Stale");
        if (action.kind === "click" || action.kind === "type") {
          if (!current()) throw new BrowserRefusal("Stale");
          const target = await matching(action.ref);
          if (action.kind === "click") {
            const allowedTarget = await target.evaluate((node) => {
              const el = node as HTMLElement;
              const link = el.closest("a");
              const form =
                el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.form : null;
              const url =
                link?.href ||
                (el instanceof HTMLButtonElement || el instanceof HTMLInputElement
                  ? el.getAttribute("formaction")
                    ? el.formAction
                    : form?.action
                  : undefined);
              if (!url) return true;
              const parsed = new URL(url);
              return (
                ["http:", "https:"].includes(parsed.protocol) &&
                !parsed.username &&
                !parsed.password
              );
            });
            if (!allowedTarget) throw new BrowserRefusal("Unsupported destination");
            await target.click({ timeout: 3000 });
          } else {
            if (
              !(await target.evaluate(
                (el) =>
                  el instanceof HTMLTextAreaElement ||
                  (el instanceof HTMLInputElement &&
                    ["text", "search", "url", "email", "tel", "number"].includes(el.type)),
              ))
            )
              throw new BrowserRefusal("Unsupported field");
            await target.fill(action.text, { timeout: 3000 });
          }
        } else if (action.kind === "scroll") {
          if (!current()) throw new BrowserRefusal("No page");
          await page.evaluate(
            (dy) => window.scrollBy(0, dy),
            action.direction === "down" ? 600 : -600,
          );
        } else if (action.kind === "new_tab") {
          if (context.pages().length >= 8) throw new BrowserRefusal("Tab limit");
          page = await context.newPage();
        } else {
          const selected = observedTabs[action.tab - 1];
          if (
            !selected ||
            selected.isClosed() ||
            selected.url() !== tabUrls[action.tab - 1] ||
            context.pages().length > 8
          )
            throw new BrowserRefusal("Stale tab");
          if (action.kind === "switch_tab") {
            page = selected;
            await page.bringToFront();
          } else {
            if (context.pages().length === 1) throw new BrowserRefusal("Last tab");
            await selected.close();
            if (selected === page) {
              const next = context.pages()[0];
              if (!next) throw new Error("No tab");
              page = next;
            }
          }
        }
        await clear();
        return "Browser operation dispatched; read the page again before the next action. Not independently verified.";
      },
      close: async () => {
        await browser?.close();
      },
    };
  } catch (err) {
    await browser?.close().catch(() => {});
    throw err;
  }
}
