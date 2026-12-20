// Main-side actions consent and the workspace folder picker (Task 6).
// Drives the exported startSession flow with faked dialogs and asserts on
// the actions outcome. Nothing is persisted beyond the session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { startSession } = require(join(app, "dist/main/main.js"));
const { actionsPrompt } = require(join(app, "dist/main/consent.js"));

function bar() {
  return {
    isDestroyed: () => false,
    webContents: { send: () => {} },
    once: () => {},
  };
}

function dialogWith(messageBoxResponse, openDialogResult) {
  const calls = { showMessageBox: 0, showOpenDialog: 0 };
  return {
    calls,
    showMessageBox: async () => {
      calls.showMessageBox++;
      return { response: messageBoxResponse };
    },
    showOpenDialog: async () => {
      calls.showOpenDialog++;
      return openDialogResult;
    },
  };
}

function deps(overrides = {}) {
  let consent = { screen: false, mic: false };
  const started = { mic: 0, bridge: 0 };
  return {
    bar: bar(),
    shareTarget: "local",
    gemini: false,
    smokeMic: false,
    loadContracts: async () => ({}),
    createBridge: () => ({
      bridge: { state: "idle" },
      shutdown: async () => {},
    }),
    handle: { current: null },
    consent: () => consent,
    setConsent: (value) => {
      consent = value;
    },
    setScreenPaused: () => {},
    invalidateScreenTools: () => {},
    beginMic: () => {
      started.mic++;
    },
    startBridge: () => {
      started.bridge++;
    },
    dialog: dialogWith(0, { canceled: true, filePaths: [] }),
    consentPrompt: () => null,
    actionsPrompt,
    ...overrides,
    started,
  };
}

test("actionsPrompt: every button maps to a choice and the cancel-equivalent is first", () => {
  const prompt = actionsPrompt();
  assert.equal(prompt.buttons.length, prompt.choices.length);
  assert.deepEqual(prompt.buttons, [
    "No actions",
    "Allow open apps only",
    "Allow actions and choose a folder",
  ]);
  assert.deepEqual(prompt.choices, [
    { screen: false, mic: false, actions: false },
    { screen: false, mic: false, actions: true, workspace: false },
    { screen: false, mic: false, actions: true, workspace: true },
  ]);
});

test("grant actions and choose a folder => actions on and workspace set", async () => {
  const d = deps({
    dialog: dialogWith(2, { canceled: false, filePaths: ["/Users/example/bitbot-workspace"] }),
  });
  const result = await startSession(d);
  assert.deepEqual(result, {
    actionsConsent: true,
    workspaceRoot: "/Users/example/bitbot-workspace",
  });
  assert.equal(d.started.mic, 1);
  assert.equal(d.started.bridge, 1);
});

test("grant actions but cancel the folder picker => actions stay on for open_app only", async () => {
  const d = deps({
    dialog: dialogWith(2, { canceled: true, filePaths: [] }),
  });
  const result = await startSession(d);
  assert.equal(result.actionsConsent, true);
  assert.equal(result.workspaceRoot, null);
});

test("no actions => both off and no folder picker is offered", async () => {
  const d = deps({
    dialog: dialogWith(0, { canceled: true, filePaths: [] }),
  });
  const result = await startSession(d);
  assert.equal(result.actionsConsent, false);
  assert.equal(result.workspaceRoot, null);
  assert.equal(d.dialog.calls.showOpenDialog, 0);
});

test("dismissing the consent dialog starts no session", async () => {
  const d = deps({
    dialog: dialogWith(-1, { canceled: true, filePaths: [] }),
  });
  const result = await startSession(d);
  assert.equal(result, null);
  assert.equal(d.started.mic, 0);
  assert.equal(d.started.bridge, 0);
});

test("a contract load failure starts no session and asks nothing", async () => {
  const d = deps({
    loadContracts: async () => {
      throw new Error("contracts missing");
    },
    dialog: dialogWith(0, { canceled: true, filePaths: [] }),
  });
  const result = await startSession(d);
  assert.equal(result, null);
  assert.equal(d.dialog.calls.showMessageBox, 0);
});

test("the mic/screen consent dialog runs before the actions dialog", async () => {
  const d = deps({
    consentPrompt: () => ({
      message: "Share all displays for this session?",
      detail: "BitBot sends images of every display to the local worker.",
      buttons: ["Cancel", "Share screen only", "Share screen and mic"],
      choices: [null, { screen: true, mic: false }, { screen: true, mic: true }],
    }),
    dialog: dialogWith(2, { canceled: false, filePaths: ["/Users/example/bitbot-workspace"] }),
  });
  const result = await startSession(d);
  assert.deepEqual(result, {
    actionsConsent: true,
    workspaceRoot: "/Users/example/bitbot-workspace",
  });
  // One dialog for mic/screen consent, then one for actions consent.
  assert.equal(d.dialog.calls.showMessageBox, 2);
});

test("without a mic/screen prompt only the actions dialog is shown", async () => {
  const d = deps({
    consentPrompt: () => null,
    dialog: dialogWith(2, { canceled: true, filePaths: [] }),
  });
  const result = await startSession(d);
  assert.equal(result.actionsConsent, true);
  assert.equal(result.workspaceRoot, null);
  assert.equal(d.dialog.calls.showMessageBox, 1);
});
