/** The isolated overlay can acknowledge paint, but cannot request desktop operations. */
import { contextBridge, ipcRenderer } from "electron";
import type { PaintCommand } from "../main/overlay/pointer-types";

contextBridge.exposeInMainWorld("bitbotPointer", {
  onPaint(callback: (command: PaintCommand) => void) {
    if (typeof callback !== "function") return;
    ipcRenderer.on("pointer:paint", (_event, command: PaintCommand) => callback(command));
  },
  painted(commandId: string, generation: number) {
    if (typeof commandId === "string" && Number.isSafeInteger(generation)) {
      ipcRenderer.send("pointer:painted", commandId, generation);
    }
  },
});
