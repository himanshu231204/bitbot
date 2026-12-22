/** Typed failure from the connector host. `code` is one of the values below. */
export const CODES = [
  "manifest_invalid",
  "tool_disabled",
  "invalid_arguments",
  "permission_denied",
  "auth_missing",
  "auth_revoked",
  "rate_limited",
  "session_expired",
  "timeout",
  "cancelled",
  "transport_error",
  "outcome_unknown",
];

export class HostError extends Error {
  constructor(code, message, extra = {}) {
    super(message ?? code);
    this.name = "HostError";
    this.code = code;
    Object.assign(this, extra);
  }
}
