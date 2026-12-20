// How main starts its fixed PowerShell helpers (screen reader and click host).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  powershellArgs,
  powershellEnv,
  powershellExecutable,
} from "../dist/main/powershell-host.js";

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
    const source = readFileSync(new URL(`../main/${name}`, import.meta.url), "utf8");
    assert.match(source, /RegisterClientSideProviderAssembly/, name);
    assert.match(source, /UIAutomationClientsideProviders/, name);
  }
});
