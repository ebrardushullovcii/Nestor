import type {
  DesktopLiveAssistantBridge,
  LIVE_ASSISTANT_CHANNELS,
  LiveAssistantEvent,
  LivePopupView,
} from "@nestor/contracts";
import { contextBridge, ipcRenderer } from "electron";
import { frameEvents } from "./popup-events";

// A sandboxed preload cannot require shared chunks. Check channel names at
// compile time so the popup doesn't have to load schemas or the desktop API.
const channel = {
  attachMeetingWindow: "live-assistant:attach-meeting-window",
  meetingTab: "live-assistant:meeting-tab",
  listMeetingWindows: "live-assistant:list-meeting-windows",
  selectMeetingWindow: "live-assistant:select-meeting-window",
  popupView: "live-assistant:popup-view",
  subscribe: "live-assistant:subscribe",
  event: "live-assistant:event",
  getState: "live-assistant:get-state",
  updateDraft: "live-assistant:update-draft",
  ask: "live-assistant:ask",
  markPart: "live-assistant:mark-part",
  compactContext: "live-assistant:compact-context",
  listModels: "live-assistant:list-models",
  listProviders: "live-assistant:list-providers",
  connectProvider: "live-assistant:connect-provider",
  disconnectProvider: "live-assistant:disconnect-provider",
  openProviderKeyPage: "live-assistant:open-provider-key-page",
  editSpeaker: "live-assistant:edit-speaker",
  answerAction: "live-assistant:answer-action",
  prepare: "live-assistant:prepare",
  openPosting: "live-assistant:open-posting",
  pin: "live-assistant:pin",
  sendSuggestion: "live-assistant:send-suggestion",
  dismissSuggestion: "live-assistant:dismiss-suggestion",
  runAction: "live-assistant:run-action",
  updateSettings: "live-assistant:update-settings",
  endSession: "live-assistant:end-session",
} satisfies Partial<typeof LIVE_ASSISTANT_CHANNELS>;

type PopupBridge = Pick<
  DesktopLiveAssistantBridge,
  | Exclude<keyof typeof channel, "popupView" | "subscribe" | "event">
  | "onEvent"
  | "onPopupView"
  | "setPopupView"
>;

const liveAssistant: PopupBridge = {
  attachMeetingWindow: (input) =>
    ipcRenderer.invoke(channel.attachMeetingWindow, input),
  meetingTab: (action) => ipcRenderer.invoke(channel.meetingTab, action),
  listMeetingWindows: () => ipcRenderer.invoke(channel.listMeetingWindows),
  selectMeetingWindow: (token) =>
    ipcRenderer.invoke(channel.selectMeetingWindow, token),
  getState: () => ipcRenderer.invoke(channel.getState),
  updateDraft: (input) => ipcRenderer.invoke(channel.updateDraft, input),
  ask: (input) => ipcRenderer.invoke(channel.ask, input),
  markPart: (input) => ipcRenderer.invoke(channel.markPart, input),
  compactContext: () => ipcRenderer.invoke(channel.compactContext),
  listModels: () => ipcRenderer.invoke(channel.listModels),
  listProviders: () => ipcRenderer.invoke(channel.listProviders),
  connectProvider: (input) =>
    ipcRenderer.invoke(channel.connectProvider, input),
  disconnectProvider: (id) =>
    ipcRenderer.invoke(channel.disconnectProvider, id),
  openProviderKeyPage: (id) =>
    ipcRenderer.invoke(channel.openProviderKeyPage, id),
  editSpeaker: (input) => ipcRenderer.invoke(channel.editSpeaker, input),
  answerAction: (input) => ipcRenderer.invoke(channel.answerAction, input),
  prepare: (input) => ipcRenderer.invoke(channel.prepare, input),
  openPosting: (url) => ipcRenderer.invoke(channel.openPosting, url),
  pin: (input) => ipcRenderer.invoke(channel.pin, input),
  sendSuggestion: (input) => ipcRenderer.invoke(channel.sendSuggestion, input),
  dismissSuggestion: (id) => ipcRenderer.invoke(channel.dismissSuggestion, id),
  runAction: (action) => ipcRenderer.invoke(channel.runAction, action),
  updateSettings: (patch) => ipcRenderer.invoke(channel.updateSettings, patch),
  endSession: (input) => ipcRenderer.invoke(channel.endSession, input),
  setPopupView: (command) => ipcRenderer.invoke(channel.popupView, command),
  onPopupView(listener) {
    const receive = (_event: unknown, view: LivePopupView) => listener(view);
    ipcRenderer.on(channel.popupView, receive);
    return () => ipcRenderer.removeListener(channel.popupView, receive);
  },
  onEvent(listener) {
    const events = frameEvents(listener);
    const receive = (_event: unknown, event: LiveAssistantEvent) =>
      events.push(event);
    ipcRenderer.on(channel.event, receive);
    void ipcRenderer.invoke(channel.subscribe).catch(() => undefined);
    return () => {
      ipcRenderer.removeListener(channel.event, receive);
      events.cancel();
    };
  },
};

contextBridge.exposeInMainWorld("nestor", { liveAssistant });
