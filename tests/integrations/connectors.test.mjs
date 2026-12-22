// The reviewed Gmail (#49) and Buffer (#50) definitions, against a local mock.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { validateManifest } from "@bitbot/contracts";
import { BUFFER, ConnectorHost, GMAIL } from "@bitbot/integrations";
import { startToolServer } from "../fixtures/mock-tool-server.mjs";

const cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const fail = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => e,
  );
const CHANNEL = "0123456789abcdef01234567";
const ORG = "aaaaaaaaaaaaaaaaaaaaaaaa";
const json = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

async function connect(def, onCall) {
  const mock = await startToolServer({ tools: def.manifest.tools, onCall });
  cleanup.push(() => mock.stop());
  const reviews = [];
  const host = new ConnectorHost({
    credentials: { get: () => "test-token" },
    authorize: async (r) => (reviews.push(r), true),
    sleep: async () => {},
    timeoutMs: 300,
  });
  cleanup.push(() => host.shutdown());
  host.register({ ...def.manifest, endpoint: mock.url }, def.toolPermissions, def);
  await host.connect(def.manifest.name);
  return { mock, host, reviews };
}

test("both manifests are valid and point only at the documented endpoints", () => {
  assert.deepEqual(validateManifest(GMAIL.manifest), []);
  assert.deepEqual(validateManifest(BUFFER.manifest), []);
  assert.equal(GMAIL.manifest.endpoint, "https://gmailmcp.googleapis.com/mcp/v1");
  assert.equal(BUFFER.manifest.endpoint, "https://mcp.buffer.com/mcp");
});

test("Gmail separates reading, drafting and sending, and nothing else is enabled", () => {
  assert.deepEqual(GMAIL.toolPermissions, {
    search_threads: "read",
    get_thread: "read",
    get_message: "read",
    list_labels: "read",
    list_drafts: "read",
    get_draft: "read",
    create_draft: "draft",
    send_message: "write",
  });
  assert.deepEqual(GMAIL.manifest.tools, Object.keys(GMAIL.toolPermissions));
  assert.deepEqual(GMAIL.oauth.scopes, [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.compose",
  ]);
});

test("Gmail offers only the tools the granted scopes cover", () => {
  const [readonly, compose] = GMAIL.oauth.scopes;
  const reads = [
    "search_threads",
    "get_thread",
    "get_message",
    "list_labels",
    "list_drafts",
    "get_draft",
  ];
  assert.deepEqual(GMAIL.toolsFor([readonly]), reads);
  assert.deepEqual(GMAIL.toolsFor([compose]), ["create_draft", "send_message"]);
  assert.deepEqual(GMAIL.toolsFor([]), []);
});

const MAIL = { to: ["a@example.com"], subject: "Hello", body: "Text" };
// Text a review shows as one thing and sends as another.
const HIDDEN_TEXT = {
  "tag characters": "\u{E0073}\u{E0065}",
  "zero-width space": "\u200B",
  "word joiner": "\u2060",
  "byte order mark": "\uFEFF",
  "left-to-right mark": "\u200E",
  "right-to-left mark": "\u200F",
  "Arabic letter mark": "\u061C",
  "direction override": "\u202E",
  "direction isolate": "\u2066",
  "line separator": "\u2028",
  "paragraph separator": "\u2029",
  "C1 control": "\u0085",
  "C1 escape": "\u009B",
  "carriage return": "\r",
  NUL: "\0",
  delete: "\x7F",
  "soft hyphen": "\u00AD",
  "Hangul filler": "\u3164",
  "blank Braille": "\u2800",
  "grapheme joiner": "\u034F",
  "private use": "\uE000",
  "variation selector 17": "\u{E0100}",
  "variation selector after a letter": "\uFE0F",
  "joiner in Latin text": "\u200D",
  "non-joiner in Latin text": "\u200C",
};
// Hindi that needs a joiner, and emoji that need one or a variation selector.
const ORDINARY_TEXT = [
  "नमस्ते, कल मिलते हैं। १२ बजे?",
  "क्\u200Dष और क्\u200Cष", // half form and visible halant
  "श्रीमान्\u200Cको",
  "র\u200D্যাব", // Bengali ra + joiner + virama
  "I ❤\uFE0F this ☎\uFE0E 1\uFE0F\u20E3 👍🏽 🇮🇳",
  "👩\u200D💻 👨\u200D👩\u200D👧 🏳\uFE0F\u200D🌈 ❤\uFE0F\u200D🔥 🧑🏽\u200D🚀 🤷🏽\u200D♀\uFE0F",
  "Café, naïve, 日本語, Привет, مرحبا, non\u00A0breaking",
];

test("hidden characters are refused in every written field, ordinary text is not", async () => {
  const mail = { to: ["a@example.com"], subject: "Hi", body: "Hi" };
  const post = { channelId: CHANNEL, text: "Hi", schedulingType: "automatic", mode: "shareNow" };
  const attempts = (value) => [
    [GMAIL, "send_message", { ...mail, subject: value }],
    [GMAIL, "send_message", { ...mail, body: value }],
    [GMAIL, "create_draft", { ...mail, subject: value }],
    [GMAIL, "create_draft", { ...mail, body: value }],
    [BUFFER, "create_post", { ...post, text: value }],
  ];
  const checks = new Map();
  for (const def of [GMAIL, BUFFER]) checks.set(def, await connect(def));
  const send = async (def, tool, args) => {
    const { host, mock } = checks.get(def);
    const before = mock.calls(tool).length;
    const code = await host.callTool(`${def.manifest.name}__${tool}`, args).then(
      () => "sent",
      (e) => e.code,
    );
    return [code, mock.calls(tool).length - before];
  };
  for (const [name, hidden] of Object.entries(HIDDEN_TEXT))
    for (const value of [`pay${hidden}me`, `pay me${hidden}`, `${hidden}pay me`])
      for (const [def, tool, args] of attempts(value))
        assert.deepEqual(await send(def, tool, args), ["invalid_arguments", 0], `${tool} ${name}`);
  for (const value of ORDINARY_TEXT)
    for (const [def, tool, args] of attempts(value))
      assert.deepEqual(await send(def, tool, args), ["sent", 1], `${tool} ${value}`);
  // Chained joiners could still hide data.
  for (const value of ["क्\u200D\u200Dष", "👩\u200D\u200D💻", "❤\uFE0F\uFE0F", "क्\u200D", "1\uFE0F"])
    for (const [def, tool, args] of attempts(value))
      assert.deepEqual(
        await send(def, tool, args),
        ["invalid_arguments", 0],
        JSON.stringify(value),
      );
  for (const hidden of Object.values(HIDDEN_TEXT))
    for (const field of ["to", "cc", "bcc"])
      assert.deepEqual(
        await send(GMAIL, "send_message", { ...mail, [field]: [`a${hidden}@example.com`] }),
        ["invalid_arguments", 0],
      );
  // Line breaks and tabs belong in a body, not in a subject.
  assert.deepEqual(await send(GMAIL, "send_message", { ...mail, body: "a\n\tb" }), ["sent", 1]);
  assert.deepEqual(await send(GMAIL, "send_message", { ...mail, subject: "a\nb" }), [
    "invalid_arguments",
    0,
  ]);
});

test("mail that review could not show in full is refused", async () => {
  const { host, mock, reviews } = await connect(GMAIL);
  for (const over of [
    { to: [] },
    { to: ["Alice <a@example.com>"] },
    { to: ["a@example.com\r\nBcc: b@example.com"] },
    { to: ["а@example.com"] }, // Cyrillic
    { subject: "Hi\r\nBcc: b@example.com" },
    { subject: "a\u202Eb" },
    { body: "a\u2066b" },
    { body: "" },
    { draftId: "r-1" },
    { htmlBody: "<b>x</b>" },
    { attachments: [] },
    { includeSignature: true },
    { replyThreadId: "t" },
  ]) {
    const e = await fail(host.callToolSafely("gmail__send_message", { ...MAIL, ...over }));
    assert.equal(e.code, "invalid_arguments", JSON.stringify(over));
  }
  assert.equal(mock.state.calls.length + reviews.length, 0);
});

test("the review for a mail names the account, every recipient, the subject and the body", async () => {
  const args = { ...MAIL, cc: ["c@example.com"], bcc: ["b@example.com"], body: "Line 1\nLine 2" };
  assert.deepEqual(
    await GMAIL.describe({ tool: "send_message", args, account: "me@example.com" }),
    {
      action: "send",
      title: "Send this email?",
      fields: [
        { label: "From", value: "me@example.com" },
        { label: "To", value: "a@example.com" },
        { label: "Cc", value: "c@example.com" },
        { label: "Bcc", value: "b@example.com" },
        { label: "Subject", value: "Hello" },
        { label: "Message", value: "Line 1\nLine 2" },
      ],
    },
  );
  const draft = await GMAIL.describe({
    tool: "create_draft",
    args: MAIL,
    account: "me@example.com",
  });
  assert.equal(draft.action, "draft");
  await assert.rejects(GMAIL.describe({ tool: "send_message", args, account: undefined }));
  await assert.rejects(GMAIL.describe({ tool: "trash_thread", args, account: "me@example.com" }));
});

test("Buffer reads channels, queue and drafts; only create_post changes anything", () => {
  assert.deepEqual(BUFFER.toolPermissions, {
    get_account: "read",
    list_channels: "read",
    get_channel: "read",
    list_posts: "read",
    get_post: "read",
    create_post: "publish",
  });
});

const POST = {
  channelId: CHANNEL,
  text: "Release day",
  schedulingType: "automatic",
  mode: "customScheduled",
  dueAt: "2999-01-02T09:00:00+01:00",
};
test("a post that review could not show in full is refused", async () => {
  const { host, mock, reviews } = await connect(BUFFER);
  for (const over of [
    { channelId: "x" },
    { text: "" },
    { text: "a\u202Eb" },
    { mode: undefined },
    { mode: "whenever" },
    { schedulingType: undefined },
    { dueAt: undefined },
    { dueAt: "tomorrow" },
    { dueAt: "2999-01-02T09:00:00" },
    { mode: "shareNow" }, // with a dueAt that would be ignored
    { assets: [] },
    { metadata: {} },
    { ideaId: CHANNEL },
    { draftId: CHANNEL },
    { tagIds: [] },
  ]) {
    const e = await fail(host.callToolSafely("buffer__create_post", { ...POST, ...over }));
    assert.equal(e.code, "invalid_arguments", JSON.stringify(over));
  }
  assert.equal(mock.state.calls.length + reviews.length, 0);
});

const account = { email: "me@example.com", name: "Me", organizations: [{ id: ORG, name: "Acme" }] };
const channels = [{ id: CHANNEL, name: "acme", displayName: "Acme Inc", service: "linkedin" }];
const reader = (over = {}) => {
  const answers = { get_account: account, list_channels: channels, ...over };
  return async (tool) => answers[tool];
};
test("the review for a post names account, channel, text and time", async () => {
  const describe = (args, read = reader()) => BUFFER.describe({ tool: "create_post", args, read });
  assert.deepEqual(await describe(POST), {
    action: "schedule",
    title: "Schedule this post?",
    fields: [
      { label: "Account", value: "me@example.com (Acme)" },
      { label: "Channel", value: "Acme Inc (linkedin)" },
      { label: "Post", value: "Release day" },
      { label: "When", value: "2999-01-02T09:00:00+01:00 (Wed, 02 Jan 2999 08:00:00 GMT)" },
      { label: "Publishing", value: "Buffer publishes it automatically" },
    ],
  });
  const { dueAt, ...now } = { ...POST, mode: "shareNow" };
  assert.ok(dueAt);
  const when = (r) => r.fields.find((f) => f.label === "When").value;
  const share = await describe(now);
  assert.equal(share.action, "publish");
  assert.equal(when(share), "Now, as soon as you approve");
  assert.match(when(await describe({ ...now, mode: "addToQueue" })), /next free slot/);
  assert.match(when(await describe({ ...now, mode: "shareNext" })), /top of the queue/);
  const draft = await describe({ ...now, saveToDraft: true });
  assert.equal(draft.action, "draft");
  assert.match(when(draft), /draft/);
  const reminder = await describe({ ...POST, schedulingType: "notification" });
  assert.match(reminder.fields.at(-1).value, /reminder/);
});

test("a post whose account or channel cannot be resolved is refused", async () => {
  for (const over of [
    { get_account: { name: "Me" } },
    { get_account: { email: "me@example.com", organizations: [] } },
    { get_account: "text" },
    { list_channels: [] },
    { list_channels: [{ id: CHANNEL }] },
    { list_channels: [{ id: ORG, name: "other", service: "x" }] },
  ]) {
    const e = await fail(BUFFER.describe({ tool: "create_post", args: POST, read: reader(over) }));
    assert.equal(e.code, "permission_denied", JSON.stringify(over));
  }
});

test("a time in the past is refused, also when it passed during the review", () => {
  const past = { ...POST, dueAt: "2020-01-02T09:00:00Z" };
  assert.throws(() => BUFFER.beforeDispatch({ tool: "create_post", args: past, now: Date.now() }), {
    code: "invalid_arguments",
  });
  BUFFER.beforeDispatch({ tool: "create_post", args: POST, now: Date.now() });
});

test("a declined post reaches Buffer zero times and an uncertain one exactly once", async () => {
  for (const [approve, answer, code, sent] of [
    [false, {}, "permission_denied", 0],
    [true, "drop", "outcome_unknown", 1],
    [true, "hang", "outcome_unknown", 1],
    [true, { status: 502 }, "outcome_unknown", 1],
  ]) {
    const { host, mock } = await connect(BUFFER, () => answer);
    host.authorize = async () => approve;
    assert.equal((await fail(host.callToolSafely("buffer__create_post", POST))).code, code);
    assert.equal(mock.calls("create_post").length, sent);
  }
});

test("reading the queue passes the reviewed filters through", async () => {
  const { host, mock } = await connect(BUFFER, () => json([]));
  const args = { organizationId: ORG, status: ["scheduled", "draft"], first: 10 };
  await host.callToolSafely("buffer__list_posts", args);
  assert.deepEqual(mock.calls("list_posts")[0].args, args);
});
