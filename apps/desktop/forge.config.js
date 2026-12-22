// Electron Forge: packaging and the Windows installer.
// `npm run make` on Windows produces the Squirrel installer in out/make.
const path = require("node:path");

const { execFileSync } = require("node:child_process");
const { cpSync } = require("node:fs");

const { windowsSignOptions } = require("./scripts/signing.cjs");

const ROOT = path.resolve(__dirname, "../..");
const worker = path.join(ROOT, "build", "bitbot-worker");

// npm hoists workspace dependencies outside the app directory that Forge copies.
// Stage the installed production tree, including the local contracts workspace.
function copyDependencies(buildPath) {
  const listing = execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "ls",
      "--workspace=@bitbot/desktop",
      "--omit=dev",
      "--all",
      "--parseable",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  for (const source of listing.trim().split(/\r?\n/)) {
    const relative = path.relative(
      source.startsWith(__dirname + path.sep) ? __dirname : ROOT,
      source,
    );
    if (!relative.startsWith("node_modules" + path.sep)) continue;
    if (relative === path.join("node_modules", "@bitbot", "desktop")) continue;
    // Nested packages are already included with their parent.
    if (relative.split(path.sep).slice(1).includes("node_modules")) continue;
    cpSync(source, path.join(buildPath, relative), { recursive: true, dereference: true });
  }
}

const ICON = path.join(__dirname, "..", "..", "assets", "icons", "bitbot");

// Set only by a release build with signing configured (docs/signing.md).
// Packager signs the app and the bundled worker before Squirrel packs them;
// Squirrel signs what it adds (Update.exe, the launch stub) and Setup.exe.
const windowsSign = windowsSignOptions(process.env);

module.exports = {
  hooks: {
    prePackage: async (_config, platform, arch) => {
      if (platform !== "win32") return;
      if (arch !== "x64" || process.platform !== "win32") {
        throw new Error("Build the Windows installer on Windows for x64.");
      }
      execFileSync(process.env.BITBOT_PYTHON || "python", ["workers/agent/build_windows.py"], {
        cwd: ROOT,
        stdio: "inherit",
      });
    },
    packageAfterCopy: async (_config, buildPath) => copyDependencies(buildPath),
  },
  packagerConfig: {
    // The workspace-aware production copy above replaces Forge's app-local prune.
    prune: false,
    extraResource: process.platform === "win32" ? [worker] : [],
    name: "BitBot",
    executableName: "bitbot",
    ...(windowsSign && { windowsSign }),
    icon: ICON, // Packager adds .ico on Windows
    // External Windows PowerShell cannot read a virtual ASAR path, and SQLite
    // can only load the sqlite-vec library (vec0.dll) from a real file.
    asar: {
      unpack: "**/dist/main/actions/*.ps1",
      unpackDir: "**/node_modules/{sqlite-vec-*,robotjs}",
    },
    // Ship the compiled app only: no TypeScript sources, tests or docs.
    ignore: [
      /^\/(out|node_modules)(\/|$)/,
      /^\/(main|preload|renderer|overlay|shared|scripts|test)\//,
      /\.map$/,
      /^\/tsconfig\.json$/,
      /README\.md$/,
    ],
  },
  makers: [
    {
      name: "@electron-forge/maker-squirrel",
      platforms: ["win32"],
      config: {
        name: "bitbot",
        setupExe: "BitBot Setup.exe",
        // Squirrel writes this into the NuGet package; an empty value fails the build.
        authors: "BitBot contributors",
        setupIcon: `${ICON}.ico`,
        ...(windowsSign && { windowsSign }),
      },
    },
    { name: "@electron-forge/maker-zip", platforms: ["win32", "darwin", "linux"] },
  ],
};
