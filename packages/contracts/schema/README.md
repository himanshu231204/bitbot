# packages/contracts/schema

Draft v0 JSON Schemas shared by the desktop (TypeScript) and the worker (Python).

| File | Covers |
| --- | --- |
| `message.v0.schema.json` | NDJSON control messages: envelope plus a typed payload for each of the 13 message types |
| `diagram.v0.schema.json` | Diagram proposal: nodes with unique IDs, edges by node ID |
| `plugin-manifest.v0.schema.json` | Connector manifest: transport, auth method, enabled tools and permissions |

Edge endpoints must match node IDs and node IDs must be unique. JSON Schema cannot express that, so both runtimes check it in code: `diagramProblems` in [`src/index.mjs`](../src/index.mjs) and `diagram_problems` in the worker. `validateMessage` in the same module validates a message with Ajv. Bump the version in the file name for breaking changes.
