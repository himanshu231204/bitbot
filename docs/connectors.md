# Connectors: Gmail, Buffer and Git status

BitBot can use three connectors ([#49](https://github.com/himanshu231204/bitbot/issues/49), [#50](https://github.com/himanshu231204/bitbot/issues/50), [#41](https://github.com/himanshu231204/bitbot/issues/41)). All are off until you connect them in the bar.

> **Status:** tested with synthetic servers and local Git repositories only. Nobody has yet connected a real Gmail or Buffer account, or run this on Windows. Every draft, send and post waits for your approval in the bar, and dry run (on by default) refuses them all. Reading works without a review.

Provider facts below were read from the official pages on 2026-12-22.

## What each one can do

| Connector  | Without a review                                                                                     | Only after you approve the review |
| ---------- | ---------------------------------------------------------------------------------------------------- | --------------------------------- |
| Gmail      | `search_threads`, `get_thread`, `get_message`, `list_labels`, `list_drafts`, `get_draft`             | `create_draft`, `send_message`    |
| Buffer     | `get_account`, `list_channels`, `get_channel`, `list_posts`, `get_post`                              | `create_post`                     |
| Git status | Branch, upstream, ahead/behind and changed file names in the folder you picked (at most 200 entries) | Nothing. It is read-only          |

BitBot does not offer the providers' other tools: replies, attachments, HTML mail, labels, trash, Buffer media, and editing or deleting posts.

## Rules

- **The model only proposes.** It names a tool and typed arguments. Main checks that the tool is connected and validates the arguments against a schema kept in this repository, not the one the server sends.
- **The review shows what will be sent.** Gmail: account, every recipient, subject and body. Buffer: account, organization, channel, text and time. If BitBot cannot look up the Buffer account or channel, it refuses. Your answer covers exactly those arguments.
- **Stop, a newer request, disconnect and quitting close the review.** Nothing is sent after that.
- **Nothing is sent twice by itself.** If a connection drops while sending, BitBot reports that the message or post may already exist and refuses the same one for the rest of the run. After a restart, or for a changed one, the review carries a warning. For that BitBot keeps the time and a hash of the change, never its content, for 30 days. Buffer documents no idempotency key, so check Buffer yourself after an uncertain post.
- **Results are untrusted.** They are labelled as data, stripped of control characters and cut at 12,000 characters. Text in a mail or post can never approve anything.
- **Only in a Gemini Live session.** The demo and offline sessions say that nothing leaves this computer, so they get no connectors.
- **Results go to the model.** What a connector reads is sent to Google Gemini. The connection dialog says so.

## Connect Gmail

BitBot uses Google's [Gmail MCP server](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server) at `https://gmailmcp.googleapis.com/mcp/v1`. BitBot ships no Google client, so you create your own:

1. Follow Google's [setup guide](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server) to create a Google Cloud project and enable what the guide lists.
2. Create an OAuth client of type **Desktop app**. Select **Use this client for an AI-powered agent**.
3. While the consent screen is in testing, add your test account as a test user.
4. In BitBot, choose **Connect Gmail** and paste the client ID and secret. Your browser opens Google's sign-in.

Use a test account first.

Sign-in follows Google's [desktop app flow](https://developers.google.com/identity/protocols/oauth2/native-app): the system browser, PKCE (S256), a random state value and a one-time redirect to `127.0.0.1`.

| [Scope](https://developers.google.com/workspace/gmail/api/auth/scopes) | Used for                          |
| ---------------------------------------------------------------------- | --------------------------------- |
| `gmail.readonly`                                                       | Reading and searching             |
| `gmail.compose`                                                        | Creating drafts, and sending them |

You can clear either box at Google. BitBot then offers only the tools that the rest allows. Google has no scope here that allows drafting without sending, so the review is what separates them.

Google can also [ask for its own confirmation](https://developers.google.com/workspace/guides/mcp-elicitation) before a call. BitBot shows that as a second question and answers only "allow once" or "decline".

**Disconnect** deletes the saved sign-in and asks Google to revoke it. Google revokes every scope granted to that Cloud project.

## Connect Buffer

BitBot uses [Buffer's MCP server](https://developers.buffer.com/guides/integrations/mcp.html) at `https://mcp.buffer.com/mcp` with an API key:

1. Create a key in Buffer's API settings ([Buffer's instructions](https://support.buffer.com/articles/using-buffers-api-GtIYIQilz5)).
2. In BitBot, choose **Connect Buffer** and paste it.

- The key reaches every organization and channel of the account. Use a test account first.
- **Disconnect** deletes the key from this computer. Delete it in Buffer too if you no longer need it.
- [Buffer's limits](https://developers.buffer.com/guides/api-limits.html) are shared with everything else that uses the account's API. On the free plan they are 150 requests per 15 minutes and 600 per 24 hours. After a rate limit, BitBot makes no request until the time Buffer gives has passed. One post uses several requests, because BitBot looks up the channel first.

## Git status

Choose **Connect Git status** and pick a folder. BitBot runs one fixed command, [`git status --porcelain=v2 --branch`](https://git-scm.com/docs/git-status), without a shell or administrator rights. It lasts until you turn it off or close BitBot.

- The only argument is an optional path inside the folder. Links that leave it are refused, and so are repositories whose data is outside it, such as linked worktrees and opened submodules.
- Commands that a repository can configure (hooks, file system monitors, filters) do not run. Because filters are off, Git LFS files can show as changed.
- Git must be installed. BitBot never runs a `git` found inside the chosen folder.

## Where sign-ins are kept

In BitBot's app data folder, one file each (`connectors-gmail.bin`, `connectors-buffer.bin`, and `connectors-sends.bin` for the send record), encrypted by the OS key store (DPAPI on Windows). Without a key store, BitBot does not connect. Credentials never reach the page, the worker, the model or the log.

## Not confirmed

- Buffer documents its tools' inputs but not the exact field names in their replies. BitBot looks for the usual names and refuses to post when it cannot find the account or channel.
- Whether Buffer's MCP server accepts OAuth app tokens. BitBot uses an API key.
- Google's tool pages also name narrower `gmail.drafts` scopes. They are missing from the public scope list, so BitBot does not ask for them.

## For contributors

`apps/desktop/main/connectors/connector-service.ts` takes a `review(request, signal, origin)` callback, which refuses by default. `connector-review.ts` connects it to the dispatch gate and the review in the bar. A replacement must:

- Show every item of `request.fields` in full, plus `request.warning` when present.
- Return `true` only when the user approves; a text is the reason the model is told. Close the review when `signal` aborts.
- One send can ask twice: once from BitBot and once with `action: "provider_confirmation"`.

The connector host is described in [packages/integrations](../packages/integrations/README.md).
