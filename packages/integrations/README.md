# packages/integrations

Connector plugin host (#47). Electron main creates a `ConnectorHost`, registers manifests the user approved, and calls tools on the agent's behalf. Windows actions and Brave automation adapters will live here as milestones reach them.

```js
import { ConnectorHost } from "@bitbot/integrations";

const host = new ConnectorHost({
  credentials: { get: (connector) => osStore.read(connector) }, // read at call time
  authorize: async ({ connector, tool, permission, args }) => askGateAndReview(...), // main decides
});
host.register(manifest);          // throws manifest_invalid
await host.connect("gmail");      // starts the server, keeps only manifest-enabled tools
host.listTools();                 // what the agent may see: "gmail__search"
await host.callToolSafely("gmail__send", args, { signal, reconcile });
await host.shutdown();
```

## Rules

- Main owns authority. Nothing the model says registers a connector or enables a tool. Only tools in the manifest `tools` list are listed or callable.
- A tool is `read` when the server marks it `readOnlyHint`, otherwise `write`. The manifest `permissions` must include that class, and every non-read call goes through `authorize` once, including its retries.
- Credentials stay out of manifests (the validator rejects credential-looking endpoints). stdio gets `BITBOT_CONNECTOR_TOKEN` at spawn; HTTP gets `Authorization: Bearer` read from the store on every request. A missing credential fails with `auth_missing` before any request or process start.
- Transports: `stdio` (newline-delimited JSON-RPC child process) and `streamable_http` (POST, JSON or SSE reply). `rest_adapter` is not implemented.

## Cancellation and cleanup

| Case | Behavior |
| --- | --- |
| `AbortSignal` aborted | Call rejects with `cancelled`. |
| No answer within `timeoutMs` | Call rejects with `timeout`. |
| `shutdown()` | Pending calls reject with `cancelled`. stdio children get SIGTERM, then SIGKILL after 1 s. HTTP requests are aborted. Later calls fail. |

## Errors and retries

`HostError.code` is one of `manifest_invalid`, `tool_disabled`, `permission_denied`, `auth_missing`, `auth_revoked` (401/403), `rate_limited` (429, with `retryAfterMs`), `timeout`, `cancelled`, `transport_error`, `outcome_unknown`.

`callToolSafely` never retries `auth_revoked`. It retries `rate_limited` after the provider's retry-after, and retries reads after a timeout or lost connection. A write whose outcome is uncertain fails with `outcome_unknown` and is not resent, unless a `reconcile` hook reports `not_done`; `done` returns without resending.

## Tests

`npm test` runs `tests/integrations`, which uses a stdio mock (`tests/fixtures/mock-mcp-server.mjs`) and a scripted HTTP mock (`tests/fixtures/mock-mcp-http.mjs`). They are offline, use test credentials and inject the sleep function. Live Gmail and Buffer checks are #49 and #50.
