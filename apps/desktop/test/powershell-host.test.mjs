// How main starts its fixed PowerShell helpers (screen reader and click host).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  powershellArgs,
  powershellEnv,
  powershellExecutable,
} from "../dist/main/actions/powershell-host.js";

const machine = {
  SystemRoot: "C:\\Windows",
  SystemDrive: "C:",
  TEMP: "C:\\Users\\a\\AppData\\Local\\Temp",
  TMP: "C:\\Users\\a\\AppData\\Local\\Temp",
  USERPROFILE: "C:\\Users\\a",
  APPDATA: "C:\\Users\\a\\AppData\\Roaming",
  LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
  ProgramData: "C:\\ProgramData",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  PROCESSOR_ARCHITECTURE: "AMD64",
  PSModulePath:
    "C:\\Users\\a\\Documents\\PowerShell\\Modules;C:\\Program Files\\PowerShell\\7\\Modules",
  GEMINI_API_KEY: "secret-gemini",
  NVIDIA_API_KEY: "secret-nvidia",
  BITBOT_TOKEN: "secret-bitbot",
  Path: "C:\\evil;C:\\Windows\\System32",
};

test("the helper environment keeps only standard Windows locations", () => {
  const env = powershellEnv(machine);
  assert.deepEqual(env, {
    SystemRoot: "C:\\Windows",
    WINDIR: "C:\\Windows",
    SystemDrive: "C:",
    TEMP: "C:\\Users\\a\\AppData\\Local\\Temp",
    TMP: "C:\\Users\\a\\AppData\\Local\\Temp",
    USERPROFILE: "C:\\Users\\a",
    APPDATA: "C:\\Users\\a\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
    ProgramData: "C:\\ProgramData",
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    PROCESSOR_ARCHITECTURE: "AMD64",
    Path: "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
    PSModulePath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
  });
});

test("no provider key or inherited module path reaches a helper", () => {
  const values = Object.values(powershellEnv(machine)).join("|");
  for (const secret of ["secret-gemini", "secret-nvidia", "secret-bitbot"]) {
    assert.equal(values.includes(secret), false, secret);
  }
  assert.equal(values.includes("PowerShell\\7"), false);
  assert.equal(values.includes("C:\\evil"), false);
});

test("standard identity and location variables pass, nothing else does", () => {
  const env = powershellEnv({
    SystemRoot: "C:\\Windows",
    COMPUTERNAME: "PC",
    USERNAME: "a",
    PSModuleAnalysisCachePath: "C:\\cache\\ModuleAnalysisCache",
    ComSpec: "C:\\Windows\\system32\\cmd.exe",
    OPENAI_API_KEY: "secret",
    HTTPS_PROXY: "http://proxy",
  });
  assert.equal(env.COMPUTERNAME, "PC");
  assert.equal(env.USERNAME, "a");
  assert.equal(env.PSModuleAnalysisCachePath, "C:\\cache\\ModuleAnalysisCache");
  assert.equal(env.ComSpec, "C:\\Windows\\system32\\cmd.exe");
  assert.equal("OPENAI_API_KEY" in env, false);
  assert.equal("HTTPS_PROXY" in env, false);
});

test("missing variables are left out, not passed as undefined", () => {
  const env = powershellEnv({ SystemRoot: "C:\\Windows" });
  assert.deepEqual(Object.keys(env).sort(), ["PSModulePath", "Path", "SystemRoot", "WINDIR"]);
});

test("the executable is the inbox Windows PowerShell under SystemRoot only", () => {
  assert.equal(
    powershellExecutable(machine),
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.equal(powershellExecutable({}), null);
  assert.equal(powershellExecutable({ SystemRoot: "Windows" }), null);
  assert.deepEqual(powershellEnv({}), null);
});

test("the command line is fixed and bypasses script policy for this process only", () => {
  assert.deepEqual(powershellArgs("C:\\app\\dist\\main\\uia-snapshot.ps1"), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-MTA",
    "-File",
    "C:\\app\\dist\\main\\uia-snapshot.ps1",
  ]);
});

test("both helpers load the providers that describe Win32 and Windows Forms controls", () => {
  for (const name of ["uia-snapshot.ps1", "uia-click.ps1"]) {
    const source = readFileSync(new URL(`../main/actions/${name}`, import.meta.url), "utf8");
    assert.match(source, /RegisterClientSideProviderAssembly/, name);
    assert.match(source, /UIAutomationClientsideProviders/, name);
  }
});

test("runPowerShellScript starts the inbox PowerShell with the fixed args and env and closes stdin", async () => {
  const { runPowerShellScript } = await import("../dist/main/actions/powershell-host.js");
  const calls = [];
  let stdinEnded = false;
  const exec = (file, args, options, callback) => {
    calls.push({ file, args, options });
    setImmediate(() => callback(null, '[{"name":"Notepad"}]'));
    return { stdin: { end: () => (stdinEnded = true) } };
  };
  const out = await runPowerShellScript("C:\\app\\app-shortcuts.ps1", { env: machine, exec });
  assert.equal(out, '[{"name":"Notepad"}]');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, powershellExecutable(machine));
  assert.deepEqual(calls[0].args, powershellArgs("C:\\app\\app-shortcuts.ps1"));
  assert.deepEqual(calls[0].options.env, powershellEnv(machine));
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.timeout, 5000);
  assert.equal(stdinEnded, true);
});

test("runPowerShellScript returns null without SystemRoot, on an error, or when aborted", async () => {
  const { runPowerShellScript } = await import("../dist/main/actions/powershell-host.js");
  let started = 0;
  const exec = (file, args, options, callback) => {
    started++;
    setImmediate(() => callback(new Error("boom"), ""));
    return { stdin: { end() {} } };
  };
  assert.equal(await runPowerShellScript("x.ps1", { env: { TEMP: "C:\\t" }, exec }), null);
  assert.equal(started, 0, "no SystemRoot starts nothing");
  assert.equal(await runPowerShellScript("x.ps1", { env: machine, exec }), null);
  const aborted = AbortSignal.abort();
  assert.equal(await runPowerShellScript("x.ps1", { env: machine, exec, signal: aborted }), null);
  assert.equal(started, 1, "an aborted call starts nothing");
});

test("every PowerShell host script is copied into the build and writes UTF-8", async () => {
  const { readdirSync, readFileSync, existsSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { join: joinPath } = await import("node:path");
  const app = fileURLToPath(new URL("..", import.meta.url));
  const source = joinPath(app, "main", "actions");
  const built = joinPath(app, "dist", "main", "actions");
  const scripts = readdirSync(source).filter((f) => f.endsWith(".ps1"));
  assert.ok(scripts.length >= 4, "expected the host scripts in main/actions");
  for (const script of scripts) {
    assert.ok(existsSync(joinPath(built, script)), `${script} is missing from dist/main/actions`);
    assert.match(
      readFileSync(joinPath(source, script), "utf8"),
      /\[Console\]::OutputEncoding\s*=\s*\[System\.Text\.UTF8Encoding\]::new\(\$false\)/,
      `${script} must set UTF-8 console output`,
    );
  }
});
