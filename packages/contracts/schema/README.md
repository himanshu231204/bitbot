# packages/contracts/schema

Draft v0 JSON Schemas shared by the desktop (TypeScript) and the worker (Python).

| File | Covers |
| --- | --- |
| `message.v0.schema.json` | NDJSON envelope: protocol version, task ID, event type and typed payload |
| `diagram.v0.schema.json` | Diagram proposal: nodes with unique IDs, edges by node ID |
| `plugin-manifest.v0.schema.json` | Connector manifest: transport, auth method, enabled tools and permissions |

Edge endpoints must match node IDs. JSON Schema cannot express that, so both runtimes check it in code. Bump the version in the file name for breaking changes.
