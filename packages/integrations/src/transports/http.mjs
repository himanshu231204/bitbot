import { HostError } from "../errors.mjs";
import { headerValue } from "../header-params.mjs";

function sseMessage(block, id) {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (!data) return;
  const msg = JSON.parse(data);
  if (msg?.id === id) return msg;
}

/** The body as text chunks, refused once it passes the limit. */
async function* chunks(res, maxBytes) {
  const decoder = new TextDecoder();
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new HostError("transport_error", "the reply was too large");
    yield decoder.decode(chunk, { stream: true });
  }
}

async function readText(res, maxBytes) {
  let text = "";
  for await (const chunk of chunks(res, maxBytes)) text += chunk;
  return text;
}

/** Read only until the matching event arrives; an SSE connection may stay open. */
async function readSse(res, id, maxBytes) {
  let buffer = "";
  for await (const chunk of chunks(res, maxBytes)) {
    buffer += chunk;
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const msg = sseMessage(buffer.slice(0, boundary.index), id);
      if (msg) return msg;
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  }
  return sseMessage(buffer, id);
}

/** MCP over Streamable HTTP. The credential is read from the store on every request. */
export class HttpTransport {
  constructor(manifest, { getSecret, protocol, maxResponseBytes = 8 * 1024 * 1024 }) {
    this.protocol = protocol;
    this.maxResponseBytes = maxResponseBytes;
    this.url = manifest.endpoint;
    this.getSecret = getSecret;
    this.session = undefined;
    this.nextId = 1;
    this.closed = false;
    this.inflight = new Set();
  }

  #headers({ method, params } = {}) {
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const secret = this.getSecret();
    if (secret) h.authorization = `Bearer ${secret}`;
    if (this.session) h["mcp-session-id"] = this.session;
    if (this.protocol) h["mcp-protocol-version"] = this.protocol;
    // Required from this revision on, and checked against the body by servers.
    if (method && this.protocol >= "2026-07-28") {
      h["mcp-method"] = method;
      if (method === "tools/call") h["mcp-name"] = headerValue(params.name);
    }
    return h;
  }

  async #post(body, { signal, timeoutMs, headers }, consume) {
    if (this.closed) throw new HostError("cancelled", "connector shut down");
    const ac = new AbortController();
    this.inflight.add(ac);
    let reason;
    const stop = (r) => {
      reason ??= r;
      ac.abort();
    };
    const onAbort = () => stop("cancelled");
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = timeoutMs ? setTimeout(() => stop("timeout"), timeoutMs) : undefined;
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: { ...headers, ...this.#headers(body) },
        body: JSON.stringify(body),
        signal: ac.signal,
        // The approved endpoint is the only one that may see the credential.
        redirect: "error",
      });
      if (res.status === 404 && this.session) {
        // The server ended the session, so it did not take this request.
        this.session = undefined;
        throw new HostError("session_expired", "the provider ended the session");
      }
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.session = sid;
      if (res.status === 401 || res.status === 403)
        throw new HostError("auth_revoked", `provider refused the credential (${res.status})`);
      if (res.status === 429) {
        const header = res.headers.get("retry-after");
        const secs = header?.trim() ? Number(header) : NaN;
        throw new HostError("rate_limited", "provider rate limit", {
          retryAfterMs: Number.isFinite(secs) && secs >= 0 ? secs * 1000 : undefined,
        });
      }
      if (!res.ok)
        throw new HostError("transport_error", `provider answered ${res.status}`, {
          status: res.status,
        });
      return await consume?.(res);
    } catch (e) {
      if (e instanceof HostError) throw e;
      if (reason === "timeout") throw new HostError("timeout", `no answer within ${timeoutMs} ms`);
      if (reason === "cancelled" || this.closed)
        throw new HostError("cancelled", "call was cancelled");
      throw new HostError("transport_error", `request failed: ${e.message}`);
    } finally {
      // Keep the controller live through the response body, and close any unread
      // body (including an open SSE stream, error reply or notification).
      ac.abort();
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.inflight.delete(ac);
    }
  }

  async request(method, params, opts = {}) {
    const id = this.nextId++;
    return this.#post({ jsonrpc: "2.0", id, method, params }, opts, async (res) => {
      const msg = (res.headers.get("content-type") ?? "").includes("text/event-stream")
        ? await readSse(res, id, this.maxResponseBytes)
        : JSON.parse(await readText(res, this.maxResponseBytes));
      if (!msg || msg.id !== id) throw new HostError("transport_error", "no reply for the request");
      if (msg.error)
        throw new HostError("transport_error", msg.error.message ?? "server error", {
          rpcCode: msg.error.code,
        });
      return msg.result;
    });
  }

  notify(method, params) {
    this.#post({ jsonrpc: "2.0", method, params }, { timeoutMs: 5000 }).catch(() => {});
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const ac of this.inflight) ac.abort();
    if (this.session) {
      // Best effort: end the server-side session (Streamable HTTP spec).
      await fetch(this.url, {
        method: "DELETE",
        headers: this.#headers(),
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      })
        .then((res) => res.body?.cancel())
        .catch(() => {});
    }
  }
}
