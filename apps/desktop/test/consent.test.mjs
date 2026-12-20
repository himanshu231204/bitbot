// Main-side actions consent and the workspace folder picker (#31), driven
// with faked dialogs. Nothing is persisted beyond the session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askActions } from "../dist/main/actions/actions-consent.js";
import { actionsPrompt, desktopClickPrompt } from "../dist/main/consent.js";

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
  const dialog = dialogWith(2, { canceled: false, filePaths: ["/Users/example/bitbot-workspace"] });
  assert.deepEqual(await askActions(actionsPrompt(), dialog), {
    actionsConsent: true,
    workspaceRoot: "/Users/example/bitbot-workspace",
  });
});

test("open apps only => actions on, no workspace and no folder picker", async () => {
  const dialog = dialogWith(1, { canceled: false, filePaths: ["/x"] });
  assert.deepEqual(await askActions(actionsPrompt(), dialog), {
    actionsConsent: true,
    workspaceRoot: null,
  });
  assert.equal(dialog.calls.showOpenDialog, 0);
});

test("grant actions but cancel the folder picker => no actions at all", async () => {
  const dialog = dialogWith(2, { canceled: true, filePaths: [] });
  assert.deepEqual(await askActions(actionsPrompt(), dialog), {
    actionsConsent: false,
    workspaceRoot: null,
  });
});

test("an empty folder choice counts as a cancel", async () => {
  const dialog = dialogWith(2, { canceled: false, filePaths: [] });
  assert.deepEqual(await askActions(actionsPrompt(), dialog), {
    actionsConsent: false,
    workspaceRoot: null,
  });
});

test("no actions => both off and no folder picker is offered", async () => {
  const dialog = dialogWith(0, { canceled: true, filePaths: [] });
  assert.deepEqual(await askActions(actionsPrompt(), dialog), {
    actionsConsent: false,
    workspaceRoot: null,
  });
  assert.equal(dialog.calls.showOpenDialog, 0);
});

test("a response with no matching choice starts no session", async () => {
  const dialog = dialogWith(-1, { canceled: true, filePaths: [] });
  assert.equal(await askActions(actionsPrompt(), dialog), null);
});

test("explicit native input opt-in names typing, scrolling and navigation", () => {
  const prompt = desktopClickPrompt();
  assert.match(prompt.detail, /typ/i);
  assert.match(prompt.detail, /scroll/i);
  assert.match(prompt.detail, /navigation/i);
  // Shift+Tab is allowed, so the limit is on unrestricted shortcuts, not every shortcut.
  assert.match(prompt.detail, /cannot press Enter or use unrestricted shortcuts/);
  assert.match(prompt.buttons[0], /off/i);
});
