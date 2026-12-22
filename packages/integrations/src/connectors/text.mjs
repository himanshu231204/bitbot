// Text rules shared by the reviewed tool schemas.
import { HostError } from "../errors.mjs";

// Direction overrides can make approved text read differently from what is sent.
const HIDDEN = "\\u202A-\\u202E\\u2066-\\u2069\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F";
export const ONE_LINE = `^[^\\r\\n\\t${HIDDEN}]*$`;
export const PLAIN_TEXT = `^[^${HIDDEN}]*$`;

export const object = (properties, required = [], rest = {}) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
  ...rest,
});

export const unresolved = (what) =>
  new HostError("permission_denied", `BitBot could not confirm the ${what}, so nothing was sent`);
