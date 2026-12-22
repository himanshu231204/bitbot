/**
 * The bar's requests about connectors. The renderer is untrusted: main checks
 * the sender and every argument, and asks the user in its own dialog before
 * anything is connected. Electron-free; main.ts passes in the dialogs.
 */

import { CHANNELS, type ConnectorResult, type ConnectorStatus } from "../../shared/ipc";
import type { ConfirmPrompt } from "../consent";
import type { ConnectorHooks } from "../session/worker-bridge";
import type { ConnectorService } from "./connector-service";

const IDS = ["gmail", "buffer", "git"] as const;
type Id = (typeof IDS)[number];
const isId = (value: unknown): value is Id => IDS.includes(value as Id);

/**
 * What the bridge may offer and call. Only a Gemini Live session uses
 * connectors: the demo and offline sessions say that nothing leaves this computer.
 */
export function connectorHooks(
  service: () => Pick<ConnectorService, "tools" | "call"> | null,
  gemini: () => boolean,
): ConnectorHooks {
  return {
    tools: () => (gemini() ? (service()?.tools() ?? []) : []),
    call: async (proposal, signal) =>
      (gemini() ? await service()?.call(proposal, signal) : undefined) ?? {
        ok: false,
        detail: "Connectors are not available in this session.",
      },
  };
}

export function connectorPrompt(id: Id): ConfirmPrompt {
  const goes = (what: string) =>
    `BitBot uses it only in a Gemini Live session, and ${what} it reads is sent to Google Gemini. `;
  if (id === "gmail")
    return {
      message: "Connect Gmail?",
      detail:
        "Your browser opens Google's sign-in. BitBot asks to read your mail and to write drafts and send. " +
        goes("the mail") +
        "BitBot shows you every draft and message in full first, and saves or sends nothing without your approval. " +
        "The sign-in is kept in this computer's secure storage. You can disconnect at any time.",
      buttons: ["Cancel", "Connect Gmail"],
    };
  if (id === "buffer")
    return {
      message: "Connect Buffer?",
      detail:
        "A Buffer key reaches every organization and channel its account can use. " +
        goes("the posts and channel names") +
        "BitBot shows you the account, channel, text and time of every post first, and creates nothing without your approval. " +
        "The key is kept in this computer's secure storage. You can disconnect at any time.",
      buttons: ["Cancel", "Connect Buffer"],
    };
  return {
    message: "Let BitBot read the Git status of a folder?",
    detail:
      "You choose the folder next. BitBot can list its branch and changed file names. It never changes anything and never reads file contents. " +
      goes("the list") +
      "This lasts until you turn it off or close BitBot.",
    buttons: ["Cancel", "Choose a folder"],
  };
}

export interface ConnectorIpcOptions<E> {
  ipcMain: {
    handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void;
  };
  fromBar: (event: E) => boolean;
  confirm: (prompt: ConfirmPrompt) => Promise<boolean>;
  pickFolder: () => Promise<string | null>;
  service: () => Promise<
    Pick<
      ConnectorService,
      "status" | "connectGmail" | "connectBuffer" | "disconnect" | "setGitFolder"
    >
  >;
}

export function registerConnectorIpc<E>(options: ConnectorIpcOptions<E>): void {
  const { ipcMain, fromBar } = options;
  const no = (reason: string): ConnectorResult => ({ ok: false, reason });
  ipcMain.handle(CHANNELS.connectorStatus, async (event): Promise<ConnectorStatus[]> =>
    fromBar(event) ? (await options.service()).status() : [],
  );
  ipcMain.handle(
    CHANNELS.connectConnector,
    async (event, id: unknown, input: unknown): Promise<ConnectorResult> => {
      if (!fromBar(event) || !isId(id)) return no("BitBot could not connect that.");
      const service = await options.service();
      if (!(await options.confirm(connectorPrompt(id)))) return no("Nothing was connected.");
      if (id === "gmail") return service.connectGmail(input);
      if (id === "buffer") return service.connectBuffer(input);
      const folder = await options.pickFolder();
      if (!folder) return no("No folder was chosen.");
      service.setGitFolder(folder);
      return { ok: true };
    },
  );
  ipcMain.handle(
    CHANNELS.disconnectConnector,
    async (event, id: unknown): Promise<ConnectorResult> => {
      if (!fromBar(event) || !isId(id)) return no("BitBot could not disconnect that.");
      const service = await options.service();
      if (id !== "git") return service.disconnect(id);
      service.setGitFolder(null);
      return { ok: true };
    },
  );
}
