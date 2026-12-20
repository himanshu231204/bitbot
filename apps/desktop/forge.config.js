// Electron Forge: packaging and the Windows installer.
// `npm run make` on Windows produces the Squirrel installer in out/make.
const path = require("node:path");

const ICON = path.join(__dirname, "..", "..", "assets", "icons", "bitbot");

module.exports = {
  packagerConfig: {
    name: "BitBot",
    executableName: "bitbot",
    icon: ICON, // Packager adds .ico on Windows
    // External Windows PowerShell cannot read a virtual ASAR path, and SQLite
    // can only load the sqlite-vec library (vec0.dll) from a real file.
    asar: {
      unpack: "**/dist/main/actions/*.ps1",
      unpackDir: "**/node_modules/{sqlite-vec-*,robotjs}",
    },
    // Ship the compiled app only: no TypeScript sources, tests or docs.
    ignore: [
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
        // Squirrel writes this into the NuGet package; an empty value fails the build.
        authors: "BitBot contributors",
        setupIcon: `${ICON}.ico`,
      },
    },
    { name: "@electron-forge/maker-zip", platforms: ["win32", "darwin", "linux"] },
  ],
};
