/**
 * The separate, default-off actions consent (#31), asked once a session is
 * starting: whether BitBot may open apps and, with a folder the user picks,
 * edit files there. Nothing is remembered after the session ends.
 *
 * Kept apart from main.ts so the flow can be driven with faked dialogs.
 */

import type { ConsentPrompt } from "../consent";

export interface ActionsGrant {
  actionsConsent: boolean;
  workspaceRoot: string | null;
}

export interface ActionsDialog {
  showMessageBox(options: {
    type: "question";
    message: string;
    detail: string;
    buttons: string[];
    defaultId: number;
    cancelId: number;
  }): Promise<{ response: number }>;
  showOpenDialog(options: {
    properties: ("openDirectory" | "createDirectory")[];
  }): Promise<{ filePaths: string[]; canceled: boolean }>;
}

/** The grant for the session, or null when the user dismissed the dialog. */
export async function askActions(
  prompt: ConsentPrompt,
  dialog: ActionsDialog,
): Promise<ActionsGrant | null> {
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: prompt.message,
    detail: prompt.detail,
    buttons: prompt.buttons,
    defaultId: 0,
    cancelId: 0,
  });
  const choice = prompt.choices[response];
  if (!choice) return null;
  if (!choice.actions) return { actionsConsent: false, workspaceRoot: null };
  if (!choice.workspace) return { actionsConsent: true, workspaceRoot: null };
  const { filePaths, canceled } = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"],
  });
  // Cancelling the picker takes back the whole choice: the user asked for
  // actions with a folder, so no folder means no actions, not apps only.
  const root = canceled ? null : (filePaths[0] ?? null);
  if (!root) return { actionsConsent: false, workspaceRoot: null };
  return { actionsConsent: true, workspaceRoot: root };
}
