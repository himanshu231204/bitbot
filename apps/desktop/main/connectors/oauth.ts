/**
 * OAuth for a desktop app (#49): system browser, PKCE (S256), a one-time
 * loopback redirect and a state check, as in RFC 8252 and Google's guide for
 * installed apps. Electron-free; the caller opens the browser and stores the
 * tokens. Error text from the provider is reduced to its error code.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface OAuthClient {
  tokenUrl: string;
  clientId: string;
  /** Google issues one to desktop apps but does not treat it as confidential. */
  clientSecret?: string;
}

export interface AccessGrant {
  accessToken: string;
  expiresInMs: number;
  /** Null when the provider kept the earlier one. */
  refreshToken: string | null;
  scopes: string[];
}

export class OAuthError extends Error {
  constructor(readonly code: string) {
    super(`sign-in failed: ${code}`);
    this.name = "OAuthError";
  }
}

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

const errorCode = (value: unknown): string =>
  typeof value === "string" && /^[a-z_]{1,40}$/.test(value) ? value : "unavailable";

async function tokenRequest(
  client: OAuthClient,
  params: Record<string, string>,
  signal: AbortSignal,
  onGrant?: (token: string) => void,
): Promise<AccessGrant> {
  const body = new URLSearchParams({
    client_id: client.clientId,
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
    ...params,
  });
  let ok: boolean;
  let reply: Record<string, unknown>;
  try {
    const res = await fetch(client.tokenUrl, {
      method: "POST",
      body,
      redirect: "error",
      // A new grant is waited for even after a cancel, so it can be revoked.
      signal: AbortSignal.any([
        ...(onGrant ? [] : [signal]),
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]),
    });
    ok = res.ok;
    reply = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new OAuthError(signal.aborted ? "cancelled" : "unavailable");
  }
  const { access_token, expires_in, refresh_token, scope } = reply ?? {};
  const issued = [refresh_token, access_token].find((t) => typeof t === "string" && t);
  if (ok && issued) onGrant?.(issued as string);
  if (signal.aborted) throw new OAuthError("cancelled");
  if (!ok) throw new OAuthError(errorCode(reply?.error));
  if (typeof access_token !== "string" || !access_token || !(Number(expires_in) > 0))
    throw new OAuthError("unavailable");
  return {
    accessToken: access_token,
    expiresInMs: Number(expires_in) * 1000,
    refreshToken: typeof refresh_token === "string" && refresh_token ? refresh_token : null,
    scopes: typeof scope === "string" ? scope.split(" ").filter(Boolean) : [],
  };
}

const PAGE = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>BitBot</title><p>${text} You can close this tab.</p>`;

/** Waits for the one redirect that carries our state, then closes the server. */
function listen(
  state: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ redirectUri: string; code: Promise<string>; close: () => void }> {
  return new Promise((ready, failed) => {
    let settle!: { ok: (code: string) => void; no: (error: OAuthError) => void };
    const code = new Promise<string>((ok, no) => (settle = { ok, no }));
    code.catch(() => {}); // the caller may never get to await it
    let redirectUri = "";
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const given = Buffer.from(url.searchParams.get("state") ?? "");
      const wanted = Buffer.from(state);
      const mine =
        req.method === "GET" &&
        url.pathname === "/" &&
        `http://${req.headers.host}` === redirectUri &&
        given.length === wanted.length &&
        timingSafeEqual(given, wanted);
      const granted = url.searchParams.get("code");
      const denied = url.searchParams.get("error");
      // Any page in the browser can call this port, so a stray request is not
      // an answer and does not end the sign-in.
      if (!mine || (!granted && !denied)) {
        res.writeHead(404, { connection: "close" }).end();
        return;
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
        connection: "close",
      });
      res.end(PAGE(granted ? "BitBot received the answer." : "BitBot was not connected."));
      if (granted) settle.ok(granted);
      else settle.no(new OAuthError(errorCode(denied)));
    });
    const onAbort = () => {
      settle.no(new OAuthError("cancelled"));
    };
    const timer = setTimeout(() => settle.no(new OAuthError("timeout")), timeoutMs);
    const close = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      server.close();
      // Let the "you can close this tab" page finish, then drop what is left.
      setTimeout(() => server.closeAllConnections(), 500).unref();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    server.once("error", () => {
      close();
      failed(new OAuthError("unavailable"));
    });
    server.listen(0, "127.0.0.1", () => {
      redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      ready({ redirectUri, code, close });
    });
  });
}

/** Asks the user in their own browser. Resolves only for the redirect with our state. */
export async function signIn(
  options: OAuthClient & {
    authorizeUrl: string;
    scopes: string[];
    openExternal: (url: string) => Promise<unknown>;
    signal: AbortSignal;
    timeoutMs?: number;
    /** A token the provider issued, also when signIn then fails: revoke it if it is not kept. */
    onGrant?: (token: string) => void;
  },
): Promise<AccessGrant> {
  const { signal } = options;
  if (signal.aborted) throw new OAuthError("cancelled");
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const loopback = await listen(state, signal, options.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
  try {
    const url = new URL(options.authorizeUrl);
    url.search = new URLSearchParams({
      client_id: options.clientId,
      redirect_uri: loopback.redirectUri,
      response_type: "code",
      scope: options.scopes.join(" "),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
    }).toString();
    if (signal.aborted) throw new OAuthError("cancelled");
    try {
      await options.openExternal(url.href);
    } catch {
      throw new OAuthError("browser_unavailable");
    }
    const code = await loopback.code;
    return await tokenRequest(
      options,
      {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: loopback.redirectUri,
      },
      signal,
      options.onGrant ?? (() => {}),
    );
  } finally {
    loopback.close();
  }
}

/** `invalid_grant` means the user has to sign in again; anything else may pass. */
export function refreshAccess(
  options: OAuthClient & { refreshToken: string; signal: AbortSignal },
): Promise<AccessGrant> {
  return tokenRequest(
    options,
    { grant_type: "refresh_token", refresh_token: options.refreshToken },
    options.signal,
  );
}
