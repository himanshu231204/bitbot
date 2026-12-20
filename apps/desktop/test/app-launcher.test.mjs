// AppLauncher allowlist parsing and launch verification (#31 Stage 3).
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { AppLauncher, parseAppShortcuts } from "../dist/main/actions/app-launcher.js";

const app = (name, target) => ({ name, targetPath: target });

const existing = (p) => p === "C:\\Windows\\System32\\notepad.exe";

function launcherWith(apps, spawnCalls, images, timeoutMs = 30) {
  const spawn = (_cmd, args, options) => {
    spawnCalls.push({ cmd: _cmd, args, options });
    return { pid: 1 };
  };
  let nextImage = 0;
  const foregroundImage = async () => images[Math.min(nextImage++, images.length - 1)] ?? null;
  return new AppLauncher({ listApps: async () => apps, spawn, foregroundImage, timeoutMs });
}

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.BITBOT_TEST_KEY;
});

// ---- parseAppShortcuts ----

test("parseAppShortcuts drops entries carrying arguments", () => {
  const input = [{ name: "WithArgs", targetPath: "C:\\x\\a.exe", arguments: "/x" }];
  assert.deepEqual(parseAppShortcuts(input, [], existing), []);
});

test("parseAppShortcuts drops non-.exe targets", () => {
  const input = [{ name: "NotExe", targetPath: "C:\\x\\a.lnk", arguments: "" }];
  assert.deepEqual(parseAppShortcuts(input, [], existing), []);
});

test("parseAppShortcuts drops targets that do not exist", () => {
  const input = [{ name: "Missing", targetPath: "C:\\x\\missing.exe", arguments: "" }];
  assert.deepEqual(parseAppShortcuts(input, [], existing), []);
});

test("parseAppShortcuts drops packaged entries with no plain target path", () => {
  const input = [{ name: "AppX", targetPath: "", arguments: "" }];
  assert.deepEqual(parseAppShortcuts(input, [], existing), []);
});

test("parseAppShortcuts keeps plain exe targets with empty arguments that exist", () => {
  const input = [
    { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe", arguments: "" },
  ];
  assert.deepEqual(parseAppShortcuts(input, [], existing), [
    { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" },
  ]);
});

test("parseAppShortcuts drops shells, script hosts, admin tools and uninstallers", () => {
  const all = () => true;
  const input = [
    { name: "Command Prompt", targetPath: "C:\\Windows\\System32\\cmd.exe", arguments: "" },
    {
      name: "Windows PowerShell",
      targetPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      arguments: "",
    },
    {
      name: "PowerShell 7",
      targetPath: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      arguments: "",
    },
    {
      name: "Terminal",
      targetPath: "C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
      arguments: "",
    },
    { name: "Registry Editor", targetPath: "C:\\Windows\\regedit.exe", arguments: "" },
    { name: "Script Host", targetPath: "C:\\Windows\\System32\\WScript.exe", arguments: "" },
    { name: "Ubuntu", targetPath: "C:\\Windows\\System32\\wsl.exe", arguments: "" },
    { name: "Uninstall Foo", targetPath: "C:\\Program Files\\Foo\\foo-helper.exe", arguments: "" },
    { name: "Foo", targetPath: "C:\\Program Files\\Foo\\unins000.exe", arguments: "" },
    {
      name: "Services",
      targetPath: "C:\\Windows\\System32\\services-viewer.exe",
      arguments: "",
      folder: "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools",
    },
    {
      name: "Disk tool",
      targetPath: "C:\\Tools\\disk.exe",
      arguments: "",
      folder: "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Windows Tools",
    },
    { name: "Paint", targetPath: "C:\\Windows\\System32\\mspaint.exe", arguments: "" },
  ];
  assert.deepEqual(parseAppShortcuts(input, [], all), [
    { name: "Paint", targetPath: "C:\\Windows\\System32\\mspaint.exe" },
  ]);
});

test("parseAppShortcuts appends builtins and dedups by target path", () => {
  const builtins = [app("Notepad", "C:\\Windows\\System32\\notepad.exe")];
  const input = [
    { name: "Notepad Copy", targetPath: "C:\\Windows\\System32\\notepad.exe", arguments: "" },
  ];
  assert.deepEqual(parseAppShortcuts(input, builtins, existing), [
    { name: "Notepad", targetPath: "C:\\Windows\\System32\\notepad.exe" },
  ]);
});

// ---- AppLauncher.resolve ----

test("resolve returns none for an unknown name and never spawns", async () => {
  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    ["notepad.exe"],
  );
  const resolution = await launcher.resolve("calc");
  assert.equal(resolution.kind, "none");
  assert.equal(spawnCalls.length, 0);
});

test("resolve returns ambiguous for multiple exact-name targets and never spawns", async () => {
  const spawnCalls = [];
  const apps = [app("Foo", "C:\\a\\foo.exe"), app("Foo", "C:\\b\\foo.exe")];
  const launcher = launcherWith(apps, spawnCalls, []);
  const resolution = await launcher.resolve("Foo");
  assert.equal(resolution.kind, "ambiguous");
  assert.equal(spawnCalls.length, 0);
});

test("resolve matches a unique prefix case-insensitively and never spawns", async () => {
  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    [],
  );
  const resolution = await launcher.resolve("NOTE");
  assert.equal(resolution.kind, "one");
  assert.equal(resolution.app.name, "Notepad");
  assert.equal(spawnCalls.length, 0);
});

// ---- AppLauncher.launch ----

test("launch spawns the resolved path with empty argv, target dir cwd, detached and cleaned env", async () => {
  process.env.GEMINI_API_KEY = "real-key";
  process.env.GOOGLE_API_KEY = "real-key";
  process.env.BITBOT_TEST_KEY = "secret";
  process.env.SystemRoot = "C:\\Windows";

  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    ["notepad.exe"],
  );
  const resolution = await launcher.resolve("Notepad");
  assert.equal(resolution.kind, "one");
  const result = await launcher.launch(resolution.app);
  assert.equal(result.verified, true);

  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, []);
  assert.equal(spawnCalls[0].options.detached, true);
  assert.equal(spawnCalls[0].options.windowsHide, false);
  assert.equal(spawnCalls[0].options.stdio, "ignore");
  assert.equal(spawnCalls[0].options.cwd, "C:\\Windows\\System32");

  const env = spawnCalls[0].options.env;
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.GEMINI_API_KEY, undefined);
  assert.equal(env.GOOGLE_API_KEY, undefined);
  for (const key of Object.keys(env)) {
    assert.equal(key.startsWith("BITBOT_"), false, `env key ${key} should have been stripped`);
  }
});

test("a launched app gets only standard Windows variables, never keys or proxy settings", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, {
    SystemRoot: "C:\\Windows",
    USERPROFILE: "C:\\Users\\a",
    APPDATA: "C:\\Users\\a\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
    Path: "C:\\Windows\\System32;C:\\Tools",
    NVIDIA_API_KEY: "secret-nvidia",
    OPENAI_API_KEY: "secret-openai",
    AWS_SECRET_ACCESS_KEY: "secret-aws",
    HTTPS_PROXY: "http://proxy:3128",
    NODE_OPTIONS: "--require evil.js",
  });
  try {
    const spawnCalls = [];
    const launcher = launcherWith(
      [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
      spawnCalls,
      ["notepad.exe"],
    );
    const { app: notepad } = await launcher.resolve("Notepad");
    await launcher.launch(notepad);
    const env = spawnCalls[0].options.env;
    for (const key of [
      "NVIDIA_API_KEY",
      "OPENAI_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "HTTPS_PROXY",
      "NODE_OPTIONS",
    ]) {
      assert.equal(env[key], undefined, `${key} must not reach the app`);
    }
    assert.equal(env.SystemRoot, "C:\\Windows");
    assert.equal(env.USERPROFILE, "C:\\Users\\a");
    assert.equal(env.APPDATA, "C:\\Users\\a\\AppData\\Roaming");
    assert.equal(env.LOCALAPPDATA, "C:\\Users\\a\\AppData\\Local");
    // Windows preserves the casing inherited from the parent process.
    assert.equal(env.Path ?? env.PATH, "C:\\Windows\\System32;C:\\Tools");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test("already-running singleton verifies with exactly one spawn", async () => {
  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    ["notepad.exe"],
  );
  const resolution = await launcher.resolve("Notepad");
  assert.equal(resolution.kind, "one");
  const result = await launcher.launch(resolution.app);
  assert.equal(result.verified, true);
  assert.equal(spawnCalls.length, 1);
});

test("foreground never matching returns verified false after one spawn", async () => {
  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    ["other.exe"],
  );
  const resolution = await launcher.resolve("Notepad");
  assert.equal(resolution.kind, "one");
  const result = await launcher.launch(resolution.app);
  assert.equal(result.verified, false);
  assert.equal(spawnCalls.length, 1);
});

test("11th launch in a session is refused over the per-session cap", async () => {
  const spawnCalls = [];
  const launcher = launcherWith(
    [app("Notepad", "C:\\Windows\\System32\\notepad.exe")],
    spawnCalls,
    ["notepad.exe"],
  );
  const { app: notepad } = await launcher.resolve("Notepad");
  assert.equal(notepad.name, "Notepad");

  for (let i = 0; i < 10; i++) {
    assert.equal((await launcher.launch(notepad)).verified, true);
  }
  assert.equal(spawnCalls.length, 10);

  const capped = await launcher.launch(notepad);
  assert.deepEqual(capped, { launched: false, verified: false }, "nothing ran");
  assert.equal(spawnCalls.length, 10);

  launcher.resetCount();
  assert.deepEqual(await launcher.launch(notepad), { launched: true, verified: true });
  assert.equal(spawnCalls.length, 11);
});

test("launch reports not launched when the process fails to start after spawn returns", async () => {
  const { EventEmitter } = await import("node:events");
  const launcher = new AppLauncher({
    listApps: async () => [],
    spawn: () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit("error", new Error("ENOENT")));
      return child;
    },
    foregroundImage: async () => "notepad.exe",
    timeoutMs: 30,
  });
  const result = await launcher.launch(app("Notepad", "C:\\Windows\\System32\\notepad.exe"));
  assert.deepEqual(result, { launched: false, verified: false });
});

test("parseAppShortcuts drops a shortcut whose working folder is not the target's folder", () => {
  const target = "C:\\Windows\\System32\\notepad.exe";
  const names = (workingDirectory) =>
    parseAppShortcuts(
      [{ name: "Notes", targetPath: target, arguments: "", workingDirectory }],
      [],
      existing,
    ).map((a) => a.name);
  assert.deepEqual(names("C:\\Reports"), []);
  assert.deepEqual(names("C:\\Windows\\System32\\"), ["Notes"]);
  assert.deepEqual(names("c:\\windows\\system32"), ["Notes"]);
  assert.deepEqual(names(""), ["Notes"]);
  assert.deepEqual(names(undefined), ["Notes"]);
});

test("parseAppShortcuts refuses shell launchers such as Git Bash", () => {
  const target = "C:\\Program Files\\Git\\git-bash.exe";
  const apps = parseAppShortcuts(
    [
      {
        name: "Git Bash",
        targetPath: target,
        arguments: "",
        folder: "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Git",
      },
    ],
    [],
    (p) => p === target,
  );
  assert.deepEqual(apps, []);
});

test("verification stops at its deadline even when a foreground probe hangs", async () => {
  const launcher = new AppLauncher({
    listApps: async () => [],
    spawn: () => ({ pid: 1 }),
    foregroundImage: () => new Promise(() => {}),
    timeoutMs: 50,
  });
  const started = Date.now();
  const result = await launcher.launch(app("Notepad", "C:\\Windows\\System32\\notepad.exe"));
  assert.deepEqual(result, { launched: true, verified: false });
  assert.ok(Date.now() - started < 1000, `verification took ${Date.now() - started} ms`);
});
