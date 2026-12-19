import { HostError } from "../errors.mjs";

/** MCP over Streamable HTTP. The credential is read from the store on every request. */
export class HttpTransport {
  constructor(manifest, { getSecret }) {
    this.url = manifest.endpoint;
    this.getSecret = getSecret;
    this.session = undefined;
    this.nextId = 1;
    this.closed = false;
    this.inflight = new Set();
  }

  #headers() {
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const secret = this.getSecret();
    if (secret) h.authorization = `Bearer ${secret}`;
    if (this.session) h["mcp-session-id"] = this.session;
    return h;
  }

  async #post(body, { signal, timeoutMs }) {
    if (this.closed) throw new HostError("cancelled", "connector shut down");
    const ac = new AbortController();
    this.inflight.add(ac);
    let reason;
    const stop = (r) => {
      reason = r;
      ac.abort();
    };
    const onAbort = () => stop("cancelled");
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = timeoutMs ? setTimeout(() => stop("timeout"), timeoutMs) : undefined;
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: this.#headers(),
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.session = sid;
      if (res.status === 401 || res.status === 403)
        throw new HostError("auth_revoked", `provider refused the credential (${res.status})`);
      if (res.status === 429) {
        const secs = Number(res.headers.get("retry-after"));
        throw new HostError("rate_limited", "provider rate limit", {
          retryAfterMs: Number.isFinite(secs) ? secs * 1000 : undefined,
        });
      }
      if (!res.ok)
        throw new HostError("transport_error", `provider answered ${res.status}`, {
          status: res.status,
        });
      return res;
    } catch (e) {
      if (e instanceof HostError) throw e;
      if (reason === "timeout") throw new HostError("timeout", `no answer within ${timeoutMs} ms`);
      if (reason === "cancelled" || this.closed)
        throw new HostError("cancelled", "call was cancelled");
      throw new HostError("transport_error", `request failed: ${e.message}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.inflight.delete(ac);
    }
  }

  async request(method, params, opts = {}) {
    const id = this.nextId++;
    const res = await this.#post({ jsonrpc: "2.0", id, method, params }, opts);
    let msg;
    try {
      const text = await res.text();
      if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        for (const block of text.split(/\n\n/)) {
          const data = block
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("\n");
          if (!data) continue;
          const m = JSON.parse(data);
          if (m.id === id) msg = m;
        }
      } else msg = JSON.parse(text);
    } catch (e) {
      if (this.closed) throw new HostError("cancelled", "connector shut down");
      if (e instanceof HostError) throw e;
      throw new HostError("transport_error", `unreadable reply: ${e.message}`);
    }
    if (!msg) throw new HostError("transport_error", "no reply for the request");
    if (msg.error)
      throw new HostError("transport_error", msg.error.message ?? "server error", {
        rpcCode: msg.error.code,
      });
    return msg.result;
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
      const headers = { "mcp-session-id": this.session };
      const secret = this.getSecret();
      if (secret) headers.authorization = `Bearer ${secret}`;
      await fetch(this.url, { method: "DELETE", headers, signal: AbortSignal.timeout(2000) }).catch(
        () => {},
      );
    }
  }
}
