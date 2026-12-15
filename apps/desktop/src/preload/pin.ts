import type {
  DesktopLiveAssistantBridge,
  LIVE_ASSISTANT_CHANNELS,
  LivePopupView,
} from "@nestor/contracts";
import { contextBridge, ipcRenderer } from "electron";

// Sandboxed preloads cannot require a shared JS chunk. Check these literals
// against the contract at compile time and load only Electron at runtime.
const channel = {
  readPin: "live-assistant:read-pin",
  popupView: "live-assistant:popup-view",
} satisfies Pick<typeof LIVE_ASSISTANT_CHANNELS, "readPin" | "popupView">;

const liveAssistant: Pick<
  DesktopLiveAssistantBridge,
  "readPin" | "setPopupView" | "onPopupView"
> = {
  readPin: () => ipcRenderer.invoke(channel.readPin),
  setPopupView: (command) => ipcRenderer.invoke(channel.popupView, command),
  onPopupView(listener) {
    const receive = (_event: unknown, view: LivePopupView) => listener(view);
    ipcRenderer.on(channel.popupView, receive);
    return () => ipcRenderer.removeListener(channel.popupView, receive);
  },
};

const controls: Pick<Window["nestor"]["window"], "close"> = {
  close: () => ipcRenderer.invoke("window:close"),
};
contextBridge.exposeInMainWorld("nestor", { liveAssistant, window: controls });
