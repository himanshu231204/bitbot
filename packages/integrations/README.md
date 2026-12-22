# packages/integrations

Connector plugin host (#47). Electron main creates a `ConnectorHost`, registers manifests the user approved, and calls tools on the agent's behalf. It also holds the reviewed Gmail and Buffer connectors and the read-only Git status tool ([docs/connectors.md](../../docs/connectors.md)).

```js
import { ConnectorHost } from "@bitbot/integrations";

const host = new ConnectorHost({
  credentials: { get: (connector) => osStore.read(connector) }, // read at call time
  authorize: async ({ connector, tool, permission, args }, signal) => askGateAndReview(...), // main decides
  elicit: async ({ connector, tool, args, message, title }, signal) => askTheUser(...), // the provider asks
});
// A local review, independent of the MCP server's own annotations:
host.register(manifest, { search: "read", create_draft: "draft", send: "write" });
await host.connect("gmail");      // starts the server, keeps only manifest-enabled tools
host.listTools();                 // what the agent may see: "gmail__search"
await host.callToolSafely("gmail__send", args, { signal, reconcile });
await host.shutdown();
```

## Rules

- Main owns authority. Nothing the model says registers a connector or enables a tool. A tool must be in both the approved manifest `tools` list and the local permission map supplied at registration, and discovered by the server, to be listed or callable.
- Main must supply a separately reviewed mapping from tool name to `read`, `draft`, `write`, or `publish`. Server annotations (including `readOnlyHint`) cannot grant permissions or change the retry class. Missing entries leave tools disabled; missing or invalid policy is refused at registration. The manifest `permissions` must include the reviewed class, and every non-read call goes through `authorize` once, including its retries. The payload is captured before approval; credentials, cancellation and the connector identity are checked again at each dispatch.
- `authorize` and `elicit` refuse when they are missing, throw, or return anything but `true`. Pass `{ tools }` to `register` to check arguments against reviewed schemas before `authorize` runs (`invalid_arguments`), and to list the reviewed descriptions in place of the server's.
- `connect(name)` again replaces the connection; `disconnect(name)` closes one connector and cancels its calls.
- Credentials stay out of manifests (the validator rejects credential-looking endpoints). stdio gets `BITBOT_CONNECTOR_TOKEN` at spawn; HTTP gets `Authorization: Bearer` read from the store on every request. A missing credential fails with `auth_missing` before any request or process start.
- Transports: `stdio` (newline-delimited JSON-RPC child process) and `streamable_http` (POST, JSON or SSE reply). `rest_adapter` is not implemented.

## Cancellation and cleanup

| Case                         | Behavior                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AbortSignal` aborted        | Before dispatch or on a read, the call rejects with `cancelled`. If an already-dispatched non-read is aborted, the outcome is uncertain (`outcome_unknown`); it is never automatically resent.                     |
| No answer within `timeoutMs` | A transport attempt rejects with `timeout`, including HTTP response-body reads.                                                                                                                                    |
| `shutdown()`                 | Pending reads and retry backoffs reject with `cancelled`; writes already in flight reject with `outcome_unknown`. stdio children get SIGTERM, then SIGKILL after 1 s. HTTP requests are aborted. Later calls fail. |

## Errors and retries

`HostError.code` is one of `manifest_invalid`, `tool_disabled`, `permission_denied`, `auth_missing`, `auth_revoked` (401/403), `rate_limited` (429, with `retryAfterMs`), `timeout`, `cancelled`, `transport_error`, `outcome_unknown`, `invalid_arguments`.

`callToolSafely` never retries `auth_revoked`. It retries `rate_limited` after the provider's numeric retry-after (or exponential backoff starting at 1 s when missing or invalid), and retries reads after a timeout or lost connection. A wait longer than `maxRetryWaitMs` is reported instead. Abort and shutdown interrupt retry backoff. A write whose outcome is uncertain fails with `outcome_unknown` (including on the final attempt or if reconciliation itself fails) and is not resent, unless a `reconcile` hook reports `not_done` and attempts remain; `done` returns without resending.

## Tests

`npm test` runs `tests/integrations`, which uses a stdio mock (`tests/fixtures/mock-mcp-server.mjs`) and a scripted HTTP mock (`tests/fixtures/mock-mcp-http.mjs`). They are offline, use test credentials and inject the sleep function. Live Gmail and Buffer checks are #49 and #50.
