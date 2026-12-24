import type {
  DesktopLiveAssistantBridge,
  LIVE_ASSISTANT_CHANNELS,
  LivePinChange,
  LivePopupView,
} from "@nestor/contracts";
import { contextBridge, ipcRenderer } from "electron";

// Sandboxed preloads cannot require a shared JS chunk. Check these literals
// against the contract at compile time and load only Electron at runtime.
const channel = {
  readPins: "live-assistant:read-pins",
  popupView: "live-assistant:popup-view",
} satisfies Pick<typeof LIVE_ASSISTANT_CHANNELS, "readPins" | "popupView">;

/** All a pinned answer's window can call; see windows/pin. */
export type PinBridge = Pick<
  DesktopLiveAssistantBridge,
  "readPins" | "onPinChange" | "setPopupView" | "onPopupView"
>;
export interface PinControls {
  close: () => Promise<{ ok: true }>;
}

const liveAssistant: PinBridge = {
  onPinChange(listener) {
    const receive = (_event: unknown, change: unknown) =>
      listener(change as LivePinChange);
    ipcRenderer.on(channel.readPins, receive);
    return () => ipcRenderer.removeListener(channel.readPins, receive);
  },
  readPins: () => ipcRenderer.invoke(channel.readPins),
  setPopupView: (command) => ipcRenderer.invoke(channel.popupView, command),
  onPopupView(listener) {
    const receive = (_event: unknown, view: LivePopupView) => listener(view);
    ipcRenderer.on(channel.popupView, receive);
    return () => ipcRenderer.removeListener(channel.popupView, receive);
  },
};

const controls: PinControls = {
  close: () => ipcRenderer.invoke("window:close"),
};
contextBridge.exposeInMainWorld("nestor", { liveAssistant, window: controls });
