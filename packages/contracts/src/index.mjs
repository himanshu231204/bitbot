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
const manifestValidator = ajv.compile(load("plugin-manifest.v0.schema.json"));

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

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SECRET_PARAM = /(^|_|-)(token|key|secret|password|auth|apikey)/i;

/**
 * Returns problems with a connector manifest; empty means valid. Checks the
 * schema, then the rules it cannot express: a non-empty command, no duplicate
 * tool names, https endpoints (plain http only for loopback) and no credentials
 * in the endpoint URL.
 */
export function validateManifest(manifest) {
  if (!manifestValidator(manifest))
    return manifestValidator.errors.map((e) => `${e.instancePath || "/"} ${e.message}`);
  const problems = [];
  if (manifest.command && manifest.command.length === 0)
    problems.push("/command must not be empty");
  if (manifest.command && manifest.command.some((part) => part === ""))
    problems.push("/command must not contain empty strings");
  if (new Set(manifest.tools).size !== manifest.tools.length)
    problems.push("/tools has duplicate names");
  if (manifest.endpoint) {
    let url;
    try {
      url = new URL(manifest.endpoint);
    } catch {
      return [...problems, "/endpoint is not a valid URL"];
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname)))
      problems.push("/endpoint must be https (http is allowed only for loopback)");
    if (url.username || url.password) problems.push("/endpoint must not contain credentials");
    for (const key of url.searchParams.keys())
      if (SECRET_PARAM.test(key))
        problems.push(`/endpoint query parameter ${JSON.stringify(key)} looks like a credential`);
  }
  return problems;
}
