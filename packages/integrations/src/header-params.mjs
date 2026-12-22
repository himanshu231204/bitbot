// Tool parameters that a server wants repeated as Mcp-Param-* headers.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
const MARK = "x-mcp-header";
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const TYPES = new Set(["string", "integer", "boolean"]);

function countMarks(value) {
  if (!value || typeof value !== "object") return 0;
  return Object.entries(value).reduce((n, [k, v]) => n + (k === MARK ? 1 : 0) + countMarks(v), 0);
}

/** [{name, path}] for a tool's input schema, or null when a mark breaks the rules. */
export function headerParams(schema) {
  const found = [];
  const walk = (node, path) => {
    for (const [key, child] of Object.entries(node?.properties ?? {})) {
      if (!child || typeof child !== "object") continue;
      if (MARK in child) found.push({ name: child[MARK], type: child.type, path: [...path, key] });
      walk(child, [...path, key]);
    }
  };
  walk(schema, []);
  const names = new Set(found.map((f) => String(f.name).toLowerCase()));
  const valid =
    found.length === countMarks(schema) &&
    names.size === found.length &&
    found.every((f) => typeof f.name === "string" && TOKEN.test(f.name) && TYPES.has(f.type));
  return valid ? found.map(({ name, path }) => ({ name, path })) : null;
}

/** Plain ASCII as it is, anything else in the specification's Base64 form. */
export function headerValue(value) {
  const text = String(value);
  const plain = /^[\x21-\x7e]([\t\x20-\x7e]*[\x21-\x7e])?$/.test(text);
  return plain && !/^=\?base64\?.*\?=$/.test(text)
    ? text
    : `=?base64?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

export function paramHeaders(params, args) {
  const headers = {};
  for (const { name, path } of params) {
    const value = path.reduce(
      (v, key) => (v && typeof v === "object" && Object.hasOwn(v, key) ? v[key] : undefined),
      args,
    );
    if (value !== undefined && value !== null)
      headers[`mcp-param-${name.toLowerCase()}`] = headerValue(value);
  }
  return headers;
}
