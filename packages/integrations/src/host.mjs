import { setTimeout as delay } from "node:timers/promises";
import { validateManifest } from "@bitbot/contracts";
import { HostError } from "./errors.mjs";
import { StdioTransport } from "./transports/stdio.mjs";
import { HttpTransport } from "./transports/http.mjs";

const SEP = "__";
const PERMISSIONS = new Set(["read", "draft", "write", "publish"]);

function unknownOutcome(tool, cause) {
  return new HostError("outcome_unknown", `could not confirm whether ${tool.name} was applied`, {
    cause,
  });
}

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
  #shutdownSignal = new AbortController();

  constructor({ credentials, authorize, timeoutMs = 30000, createTransport, sleep } = {}) {
    this.sleep = sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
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

  /**
   * Adds a connector from a user-approved manifest and main's separately reviewed
   * tool-name -> permission mapping. Server annotations are not authority.
   * Unclassified tools remain disabled. Does not start the connector.
   */
  register(manifest, toolPermissions) {
    const problems = validateManifest(manifest);
    if (problems.length) throw new HostError("manifest_invalid", problems.join("; "), { problems });
    if (manifest.transport === "rest_adapter")
      throw new HostError("manifest_invalid", "rest_adapter is not supported by the host yet");
    if (this.#connectors.has(manifest.name))
      throw new HostError("manifest_invalid", `connector ${manifest.name} is already registered`);
    if (!toolPermissions || typeof toolPermissions !== "object" || Array.isArray(toolPermissions))
      throw new HostError("manifest_invalid", "a locally reviewed tool permission map is required");
    const policy = new Map(Object.entries(toolPermissions));
    for (const [tool, permission] of policy) {
      if (!manifest.tools.includes(tool) || !PERMISSIONS.has(permission))
        throw new HostError("manifest_invalid", `invalid local permission for tool ${tool}`);
    }
    this.#connectors.set(manifest.name, {
      manifest: structuredClone(manifest),
      policy,
      transport: undefined,
      tools: new Map(),
    });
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
      for (const t of tools) if (c.policy.has(t.name)) c.tools.set(t.name, t);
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
          permission: c.policy.get(t.name),
        });
    return out;
  }

  /** Checks enabled tool, permission, credential and approval. Returns what the send step needs. */
  async #prepare(qualified, args, signal) {
    if (this.#down) throw new HostError("tool_disabled", "host is shut down");
    if (signal?.aborted) throw new HostError("cancelled", "call was cancelled");
    const i = qualified.indexOf(SEP);
    const c = i > 0 ? this.#connectors.get(qualified.slice(0, i)) : undefined;
    const tool = c?.tools.get(qualified.slice(i + SEP.length));
    if (!c || !tool || !c.transport)
      throw new HostError("tool_disabled", `tool ${qualified} is not enabled`);
    const transport = c.transport;
    const permission = c.policy.get(tool.name);
    if (!permission || !c.manifest.permissions.includes(permission))
      throw new HostError(
        "permission_denied",
        `connector ${c.manifest.name} has no ${permission} permission`,
      );
    this.#requireAuth(c.manifest);
    const approvedArgs = structuredClone(args);
    if (permission !== "read") {
      const allowed = await this.authorize({
        connector: c.manifest.name,
        tool: tool.name,
        permission,
        args: structuredClone(approvedArgs),
      });
      if (!allowed) throw new HostError("permission_denied", "the action was not approved");
    }
    return { c, tool, permission, transport, args: approvedArgs };
  }

  async #send({ c, tool, permission, transport, args }, signal) {
    if (this.#down || signal?.aborted) throw new HostError("cancelled", "call was cancelled");
    if (c.transport !== transport || c.tools.get(tool.name) !== tool)
      throw new HostError("tool_disabled", "connector changed after the call was prepared");
    // Approval and retry backoff can yield to credential removal or shutdown.
    this.#requireAuth(c.manifest);
    try {
      return await transport.request(
        "tools/call",
        { name: tool.name, arguments: args },
        { signal, timeoutMs: this.timeoutMs },
      );
    } catch (e) {
      // Cancellation before this dispatch gate is known not to have sent an
      // action. After handing a write to the transport we cannot know whether
      // the provider applied it. Never retry an aborted write.
      if (permission !== "read" && e instanceof HostError && e.code === "cancelled")
        throw unknownOutcome(tool, e);
      throw e;
    }
  }

  async #waitBeforeRetry(ms, signal) {
    const stop = signal
      ? AbortSignal.any([signal, this.#shutdownSignal.signal])
      : this.#shutdownSignal.signal;
    const cancelled = () => new HostError("cancelled", "call was cancelled");
    if (stop.aborted) throw cancelled();
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(cancelled());
      stop.addEventListener("abort", onAbort, { once: true });
    });
    try {
      // The built-in delay clears its timer on abort; the race also protects
      // callers that inject a sleep implementation that ignores the signal.
      await Promise.race([aborted, Promise.resolve().then(() => this.sleep(ms, stop))]);
    } catch (e) {
      if (stop.aborted) throw cancelled();
      throw e;
    } finally {
      stop.removeEventListener("abort", onAbort);
    }
  }

  /** One attempt, no retry. */
  async callTool(qualified, args = {}, { signal } = {}) {
    return this.#send(await this.#prepare(qualified, args, signal), signal);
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
    const ctx = await this.#prepare(qualified, args, signal);
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#send(ctx, signal);
      } catch (e) {
        if (!(e instanceof HostError)) throw e;
        if (e.code === "rate_limited") {
          if (attempt >= maxAttempts) throw e;
          await this.#waitBeforeRetry(e.retryAfterMs ?? 1000 * 2 ** (attempt - 1), signal);
        } else if (e.code === "timeout" || e.code === "transport_error") {
          if (ctx.permission !== "read") {
            const unknown = unknownOutcome(ctx.tool, e);
            if (!reconcile || signal?.aborted || this.#down) throw unknown;
            let r;
            try {
              r = await reconcile({
                connector: ctx.c.manifest.name,
                tool: ctx.tool.name,
                args: structuredClone(ctx.args),
              });
            } catch (reconcileError) {
              unknown.reconcileError = reconcileError;
              throw unknown;
            }
            if (r?.status === "done") return { reconciled: true, content: [] };
            if (r?.status !== "not_done") throw unknown;
          }
          // Classify uncertain writes before checking the attempt budget, even
          // when a resend is impossible. A confirmed "not_done" may stop here.
          if (attempt >= maxAttempts) throw e;
        } else throw e;
        if (signal?.aborted) throw new HostError("cancelled", "call was cancelled");
      }
    }
  }

  /** Rejects pending calls, stops local servers, closes remote sessions. Safe to call twice. */
  async shutdown() {
    this.#down = true;
    this.#shutdownSignal.abort();
    const closing = [];
    for (const c of this.#connectors.values()) {
      if (c.transport) closing.push(c.transport.close());
      c.tools.clear();
    }
    await Promise.all(closing);
  }
}
