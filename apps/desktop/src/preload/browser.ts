import { ipcRenderer } from "electron";
import { companionBridge } from "./browser-companion";
import type {
  AddBrowserJobResult,
  BrowserPasswordsList,
  BrowserPasswordImportResult,
  DesktopBrowserBridge,
  DesktopBrowserImportResult,
  DesktopBrowserImportSources,
  DesktopBrowserSnapshot,
  DesktopBrowserState,
  SiteIcons,
} from "@nestor/contracts";

// Main checks every input and result against its schema; the bridge passes
// them through, so the preload builds no schema when the window opens.
export const browserBridge: DesktopBrowserBridge = {
  companion: companionBridge,
  passwords: {
    list: (input) =>
      ipcRenderer.invoke(
        "browser-passwords:list",
        input,
      ) as Promise<BrowserPasswordsList>,
    save: async (input) => {
      await ipcRenderer.invoke("browser-passwords:save", input);
    },
    dismiss: async (input) => {
      await ipcRenderer.invoke("browser-passwords:dismiss", input);
    },
    autofill: async (input) => {
      await ipcRenderer.invoke("browser-passwords:autofill", input);
    },
    delete: async (input) => {
      await ipcRenderer.invoke("browser-passwords:delete", input);
    },
    importCsv: () =>
      ipcRenderer.invoke(
        "browser-passwords:import-csv",
      ) as Promise<BrowserPasswordImportResult>,
    importFromBrowser: (input) =>
      ipcRenderer.invoke(
        "browser-passwords:import-browser",
        input,
      ) as Promise<BrowserPasswordImportResult>,
  },
  siteIcons: {
    get: (input) =>
      ipcRenderer.invoke("browser:site-icons", input) as Promise<SiteIcons>,
    onChanged: (listener) => {
      const handler = () => listener();
      ipcRenderer.on("browser:site-icons-changed", handler);
      return () => ipcRenderer.off("browser:site-icons-changed", handler);
    },
  },
  addCurrentJob: (input) =>
    ipcRenderer.invoke(
      "browser:add-job",
      input,
    ) as Promise<AddBrowserJobResult>,
  getState: () =>
    ipcRenderer.invoke("browser:get-state") as Promise<DesktopBrowserState>,
  command: (command) =>
    ipcRenderer.invoke(
      "browser:command",
      command,
    ) as Promise<DesktopBrowserState>,
  setViewport: async (viewport) => {
    await ipcRenderer.invoke("browser:set-viewport", viewport);
  },
  captureActivePage: () =>
    ipcRenderer.invoke(
      "browser:capture-page",
    ) as Promise<DesktopBrowserSnapshot>,
  listImportSources: () =>
    ipcRenderer.invoke(
      "browser:list-import-sources",
    ) as Promise<DesktopBrowserImportSources>,
  importFromBrowser: (input) =>
    ipcRenderer.invoke(
      "browser:import-from-browser",
      input,
    ) as Promise<DesktopBrowserImportResult>,
  onStateChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) =>
      listener(state as DesktopBrowserState);
    ipcRenderer.on("browser:state-changed", handler);
    return () => ipcRenderer.off("browser:state-changed", handler);
  },
  onFocusAddress: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("browser:focus-address", handler);
    return () => ipcRenderer.off("browser:focus-address", handler);
  },
};
