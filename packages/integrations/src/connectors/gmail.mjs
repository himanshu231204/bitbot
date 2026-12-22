// Gmail through Google's remote MCP server (#49). Sources and limits:
// docs/connectors.md. Tool names and scopes are from Google's reference.
import { HostError } from "../errors.mjs";
import { object, ONE_LINE, PLAIN_TEXT, unresolved } from "./text.mjs";

const READ = "https://www.googleapis.com/auth/gmail.readonly";
// Google has no narrower documented scope that covers both drafts and sending.
const COMPOSE = "https://www.googleapis.com/auth/gmail.compose";

const id = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const pageSize = { type: "integer", minimum: 1, maximum: 20 };
const pageToken = { type: "string", minLength: 1, maxLength: 512 };
const query = {
  type: "string",
  maxLength: 500,
  pattern: ONE_LINE,
  description: "Gmail search syntax, for example from:alex newer_than:7d.",
};
const recipients = {
  type: "array",
  maxItems: 25,
  uniqueItems: true,
  // A bare ASCII address: no display name that could disguise who gets it.
  items: {
    type: "string",
    maxLength: 254,
    pattern: "^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$",
  },
};
const mail = object(
  {
    to: { ...recipients, minItems: 1 },
    cc: recipients,
    bcc: recipients,
    subject: { type: "string", minLength: 1, maxLength: 500, pattern: ONE_LINE },
    body: {
      type: "string",
      minLength: 1,
      maxLength: 20000,
      pattern: PLAIN_TEXT,
      description: "Plain text.",
    },
  },
  ["to", "subject", "body"],
);

const TOOLS = {
  search_threads: {
    permission: "read",
    scope: READ,
    description: "Search the user's Gmail conversations.",
    inputSchema: object({ query, pageSize, pageToken }),
  },
  get_thread: {
    permission: "read",
    scope: READ,
    description: "Read one Gmail conversation by threadId.",
    inputSchema: object({ threadId: id }, ["threadId"]),
  },
  get_message: {
    permission: "read",
    scope: READ,
    description: "Read one Gmail message by messageId.",
    inputSchema: object({ messageId: id }, ["messageId"]),
  },
  list_labels: {
    permission: "read",
    scope: READ,
    description: "List the user's Gmail labels.",
    inputSchema: object({}),
  },
  list_drafts: {
    permission: "read",
    scope: READ,
    description: "List the user's Gmail drafts.",
    inputSchema: object({ query, pageSize, pageToken }),
  },
  get_draft: {
    permission: "read",
    scope: READ,
    description: "Read one Gmail draft by draftId.",
    inputSchema: object({ draftId: id }, ["draftId"]),
  },
  create_draft: {
    permission: "draft",
    scope: COMPOSE,
    description: "Save a new Gmail draft without sending it. The user reviews it first.",
    inputSchema: mail,
  },
  send_message: {
    permission: "write",
    scope: COMPOSE,
    description: "Send a new email. The user reviews the recipients and the whole text first.",
    inputSchema: mail,
  },
};

export const GMAIL = Object.freeze({
  title: "Gmail",
  protocol: "2026-07-28",
  manifest: {
    name: "gmail",
    transport: "streamable_http",
    endpoint: "https://gmailmcp.googleapis.com/mcp/v1",
    auth: "oauth",
    tools: Object.keys(TOOLS),
    permissions: ["read", "draft", "write"],
  },
  oauth: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    accountUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    scopes: [READ, COMPOSE],
  },
  toolPermissions: Object.fromEntries(Object.entries(TOOLS).map(([n, t]) => [n, t.permission])),
  tools: TOOLS,
  /** The user may grant only some scopes. */
  toolsFor: (scopes) => Object.keys(TOOLS).filter((name) => scopes.includes(TOOLS[name].scope)),

  /** What the user has to see before a draft is saved or a mail is sent. */
  async describe({ tool, args, account }) {
    if (tool !== "create_draft" && tool !== "send_message")
      throw new HostError("permission_denied", `${tool} has no review`);
    if (!account) throw unresolved("Gmail account");
    const send = tool === "send_message";
    const list = (label, value) => (value?.length ? [{ label, value: value.join(", ") }] : []);
    return {
      action: send ? "send" : "draft",
      title: send ? "Send this email?" : "Save this email as a draft?",
      fields: [
        { label: "From", value: account },
        ...list("To", args.to),
        ...list("Cc", args.cc),
        ...list("Bcc", args.bcc),
        { label: "Subject", value: args.subject },
        { label: "Message", value: args.body },
      ],
    };
  },
  beforeDispatch() {},
});
