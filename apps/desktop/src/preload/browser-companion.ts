import { ipcRenderer } from "electron";
import type {
  BrowserCompanionBridge,
  CompanionStatus,
  CompanionLaunchResult,
  CompanionTestConnectionResult,
} from "@nestor/contracts";

export const companionBridge: BrowserCompanionBridge = {
  getStatus: () =>
    ipcRenderer.invoke(
      "browser-companion:get-status",
    ) as Promise<CompanionStatus>,
  startPairing: (input) =>
    ipcRenderer.invoke(
      "browser-companion:start-pairing",
      input,
    ) as Promise<CompanionStatus>,
  cancelPairing: () =>
    ipcRenderer.invoke(
      "browser-companion:cancel-pairing",
    ) as Promise<CompanionStatus>,
  launchProfile: (input) =>
    ipcRenderer.invoke(
      "browser-companion:launch-profile",
      input,
    ) as Promise<CompanionLaunchResult>,
  pinBrowser: (input) =>
    ipcRenderer.invoke(
      "browser-companion:pin-browser",
      input,
    ) as Promise<CompanionStatus>,
  unpairBrowser: (input) =>
    ipcRenderer.invoke(
      "browser-companion:unpair-browser",
      input,
    ) as Promise<CompanionStatus>,
  testConnection: (input) =>
    ipcRenderer.invoke(
      "browser-companion:test-connection",
      input,
    ) as Promise<CompanionTestConnectionResult>,
  revealExtensionFolder: () =>
    ipcRenderer.invoke(
      "browser-companion:reveal-extension-folder",
    ) as Promise<CompanionLaunchResult>,
  onStatusChanged: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: CompanionStatus,
    ) => listener(status);
    ipcRenderer.on("browser-companion:status-changed", handler);
    return () => ipcRenderer.off("browser-companion:status-changed", handler);
  },
};
