// Validation shared by the desktop and the contract tests.
//
// Electron main validates every worker message with validateMessage before
// using it, then checks diagram proposals with diagramProblems for the rules
// JSON Schema cannot express.
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";

const schemaUrl = (name) => new URL(`../schema/${name}`, import.meta.url);
const load = (name) => JSON.parse(readFileSync(schemaUrl(name), "utf8"));

export const PROTOCOL_VERSION = 0;

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addSchema(load("diagram.v0.schema.json"));
const messageValidator = ajv.compile(load("message.v0.schema.json"));

/** Returns schema errors for one desktop-worker message; empty means valid. */
export function validateMessage(message) {
  if (messageValidator(message)) return [];
  return messageValidator.errors.map((e) => `${e.instancePath || "/"} ${e.message}`);
}

/** Returns problems JSON Schema cannot catch: duplicate node IDs and dangling edges. */
export function diagramProblems(diagram) {
  const problems = [];
  const ids = new Set();
  for (const node of diagram.nodes) {
    if (ids.has(node.id))
      problems.push(`node id ${JSON.stringify(node.id)} is used more than once`);
    ids.add(node.id);
  }
  diagram.edges.forEach((edge, i) => {
    for (const end of ["from", "to"]) {
      if (!ids.has(edge[end]))
        problems.push(`edge ${i} ${end} ${JSON.stringify(edge[end])} is not a node id`);
    }
  });
  return problems;
}
