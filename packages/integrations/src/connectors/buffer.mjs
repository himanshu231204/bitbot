// Buffer through its remote MCP server (#50). Sources and limits:
// docs/connectors.md. Tool names and parameters are from Buffer's guide.
import { HostError } from "../errors.mjs";
import { object, unresolved, visibleText } from "./text.mjs";

const id = { type: "string", pattern: "^[0-9a-f]{24}$" };
const first = { type: "integer", minimum: 1, maximum: 50 };
const after = { type: "string", minLength: 1, maxLength: 512 };

const TOOLS = {
  get_account: {
    permission: "read",
    description:
      "The user's Buffer account: organizations, time zone and current time. Call it before scheduling.",
    inputSchema: object({}),
  },
  list_channels: {
    permission: "read",
    description: "List the social channels of one Buffer organization.",
    inputSchema: object({ organizationId: id }, ["organizationId"]),
  },
  get_channel: {
    permission: "read",
    description: "Posting schedule and queue status of one Buffer channel.",
    inputSchema: object({ channelId: id }, ["channelId"]),
  },
  list_posts: {
    permission: "read",
    description: "List Buffer posts. status scheduled is the queue, draft the drafts.",
    inputSchema: object(
      {
        organizationId: id,
        channelIds: { type: "array", items: id, minItems: 1, maxItems: 20 },
        status: {
          type: "array",
          items: { enum: ["draft", "needs_approval", "scheduled", "sending", "sent", "error"] },
          minItems: 1,
          uniqueItems: true,
        },
        first,
        after,
      },
      ["organizationId"],
    ),
  },
  get_post: {
    permission: "read",
    description: "Read one Buffer post.",
    inputSchema: object({ postId: id }, ["postId"]),
  },
  // One tool drafts, queues, schedules and publishes, so it gets the strictest class.
  create_post: {
    permission: "publish",
    description:
      "Create a text post on one Buffer channel: saveToDraft for a draft, customScheduled with dueAt for a time, addToQueue, shareNext or shareNow. The user reviews account, channel, text and time first.",
    inputSchema: object(
      {
        channelId: id,
        text: { type: "string", minLength: 1, maxLength: 10000, format: "visible-text" },
        schedulingType: {
          enum: ["automatic", "notification"],
          description: "automatic publishes; notification reminds the user to publish.",
        },
        mode: { enum: ["addToQueue", "shareNext", "shareNow", "customScheduled"] },
        dueAt: {
          type: "string",
          pattern:
            "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2})$",
          description: "ISO 8601 with a UTC offset. Only with customScheduled.",
        },
        saveToDraft: { type: "boolean" },
      },
      ["channelId", "text", "schedulingType", "mode"],
      {
        if: { type: "object", properties: { mode: { const: "customScheduled" } } },
        then: { type: "object", properties: { dueAt: {} }, required: ["dueAt"] },
        else: { type: "object", properties: { dueAt: false } },
      },
    ),
  },
};

/** A name from Buffer as the review may show it, or undefined. */
const text = (value) => (typeof value === "string" && visibleText(value).trim()) || undefined;

/** Every object in a reply. Buffer documents the fields of a reply but not its nesting. */
function* objects(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return;
  if (!Array.isArray(value)) yield value;
  for (const item of Object.values(value)) yield* objects(item, depth + 1);
}

/** The signed-in email in a get_account reply, or undefined. */
const accountOf = (reply) => [...objects(reply)].map((o) => text(o.email)).find(Boolean);

/** Names behind the opaque channel ID, read from Buffer itself. Refuses when unsure. */
async function resolveChannel(channelId, read) {
  const account = await read("get_account", {});
  const email = accountOf(account);
  const orgs = [];
  for (const o of objects(account))
    if (Array.isArray(o.organizations))
      for (const org of o.organizations)
        if (text(org?.name)) orgs.push({ id: org.id ?? org.organizationId, name: text(org.name) });
  if (!email || !orgs.length || orgs.some((o) => !/^[0-9a-f]{24}$/.test(o.id)))
    throw unresolved("Buffer account");
  for (const org of orgs.slice(0, 5)) {
    for (const o of objects(await read("list_channels", { organizationId: org.id }))) {
      if (o.id !== channelId && o.channelId !== channelId) continue;
      const name = text(o.displayName) ?? text(o.name);
      if (name && text(o.service))
        return { account: `${email} (${org.name})`, channel: `${name} (${text(o.service)})` };
    }
  }
  throw unresolved("Buffer channel");
}

const WHEN = {
  addToQueue: "The next free slot in the channel's queue",
  shareNext: "The top of the queue, before the other posts",
  shareNow: "Now, as soon as you approve",
};

export const BUFFER = Object.freeze({
  title: "Buffer",
  protocol: "2025-06-18",
  manifest: {
    name: "buffer",
    transport: "streamable_http",
    endpoint: "https://mcp.buffer.com/mcp",
    auth: "api_key",
    tools: Object.keys(TOOLS),
    permissions: ["read", "publish"],
  },
  toolPermissions: Object.fromEntries(Object.entries(TOOLS).map(([n, t]) => [n, t.permission])),
  tools: TOOLS,
  accountOf,

  /** What the user has to see before a post is saved. `read` calls a read tool and parses it. */
  async describe({ tool, args, read }) {
    if (tool !== "create_post") throw new HostError("permission_denied", `${tool} has no review`);
    const { account, channel } = await resolveChannel(args.channelId, read);
    const planned = args.dueAt
      ? `${args.dueAt} (${new Date(args.dueAt).toUTCString()})`
      : WHEN[args.mode];
    const [action, title] = args.saveToDraft
      ? ["draft", "Save this post as a draft?"]
      : args.mode === "shareNow"
        ? ["publish", "Publish this post now?"]
        : ["schedule", "Schedule this post?"];
    return {
      action,
      title,
      fields: [
        { label: "Account", value: account },
        { label: "Channel", value: channel },
        { label: "Post", value: args.text },
        {
          label: "When",
          value: args.saveToDraft ? `Saved as a draft. Planned time: ${planned}` : planned,
        },
        {
          label: "Publishing",
          value:
            args.schedulingType === "notification"
              ? "Buffer sends you a reminder to publish it"
              : "Buffer publishes it automatically",
        },
      ],
    };
  },

  /** Checked before the review and again after it: a review can outlast the chosen time. */
  beforeDispatch({ args, now }) {
    if (args.dueAt === undefined) return;
    const due = Date.parse(args.dueAt);
    if (!(due > now)) throw new HostError("invalid_arguments", "dueAt must be in the future");
  },
});
