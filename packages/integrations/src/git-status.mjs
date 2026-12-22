// Read-only Git status for the folder the user selected (#41). One fixed
// executable, an argument array, no shell, no elevation. The repository is
// untrusted: nothing it configures may run a program.
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync as realpathJs, statSync } from "node:fs";
import { devNull } from "node:os";
import path from "node:path";
import { HostError } from "./errors.mjs";

// The native call also expands Windows short names such as RUNNER~1, which the
// JavaScript one keeps. Git reports the long name, and the two are compared.
const realpathSync = realpathJs.native;

const MAX_PATH = 260;
const MAX_ENTRIES = 200;
const MAX_OUTPUT = 1024 * 1024;

export const GIT_STATUS_TOOL = Object.freeze({
  name: "git__status",
  permission: "read",
  description:
    "Show the branch and changed files of the Git repository in the folder the user selected. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        maxLength: MAX_PATH,
        description:
          "Optional repository folder relative to the selected folder, for example app/web.",
      },
    },
    additionalProperties: false,
  },
});

// Not needed by an argument array, but nothing a folder name should need either.
const UNSAFE = /[\u0000-\u001f\u007f;&|<>$`"'*?!{}[\]^%~#=:,\\]/;

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const refused = (message) => new HostError("permission_denied", message);

function folder(root, relative) {
  if (typeof root !== "string" || !path.isAbsolute(root))
    throw refused("no folder has been selected");
  let real;
  try {
    real = realpathSync(root);
  } catch {
    throw refused("the selected folder is not available");
  }
  const bad = (why) => new HostError("invalid_arguments", `path ${why}`);
  if (typeof relative !== "string") throw bad("must be text");
  if (relative.length > MAX_PATH) throw bad("is too long");
  if (UNSAFE.test(relative)) throw bad("has characters that are not allowed");
  const parts = relative.split("/").filter((p) => p && p !== ".");
  if (relative.startsWith("/") || relative.startsWith("-") || parts.includes(".."))
    throw bad("must stay inside the selected folder");
  let cwd;
  try {
    cwd = realpathSync(path.join(real, ...parts));
    if (!statSync(cwd).isDirectory()) throw new Error("not a folder");
  } catch {
    throw bad("is not a folder inside the selected folder");
  }
  if (!inside(real, cwd)) throw bad("must stay inside the selected folder");
  return { root: real, cwd };
}

/** The installed Git by absolute path. Relative PATH entries and the selected folder are skipped. */
export function findGit({ root, env = process.env, platform = process.platform } = {}) {
  const win = platform === "win32";
  const dirs = [];
  if (win) {
    for (const base of [env.ProgramFiles, env.ProgramW6432])
      if (base) dirs.push(path.join(base, "Git", "cmd"));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "Programs", "Git", "cmd"));
  }
  dirs.push(...(env.PATH ?? env.Path ?? "").split(path.delimiter));
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    try {
      const file = realpathSync(path.join(dir, win ? "git.exe" : "git"));
      if (root && inside(realpathSync(root), file)) continue;
      if (!statSync(file).isFile()) continue;
      if (!win) accessSync(file, constants.X_OK);
      return file;
    } catch {
      // try the next folder
    }
  }
  return undefined;
}

// Command-line settings win over anything in the repository's config.
const HARDEN = [
  "--no-pager",
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${devNull}`,
  "-c",
  "core.untrackedCache=false",
  "-c",
  "safe.bareRepository=explicit",
];

function gitEnv(root) {
  const env = {};
  // The user's own Git settings (line endings, ignore file) stay in effect.
  for (const name of [
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "XDG_CONFIG_HOME",
    "SystemRoot",
    "ProgramData",
    "TEMP",
    "TMP",
  ])
    if (process.env[name]) env[name] = process.env[name];
  return {
    ...env,
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CEILING_DIRECTORIES: path.dirname(root),
    // A partial clone may try to fetch a missing object. Allow no transport.
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "none",
  };
}

function run(git, args, { cwd, env, signal, deadline }) {
  return new Promise((resolve, reject) => {
    const cancelled = () => new HostError("cancelled", "call was cancelled");
    if (signal?.aborted) return reject(cancelled());
    const left = deadline - Date.now();
    if (left <= 0) return reject(new HostError("timeout", "git did not finish in time"));
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn(value);
    };
    const child = execFile(
      git,
      [...HARDEN, ...args],
      { cwd, env, shell: false, windowsHide: true, maxBuffer: MAX_OUTPUT, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) return settle(resolve, { stdout, cut: false });
        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return settle(resolve, { stdout, cut: true });
        // Git's own text can quote file contents and paths, so it is not passed on.
        settle(
          reject,
          new HostError(
            "transport_error",
            /not a git repository|must be run in a work tree/i.test(stderr)
              ? "the folder is not a Git repository"
              : "git could not read the repository",
          ),
        );
      },
    );
    const end = (error) => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(reject, error);
    };
    const onAbort = () => end(cancelled());
    const timer = setTimeout(
      () => end(new HostError("timeout", "git did not finish in time")),
      left,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin?.end();
  });
}

/** Overrides for every clean/process filter in the config; status would run them. */
function filterOverrides(names) {
  const drivers = new Set();
  for (const key of names) {
    const m = /^filter\.([\s\S]+)\.[^.]+$/i.exec(key);
    if (m) drivers.add(m[1]);
  }
  const args = [];
  for (const name of drivers) {
    if (!/^[\w .-]{1,100}$/.test(name) || drivers.size > 50)
      throw refused("the repository configures filters that cannot be switched off");
    for (const setting of ["clean=", "process=", "required=false"])
      args.push("-c", `filter.${name}.${setting}`);
  }
  return args;
}

function parse(stdout, maxEntries) {
  const result = {
    branch: null,
    upstream: null,
    ahead: null,
    behind: null,
    entries: [],
    truncated: false,
  };
  const lines = stdout.split("\0");
  lines.pop(); // text after the last terminator: empty, or a cut record
  for (const line of lines) {
    let m;
    if ((m = /^# branch\.head ([\s\S]*)$/.exec(line))) result.branch = m[1];
    else if ((m = /^# branch\.upstream ([\s\S]*)$/.exec(line))) result.upstream = m[1];
    else if ((m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line))) {
      result.ahead = Number(m[1]);
      result.behind = Number(m[2]);
    } else {
      let entry;
      if ((m = /^1 (\S\S) (?:\S+ ){6}([\s\S]+)$/.exec(line))) entry = { state: m[1], path: m[2] };
      else if ((m = /^u (\S\S) (?:\S+ ){8}([\s\S]+)$/.exec(line)))
        entry = { state: m[1], path: m[2] };
      else if ((m = /^\? ([\s\S]+)$/.exec(line))) entry = { state: "??", path: m[1] };
      if (!entry) continue;
      if (result.entries.length >= maxEntries) result.truncated = true;
      else result.entries.push(entry);
    }
  }
  return result;
}

/**
 * Branch and changed files of the repository in `root` (or `path` inside it).
 * `root` is the folder the user selected; only `path` may come from the model.
 */
export async function gitStatus({
  root,
  path: relative = "",
  signal,
  git,
  timeoutMs = 10000,
  maxEntries = MAX_ENTRIES,
} = {}) {
  if (signal?.aborted) throw new HostError("cancelled", "call was cancelled");
  const target = folder(root, relative);
  const exe = git ?? findGit({ root: target.root });
  if (!exe) throw new HostError("transport_error", "Git is not installed");
  const opts = { env: gitEnv(target.root), signal, deadline: Date.now() + timeoutMs };

  // Read-only plumbing first: where the repository really is, and which
  // filters it defines. Neither command runs anything from the config.
  const where = await run(
    exe,
    ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"],
    { ...opts, cwd: target.cwd },
  );
  const found = where.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
  let places = [];
  try {
    if (found.length === 3) places = found.map((p) => realpathSync(path.resolve(target.cwd, p)));
  } catch {
    // refused below
  }
  if (places.length !== 3 || !places.every((p) => inside(target.root, p)))
    throw refused("the repository is not entirely inside the selected folder");
  const cwd = places[0];
  const config = await run(exe, ["config", "--list", "--name-only", "-z"], { ...opts, cwd });
  if (config.cut) throw refused("the repository configuration is too large");
  const overrides = filterOverrides(config.stdout.split("\0"));

  const { stdout, cut } = await run(
    exe,
    [
      ...overrides,
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=normal",
      "--ignore-submodules=all",
      "--no-renames",
    ],
    { ...opts, cwd },
  );
  const status = parse(stdout, maxEntries);
  status.truncated ||= cut;
  return status;
}
