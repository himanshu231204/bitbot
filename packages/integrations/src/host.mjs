import { validateManifest } from "@bitbot/contracts";
import { HostError } from "./errors.mjs";
import { StdioTransport } from "./transports/stdio.mjs";
import { HttpTransport } from "./transports/http.mjs";

const SEP = "__";

/**
 * Connector plugin host. Electron main constructs and drives it; nothing the
 * model says can register a connector or enable a tool.
 *
 * deps.credentials.get(connectorName) -> secret | undefined   (OS store lookup)
 * deps.authorize({connector, tool, permission, args}) -> Promise<boolean>   (main's gate and review)
 * deps.timeoutMs: default per-call timeout
 */
export class ConnectorHost {
  #connectors = new Map();
  #down = false;

  constructor({ credentials, authorize, timeoutMs = 30000, createTransport, sleep } = {}) {
    this.sleep = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.credentials = credentials;
    this.authorize = authorize;
    this.timeoutMs = timeoutMs;
    this.createTransport = createTransport ?? this.#defaultTransport.bind(this);
  }

  #defaultTransport(manifest) {
    const getSecret = () => this.credentials.get(manifest.name);
    if (manifest.transport === "stdio")
      return new StdioTransport(manifest, { secret: getSecret() });
    if (manifest.transport === "streamable_http") return new HttpTransport(manifest, { getSecret });
    throw new HostError(
      "manifest_invalid",
      `transport ${manifest.transport} is not supported by the host`,
    );
  }

  /** Adds a connector from a user-approved manifest. Does not start it. */
  register(manifest) {
    const problems = validateManifest(manifest);
    if (problems.length) throw new HostError("manifest_invalid", problems.join("; "), { problems });
    if (manifest.transport === "rest_adapter")
      throw new HostError("manifest_invalid", "rest_adapter is not supported by the host yet");
    if (this.#connectors.has(manifest.name))
      throw new HostError("manifest_invalid", `connector ${manifest.name} is already registered`);
    this.#connectors.set(manifest.name, { manifest, transport: undefined, tools: new Map() });
  }

  #requireAuth(manifest) {
    if (manifest.auth !== "none" && !this.credentials.get(manifest.name))
      throw new HostError("auth_missing", `no credential stored for ${manifest.name}`);
  }

  /** Starts the transport, initializes, and discovers tools. Only manifest-enabled tools are kept. */
  async connect(name) {
    if (this.#down) throw new HostError("cancelled", "host is shut down");
    const c = this.#connectors.get(name);
    if (!c) throw new HostError("tool_disabled", `unknown connector ${name}`);
    this.#requireAuth(c.manifest);
    c.transport = this.createTransport(c.manifest);
    const opts = { timeoutMs: this.timeoutMs };
    try {
      await c.transport.request(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "bitbot", version: "0" },
        },
        opts,
      );
      c.transport.notify("notifications/initialized");
      const { tools = [] } = await c.transport.request("tools/list", {}, opts);
      c.tools.clear();
      const enabled = new Set(c.manifest.tools);
      for (const t of tools) if (enabled.has(t.name)) c.tools.set(t.name, t);
    } catch (e) {
      await c.transport.close();
      c.transport = undefined;
      throw e;
    }
  }

  /** Tools the agent may see: enabled, discovered, namespaced. */
  listTools() {
    const out = [];
    for (const [name, c] of this.#connectors)
      for (const t of c.tools.values())
        out.push({
          name: `${name}${SEP}${t.name}`,
          connector: name,
          tool: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema,
          permission: this.#permissionOf(t),
        });
    return out;
  }

  #permissionOf(tool) {
    return tool.annotations?.readOnlyHint === true ? "read" : "write";
  }

  /** Checks enabled tool, permission, credential and approval. Returns what the send step needs. */
  async #prepare(qualified, args) {
    if (this.#down) throw new HostError("tool_disabled", "host is shut down");
    const i = qualified.indexOf(SEP);
    const c = i > 0 ? this.#connectors.get(qualified.slice(0, i)) : undefined;
    const tool = c?.tools.get(qualified.slice(i + SEP.length));
    if (!c || !tool || !c.transport)
      throw new HostError("tool_disabled", `tool ${qualified} is not enabled`);
    const permission = this.#permissionOf(tool);
    if (!c.manifest.permissions.includes(permission))
      throw new HostError(
        "permission_denied",
        `connector ${c.manifest.name} has no ${permission} permission`,
      );
    this.#requireAuth(c.manifest);
    if (permission !== "read") {
      const allowed = await this.authorize({
        connector: c.manifest.name,
        tool: tool.name,
        permission,
        args,
      });
      if (!allowed) throw new HostError("permission_denied", "the action was not approved");
    }
    return { c, tool, permission };
  }

  #send({ c, tool }, args, signal) {
    if (this.#down) return Promise.reject(new HostError("cancelled", "host is shut down"));
    return c.transport.request(
      "tools/call",
      { name: tool.name, arguments: args },
      { signal, timeoutMs: this.timeoutMs },
    );
  }

  /** One attempt, no retry. */
  async callTool(qualified, args = {}, { signal } = {}) {
    return this.#send(await this.#prepare(qualified, args), args, signal);
  }

  /**
   * Calls with the retry rules for connectors. Approval is asked once.
   * - auth_revoked is never retried.
   * - rate_limited is retried after the provider's retry-after (the request was refused).
   * - A read that times out or loses its connection is retried.
   * - A write that times out or loses its connection is uncertain: with no
   *   `reconcile` hook it fails as outcome_unknown and is not resent. With one,
   *   reconcile({connector, tool, args}) -> {status: "done" | "not_done" | "unknown"}
   *   runs first; only "not_done" allows a resend.
   */
  async callToolSafely(qualified, args = {}, { signal, maxAttempts = 3, reconcile } = {}) {
    const ctx = await this.#prepare(qualified, args);
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#send(ctx, args, signal);
      } catch (e) {
        if (!(e instanceof HostError) || attempt >= maxAttempts) throw e;
        if (e.code === "rate_limited") {
          await this.sleep(e.retryAfterMs ?? 1000 * 2 ** (attempt - 1));
        } else if (e.code === "timeout" || e.code === "transport_error") {
          if (ctx.permission !== "read") {
            const unknown = new HostError(
              "outcome_unknown",
              `could not confirm whether ${ctx.tool.name} was applied`,
              { cause: e },
            );
            if (!reconcile) throw unknown;
            const r = await reconcile({
              connector: ctx.c.manifest.name,
              tool: ctx.tool.name,
              args,
            });
            if (r.status === "done") return { reconciled: true, content: [] };
            if (r.status !== "not_done") throw unknown;
          }
        } else throw e;
        if (signal?.aborted) throw new HostError("cancelled", "call was cancelled");
      }
    }
  }

  /** Rejects pending calls, stops local servers, closes remote sessions. Safe to call twice. */
  async shutdown() {
    this.#down = true;
    const closing = [];
    for (const c of this.#connectors.values()) {
      if (c.transport) closing.push(c.transport.close());
      c.tools.clear();
    }
    await Promise.all(closing);
  }
}
