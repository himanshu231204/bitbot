// Stands in for Google's sign-in, token and profile endpoints. Synthetic only.
import { createServer } from "node:http";

export async function startFakeGoogle({ consent = "ok", scope, onToken } = {}) {
  const state = {
    opened: [],
    tokenRequests: [],
    revoked: [],
    profiles: 0,
    next: null,
    account: "me@example.com",
    refreshToken: "refresh-1",
    log: [],
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/token") {
      state.log.push("token");
      state.tokenRequests.push(Object.fromEntries(new URLSearchParams(body)));
      onToken?.();
      if (state.next) return void json(state.next.status, state.next.body);
      return void json(200, {
        access_token: `access-${state.tokenRequests.length}`,
        refresh_token: state.refreshToken ?? undefined,
        expires_in: state.expiresIn ?? 3600,
        token_type: "Bearer",
        scope: scope ?? state.opened.at(-1)?.searchParams.get("scope") ?? "",
      });
    }
    if (req.url === "/revoke") {
      state.log.push("revoke");
      state.revoked.push(new URLSearchParams(body).get("token"));
      return void json(200, {});
    }
    if (req.url === "/profile") {
      state.profiles++;
      return void json(200, { emailAddress: state.account });
    }
    json(404, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return Object.assign(state, {
    endpoints: {
      authorizeUrl: `${base}/auth`,
      tokenUrl: `${base}/token`,
      revokeUrl: `${base}/revoke`,
      accountUrl: `${base}/profile`,
    },
    /** What the user's browser does after they answer. */
    browser: async (href) => {
      const url = new URL(href);
      state.opened.push(url);
      const q = url.searchParams;
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("state", q.get("state"));
      if (consent === "ok") back.searchParams.set("code", "code-1");
      else back.searchParams.set("error", consent);
      void fetch(back).then(
        (r) => r.text(),
        () => {},
      );
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  });
}
