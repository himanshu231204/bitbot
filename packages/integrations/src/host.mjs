import { setTimeout as delay } from "node:timers/promises";
import Ajv2020 from "ajv/dist/2020.js";
import { validateManifest } from "@bitbot/contracts";
import { FORMATS } from "./connectors/text.mjs";
import { HostError } from "./errors.mjs";
import { headerParams, paramHeaders } from "./header-params.mjs";
import { StdioTransport } from "./transports/stdio.mjs";
import { HttpTransport } from "./transports/http.mjs";

const SEP = "__";
const PERMISSIONS = new Set(["read", "draft", "write", "publish"]);
// The stateless revision, in which a server may ask for a confirmation mid-call.
const STATELESS = "2026-07-28";
const PROTOCOLS = new Set(["2025-06-18", STATELESS]);
const CLIENT = { name: "BitBot", version: "0" };
const MAX_CONFIRMATIONS = 2;
const MAX_TOOL_PAGES = 10;

/** The one question this host can put to the user, or undefined for anything else. */
function confirmation(result) {
  const asks = result.inputRequests;
  const ask = asks?.approval_choice;
  const choice = ask?.params?.requestedSchema?.properties?.approval_choice;
  if (
    !ask ||
    Object.keys(asks).length !== 1 ||
    ask.method !== "elicitation/create" ||
    ask.params.mode !== "form" ||
    typeof ask.params.message !== "string" ||
    typeof result.requestState !== "string" ||
    !Array.isArray(choice?.enum) ||
    !choice.enum.includes("ALLOW_ONCE")
  )
    return undefined;
  return {
    message: ask.params.message,
    title: typeof choice.title === "string" ? choice.title : "",
  };
}

/** Settles with the promise, or rejects as cancelled as soon as the signal aborts. */
async function untilAborted(work, signal) {
  const cancelled = () => new HostError("cancelled", "call was cancelled");
  if (signal.aborted) throw cancelled();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(cancelled());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, work()]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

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
 * deps.authorize({connector, tool, permission, args}, signal) -> Promise<boolean>   (main's gate and review)
 * deps.elicit({connector, tool, permission, args, message, title}, signal) -> Promise<boolean>
 *   a confirmation the provider itself asks the user for; refused when absent
 * deps.timeoutMs: default per-call timeout
 * deps.maxRetryWaitMs: a longer rate-limit wait is reported instead of waited for
 */
export class ConnectorHost {
  #connectors = new Map();
  #down = false;
  #shutdownSignal = new AbortController();

  constructor({
    credentials,
    authorize = async () => false,
    elicit = async () => false,
    timeoutMs = 30000,
    maxRetryWaitMs = Infinity,
    maxResponseBytes,
    createTransport,
    sleep,
  } = {}) {
    this.sleep = sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
    this.credentials = credentials;
    this.authorize = authorize;
    this.elicit = elicit;
    this.maxRetryWaitMs = maxRetryWaitMs;
    this.maxResponseBytes = maxResponseBytes;
    this.timeoutMs = timeoutMs;
    this.createTransport = createTransport ?? this.#defaultTransport.bind(this);
  }

  #defaultTransport(manifest) {
    const getSecret = () => this.credentials.get(manifest.name);
    if (manifest.transport === "stdio")
      return new StdioTransport(manifest, { secret: getSecret() });
    if (manifest.transport === "streamable_http")
      return new HttpTransport(manifest, {
        getSecret,
        protocol: this.#connectors.get(manifest.name).protocol,
        maxResponseBytes: this.maxResponseBytes,
      });
    throw new HostError(
      "manifest_invalid",
      `transport ${manifest.transport} is not supported by the host`,
    );
  }

  /**
   * Adds a connector from a user-approved manifest and main's separately reviewed
   * tool-name -> permission mapping. Server annotations are not authority.
   * Unclassified tools remain disabled. Does not start the connector.
   *
   * options.tools: {[tool]: {description, inputSchema}} reviewed with the
   * permissions. When given, the agent sees these instead of the server's text
   * and arguments that do not match the schema are refused.
   * options.protocol: the MCP revision to speak.
   */
  register(manifest, toolPermissions, { tools, protocol = "2025-06-18" } = {}) {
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
    if (!PROTOCOLS.has(protocol))
      throw new HostError("manifest_invalid", `unsupported protocol ${protocol}`);
    let reviewed;
    if (tools) {
      const ajv = new Ajv2020({ strict: true, formats: FORMATS });
      reviewed = new Map();
      for (const tool of policy.keys()) {
        const local = tools[tool];
        if (!local?.inputSchema)
          throw new HostError("manifest_invalid", `tool ${tool} has no reviewed schema`);
        reviewed.set(tool, { ...structuredClone(local), check: ajv.compile(local.inputSchema) });
      }
    }
    this.#connectors.set(manifest.name, {
      manifest: structuredClone(manifest),
      policy,
      protocol,
      reviewed,
      transport: undefined,
      tools: new Map(),
    });
  }

  #requireAuth(manifest) {
    if (manifest.auth !== "none" && !this.credentials.get(manifest.name))
      throw new HostError("auth_missing", `no credential stored for ${manifest.name}`);
  }

  /** Request parameters with the per-request metadata the stateless revision needs. */
  #params(c, params) {
    if (c.protocol !== STATELESS) return params;
    return {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": STATELESS,
        "io.modelcontextprotocol/clientInfo": CLIENT,
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
      },
    };
  }

  /** Starts the transport, initializes, and discovers tools. Only manifest-enabled tools are kept. */
  async connect(name, { signal } = {}) {
    if (this.#down) throw new HostError("cancelled", "host is shut down");
    const c = this.#connectors.get(name);
    if (!c) throw new HostError("tool_disabled", `unknown connector ${name}`);
    this.#requireAuth(c.manifest);
    await this.disconnect(name);
    const transport = (c.transport = this.createTransport(c.manifest));
    const opts = { timeoutMs: this.timeoutMs, signal };
    try {
      if (c.protocol !== STATELESS) {
        await transport.request(
          "initialize",
          { protocolVersion: c.protocol, capabilities: {}, clientInfo: CLIENT },
          opts,
        );
        transport.notify("notifications/initialized");
      }
      const found = new Map();
      let cursor;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const list = await transport.request(
          "tools/list",
          this.#params(c, cursor ? { cursor } : {}),
          opts,
        );
        for (const t of list?.tools ?? []) {
          if (!c.policy.has(t.name)) continue;
          const mirrored = c.protocol === STATELESS ? headerParams(t.inputSchema) : [];
          if (mirrored) found.set(t.name, { ...t, mirrored });
        }
        cursor = list?.nextCursor;
        if (!cursor) break;
      }
      if (c.transport !== transport) throw new HostError("cancelled", "connector was disconnected");
      c.tools = found;
    } catch (e) {
      await transport.close();
      if (c.transport === transport) c.transport = undefined;
      throw e;
    }
  }

  /** Drops the connection and its tools. A call still waiting for approval cannot be sent. */
  async disconnect(name) {
    const c = this.#connectors.get(name);
    const transport = c?.transport;
    if (!transport) return;
    c.transport = undefined;
    c.tools = new Map();
    await transport.close();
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
          description: c.reviewed ? c.reviewed.get(t.name).description : (t.description ?? ""),
          inputSchema: c.reviewed ? c.reviewed.get(t.name).inputSchema : t.inputSchema,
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
    const check = c.reviewed?.get(tool.name).check;
    if (check && !check(approvedArgs)) {
      const [{ instancePath, message }] = check.errors;
      throw new HostError("invalid_arguments", `${instancePath || "arguments"} ${message}`);
    }
    if (permission !== "read") {
      const stop = this.#stop(signal);
      const request = {
        connector: c.manifest.name,
        tool: tool.name,
        permission,
        args: structuredClone(approvedArgs),
      };
      const allowed = await untilAborted(async () => this.authorize(request, stop), stop);
      if (allowed !== true) throw new HostError("permission_denied", "the action was not approved");
    }
    return { c, tool, permission, transport, args: approvedArgs };
  }

  #stop(signal) {
    return signal
      ? AbortSignal.any([signal, this.#shutdownSignal.signal])
      : this.#shutdownSignal.signal;
  }

  /** Sends the call and answers the provider's own confirmation with the user's choice. */
  async #send(ctx, signal) {
    let answer = {};
    for (let asked = 0; ; asked++) {
      const result = await this.#dispatch(ctx, answer, signal);
      if (result?.resultType !== "input_required") return result;
      // Nothing has been applied yet: the provider waits for this answer.
      const ask = confirmation(result);
      if (!ask || asked >= MAX_CONFIRMATIONS)
        throw new HostError(
          "permission_denied",
          "the provider asked for something BitBot cannot answer",
        );
      const stop = this.#stop(signal);
      const request = {
        connector: ctx.c.manifest.name,
        tool: ctx.tool.name,
        permission: ctx.permission,
        args: structuredClone(ctx.args),
        ...ask,
      };
      const allowed = await untilAborted(async () => this.elicit(request, stop), stop);
      if (allowed !== true)
        throw new HostError("permission_denied", "the provider's confirmation was not approved");
      // Never a standing permission: only this call.
      answer = {
        requestState: result.requestState,
        inputResponses: {
          approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } },
        },
      };
    }
  }

  async #dispatch({ c, tool, permission, transport, args }, answer, signal) {
    if (this.#down || signal?.aborted) throw new HostError("cancelled", "call was cancelled");
    if (c.transport !== transport || c.tools.get(tool.name) !== tool)
      throw new HostError("tool_disabled", "connector changed after the call was prepared");
    // Approval and retry backoff can yield to credential removal or shutdown.
    this.#requireAuth(c.manifest);
    try {
      const result = await transport.request(
        "tools/call",
        this.#params(c, { name: tool.name, arguments: args, ...answer }),
        { signal, timeoutMs: this.timeoutMs, headers: paramHeaders(tool.mirrored, args) },
      );
      const type = result?.resultType ?? "complete";
      if (type !== "complete" && type !== "input_required")
        throw new HostError("transport_error", "the provider sent an unknown kind of result");
      return result;
    } catch (e) {
      // The session is gone, so this connection is of no use to anyone. The
      // caller connects again; a write then needs a new approval.
      if (e.code === "session_expired" && c.transport === transport)
        await this.disconnect(c.manifest.name);
      // Cancellation before this dispatch gate is known not to have sent an
      // action. After handing a write to the transport we cannot know whether
      // the provider applied it. Never retry an aborted write.
      if (permission !== "read" && e instanceof HostError && e.code === "cancelled")
        throw unknownOutcome(tool, e);
      throw e;
    }
  }

  async #waitBeforeRetry(ms, signal) {
    const stop = this.#stop(signal);
    try {
      // The built-in delay clears its timer on abort; the race also protects
      // callers that inject a sleep implementation that ignores the signal.
      await untilAborted(async () => this.sleep(ms, stop), stop);
    } catch (e) {
      if (stop.aborted) throw new HostError("cancelled", "call was cancelled");
      throw e;
    }
  }

  /** One attempt, no retry. */
  async callTool(qualified, args = {}, { signal } = {}) {
    return this.#send(await this.#prepare(qualified, args, signal), signal);
  }

  /**
   * Calls with the retry rules for connectors. Approval is asked once.
   * - auth_revoked is never retried.
   * - session_expired is never retried: connect again. The provider did not take the call.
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
          const wait = e.retryAfterMs ?? 1000 * 2 ** (attempt - 1);
          if (attempt >= maxAttempts || wait > this.maxRetryWaitMs) throw e;
          await this.#waitBeforeRetry(wait, signal);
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
      c.tools = new Map();
    }
    await Promise.all(closing);
  }
}
