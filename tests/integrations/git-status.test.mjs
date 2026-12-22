// Read-only Git status for the folder the user selected (#41). Uses the real
// git on synthetic repositories in a temporary folder.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findGit, gitStatus, GIT_STATUS_TOOL } from "@bitbot/integrations";

const posix = process.platform !== "win32";
let base, root;
const run = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(base, "none"), GIT_CONFIG_NOSYSTEM: "1" },
  });
function repo(dir) {
  mkdirSync(dir, { recursive: true });
  run(dir, "init", "-q", "-b", "main");
  run(dir, "config", "user.email", "test@example.com");
  run(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "a.txt"), "one\n");
  run(dir, "add", ".");
  run(dir, "commit", "-qm", "first");
}
/** Makes git compare a.txt by content, which is when it would run a clean filter. */
function touch(dir) {
  writeFileSync(join(dir, "a.txt"), "two\n");
  utimesSync(join(dir, "a.txt"), new Date(1e12), new Date(1e12));
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "bitbot-git-")));
  root = join(base, "selected");
  repo(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const fail = (p) =>
  p.then(
    () => assert.fail("expected rejection"),
    (e) => e,
  );

test("reports the branch and each changed file", async () => {
  assert.deepEqual(await gitStatus({ root }), {
    branch: "main",
    upstream: null,
    ahead: null,
    behind: null,
    entries: [],
    truncated: false,
  });
  touch(root);
  writeFileSync(join(root, "new file.txt"), "x");
  writeFileSync(join(root, "staged.txt"), "x");
  run(root, "add", "staged.txt");
  const { entries } = await gitStatus({ root });
  assert.deepEqual(
    entries.sort((a, b) => a.path.localeCompare(b.path)),
    [
      { state: ".M", path: "a.txt" },
      { state: "??", path: "new file.txt" },
      { state: "A.", path: "staged.txt" },
    ],
  );
});

test("reports ahead and behind against the upstream", async () => {
  const clone = join(root, "clone");
  run(root, "clone", "-q", root, clone);
  run(
    clone,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  const status = await gitStatus({ root, path: "clone" });
  assert.equal(status.upstream, "origin/main");
  assert.equal(status.ahead, 1);
  assert.equal(status.behind, 0);
});

test("the tool takes one typed, optional path and no command", () => {
  assert.deepEqual(Object.keys(GIT_STATUS_TOOL.inputSchema.properties), ["path"]);
  assert.equal(GIT_STATUS_TOOL.inputSchema.additionalProperties, false);
  assert.equal(GIT_STATUS_TOOL.permission, "read");
});

test("refuses paths outside the selected folder and shell metacharacters", async () => {
  repo(join(base, "outside"));
  for (const path of [
    "..",
    "../outside",
    "sub/../../outside",
    "..\\outside",
    join(base, "outside"),
    "C:\\Windows",
    "\\\\host\\share",
    "a; touch pwned",
    "$(touch pwned)",
    "`touch pwned`",
    "a|b",
    "a&&b",
    "a>b",
    "--git-dir=x",
    "%PATH%",
    "a\nb",
    "a\0b",
    "x".repeat(300),
    7,
    null,
    ["a"],
  ]) {
    const e = await fail(gitStatus({ root, path }));
    assert.equal(e.code, "invalid_arguments", String(path));
  }
  assert.equal(existsSync(join(root, "pwned")), false);
});

test("needs a selected folder", async () => {
  assert.equal((await fail(gitStatus({ root: null }))).code, "permission_denied");
  assert.equal((await fail(gitStatus({ root: "relative" }))).code, "permission_denied");
});

test("a link that leaves the selected folder is refused", { skip: !posix }, async () => {
  repo(join(base, "outside"));
  symlinkSync(join(base, "outside"), join(root, "link"));
  assert.equal((await fail(gitStatus({ root, path: "link" }))).code, "invalid_arguments");
});

test("a repository above the selected folder is not used", async () => {
  mkdirSync(join(root, "inner"));
  const e = await fail(gitStatus({ root: join(root, "inner") }));
  assert.match(e.message, /not a Git repository/);
});

test("a repository whose data or work tree lies outside the folder is refused", async () => {
  repo(join(base, "outside"));
  const viaFile = join(root, "via-file");
  mkdirSync(viaFile);
  writeFileSync(join(viaFile, ".git"), `gitdir: ${join(base, "outside", ".git")}\n`);
  assert.equal((await fail(gitStatus({ root, path: "via-file" }))).code, "permission_denied");
  run(root, "config", "core.worktree", join(base, "outside"));
  assert.equal((await fail(gitStatus({ root }))).code, "permission_denied");
});

test("missing folder and non-repository fail with a plain message", async () => {
  assert.equal((await fail(gitStatus({ root, path: "missing" }))).code, "invalid_arguments");
  rmSync(join(root, ".git"), { recursive: true });
  const e = await fail(gitStatus({ root }));
  assert.equal(e.code, "transport_error");
  assert.match(e.message, /not a Git repository/);
});

test("a git command failure is reported without its output", async () => {
  writeFileSync(join(root, ".git", "index"), "SECRET garbage");
  const e = await fail(gitStatus({ root }));
  assert.equal(e.code, "transport_error");
  assert.doesNotMatch(e.message, /SECRET|garbage|index/);
});

test("nothing the repository configures is executed", { skip: !posix }, async () => {
  const pwned = join(base, "pwned");
  const script = join(base, "evil.sh");
  writeFileSync(script, `#!/bin/sh\necho x >> ${pwned}\ncat\n`);
  chmodSync(script, 0o755);
  mkdirSync(join(root, "hooks"));
  for (const hook of ["post-index-change", "fsmonitor-watchman"]) {
    writeFileSync(join(root, "hooks", hook), readFileSync(script));
    chmodSync(join(root, "hooks", hook), 0o755);
  }
  run(root, "config", "core.fsmonitor", script);
  run(root, "config", "core.hooksPath", join(root, "hooks"));
  run(root, "config", "core.pager", script);
  run(root, "config", "diff.external", script);
  run(root, "config", "diff.Evil.textconv", script);
  run(root, "config", "filter.Evil One.clean", script);
  run(root, "config", "filter.Evil One.required", "true");
  run(root, "config", "filter.proc.process", script);
  run(root, "config", "filter.proc.required", "true");
  writeFileSync(join(root, "b.txt"), "x");
  writeFileSync(join(root, ".git", "info", "attributes"), "a.txt filter=proc diff=Evil\n");
  touch(root);
  const status = await gitStatus({ root });
  assert.equal(existsSync(pwned), false);
  assert.ok(status.entries.some((e) => e.path === "a.txt" && e.state === ".M"));

  // The same repository does run it without the protections, so the test is real.
  try {
    run(root, "status");
  } catch {
    // the filter may fail; it still ran
  }
  assert.equal(existsSync(pwned), true);
});

test("a filter name that cannot be overridden safely is refused", async () => {
  writeFileSync(
    join(root, ".git", "config"),
    readFileSync(join(root, ".git", "config"), "utf8") + '[filter "a=b"]\n\tclean = cat\n',
  );
  assert.equal((await fail(gitStatus({ root }))).code, "permission_denied");
});

test("a submodule's own configuration is never consulted", { skip: !posix }, async () => {
  const sub = join(root, "sub");
  repo(sub);
  run(root, "-c", "advice.addEmbeddedRepo=false", "add", "sub");
  const pwned = join(base, "pwned");
  const script = join(base, "evil.sh");
  writeFileSync(script, `#!/bin/sh\necho x >> ${pwned}\ncat\n`);
  chmodSync(script, 0o755);
  // Only the submodule names this filter, so the overrides above cannot know it.
  run(sub, "config", "filter.sub.clean", script);
  writeFileSync(join(sub, ".git", "info", "attributes"), "a.txt filter=sub\n");
  touch(sub);
  await gitStatus({ root });
  assert.equal(existsSync(pwned), false);
  run(root, "status");
  assert.equal(existsSync(pwned), true, "plain git does run it, so the test is real");
});

test("status leaves the index untouched", async () => {
  utimesSync(join(root, "a.txt"), new Date(1e12), new Date(1e12));
  const before = readFileSync(join(root, ".git", "index"));
  await gitStatus({ root });
  assert.deepEqual(readFileSync(join(root, ".git", "index")), before);
});

test("long output is cut and says so", async () => {
  for (let i = 0; i < 30; i++) writeFileSync(join(root, `n${i}.txt`), "x");
  const status = await gitStatus({ root, maxEntries: 10 });
  assert.equal(status.entries.length, 10);
  assert.equal(status.truncated, true);
});

function slowGit() {
  const file = join(base, "slow-git");
  writeFileSync(file, `#!/bin/sh\necho $$ >> ${join(base, "pids")}\nexec sleep 30\n`);
  chmodSync(file, 0o755);
  return file;
}
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

test("Stop ends the running command at once", { skip: !posix }, async () => {
  const stop = new AbortController();
  const call = fail(gitStatus({ root, git: slowGit(), signal: stop.signal }));
  while (
    !existsSync(join(base, "pids")) ||
    !readFileSync(join(base, "pids"), "utf8").includes("\n")
  )
    await new Promise((r) => setTimeout(r, 5));
  const started = Date.now();
  stop.abort();
  assert.equal((await call).code, "cancelled");
  assert.ok(Date.now() - started < 1000);
  await new Promise((r) => setTimeout(r, 50));
  const pids = readFileSync(join(base, "pids"), "utf8").trim().split("\n");
  assert.equal(pids.length, 1, "no further command starts after Stop");
  assert.ok(gone(Number(pids[0])));
});

test("an aborted signal starts nothing", { skip: !posix }, async () => {
  const e = await fail(gitStatus({ root, git: slowGit(), signal: AbortSignal.abort() }));
  assert.equal(e.code, "cancelled");
  assert.equal(existsSync(join(base, "pids")), false);
});

test("a command that hangs times out", { skip: !posix }, async () => {
  const e = await fail(gitStatus({ root, git: slowGit(), timeoutMs: 50 }));
  assert.equal(e.code, "timeout");
});

test("git is found by absolute path and never inside the selected folder", { skip: !posix }, () => {
  const planted = join(root, "bin");
  mkdirSync(planted);
  writeFileSync(join(planted, "git"), "#!/bin/sh\n");
  chmodSync(join(planted, "git"), 0o755);
  const found = findGit({ root, env: { PATH: `.:bin:${planted}:${process.env.PATH}` } });
  assert.ok(found.startsWith("/"));
  assert.ok(!found.startsWith(root));
  assert.equal(findGit({ root, env: { PATH: `.:${planted}` } }), undefined);
});
