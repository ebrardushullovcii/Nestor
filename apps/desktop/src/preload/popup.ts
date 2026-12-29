import type {
  DesktopLiveAssistantBridge,
  LIVE_ASSISTANT_CHANNELS,
  LiveAssistantEvent,
  LivePopupLook,
} from "@nestor/contracts";
import { contextBridge, ipcRenderer } from "electron";
import { frameEvents } from "./popup-events";

// A sandboxed preload cannot require shared chunks. Check channel names at
// compile time so the popup doesn't have to load schemas or the desktop API.
const channel = {
  suggestionPicture: "live-assistant:suggestion-picture",
  addScreenshot: "live-assistant:add-screenshot",
  meetingTab: "live-assistant:meeting-tab",
  listMeetingWindows: "live-assistant:list-meeting-windows",
  selectMeetingWindow: "live-assistant:select-meeting-window",
  screenshotWholeTab: "live-assistant:screenshot-whole-tab",
  answerMeetingScreen: "live-assistant:answer-meeting-screen",
  openPrivacy: "live-assistant:open-privacy",
  readTurnImages: "live-assistant:read-turn-images",
  readFile: "live-assistant:read-file",
  setMacIcon: "live-assistant:set-mac-icon",
  popupView: "live-assistant:popup-view",
  subscribe: "live-assistant:subscribe",
  event: "live-assistant:event",
  getState: "live-assistant:get-state",
  voice: "live-assistant:voice",
  updateDraft: "live-assistant:update-draft",
  shareAttachments: "live-assistant:share-attachments",
  ask: "live-assistant:ask",
  markPart: "live-assistant:mark-part",
  compactContext: "live-assistant:compact-context",
  listModels: "live-assistant:list-models",
  chooseLocalModel: "live-assistant:choose-local-model",
  listProviders: "live-assistant:list-providers",
  connectProvider: "live-assistant:connect-provider",
  disconnectProvider: "live-assistant:disconnect-provider",
  openProviderKeyPage: "live-assistant:open-provider-key-page",
  editSpeaker: "live-assistant:edit-speaker",
  answerAction: "live-assistant:answer-action",
  prepare: "live-assistant:prepare",
  searchJobs: "live-assistant:search-jobs",
  jobPosting: "live-assistant:job-posting",
  linkJob: "live-assistant:link-job",
  setSources: "live-assistant:set-sources",
  listInterviews: "live-assistant:list-interviews",
  openPosting: "live-assistant:open-posting",
  pin: "live-assistant:pin",
  sendSuggestion: "live-assistant:send-suggestion",
  dismissSuggestion: "live-assistant:dismiss-suggestion",
  holdQuestion: "live-assistant:hold-question",
  stopAnswers: "live-assistant:stop-answers",
  runAction: "live-assistant:run-action",
  updateSettings: "live-assistant:update-settings",
  endSession: "live-assistant:end-session",
  retrySound: "live-assistant:retry-sound",
  installSpeechModel: "live-assistant:install-speech-model",
} satisfies Partial<typeof LIVE_ASSISTANT_CHANNELS>;

/** All the popup can call; windows/popup holds its screens to it. */
export type PopupBridge = Pick<
  DesktopLiveAssistantBridge,
  | Exclude<keyof typeof channel, "popupView" | "subscribe" | "event">
  | "onEvent"
  | "onPopupView"
  | "setPopupView"
>;

// Electron prefixes every refusal with the channel; people see the reason.
// Kept in step with live-assistant.ts, which this preload can't share.
async function invoke<T>(name: string, ...input: unknown[]) {
  try {
    return (await ipcRenderer.invoke(name, ...input)) as T;
  } catch (reason) {
    throw new Error(
      String(reason instanceof Error ? reason.message : reason).replace(
        /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/u,
        "",
      ),
    );
  }
}

// A shortcut can arrive at did-finish-load, before React subscribes.
const early: LiveAssistantEvent[] = [];
const buffer = (_event: unknown, event: LiveAssistantEvent) =>
  early.push(event);
ipcRenderer.on(channel.event, buffer);

const liveAssistant: PopupBridge = {
  suggestionPicture: (input) => invoke(channel.suggestionPicture, input),
  addScreenshot: () => invoke(channel.addScreenshot),
  meetingTab: (action) => invoke(channel.meetingTab, action),
  listMeetingWindows: () => invoke(channel.listMeetingWindows),
  selectMeetingWindow: (token) => invoke(channel.selectMeetingWindow, token),
  screenshotWholeTab: (question) =>
    invoke(channel.screenshotWholeTab, question),
  answerMeetingScreen: () => invoke(channel.answerMeetingScreen),
  openPrivacy: (page) => invoke(channel.openPrivacy, page),
  readTurnImages: (turnId) => invoke(channel.readTurnImages, turnId),
  readFile: (input) => invoke(channel.readFile, input),
  getState: () => invoke(channel.getState),
  voice: (input) => invoke(channel.voice, input),
  updateDraft: (input) => invoke(channel.updateDraft, input),
  shareAttachments: (input) => invoke(channel.shareAttachments, input),
  ask: (input) => invoke(channel.ask, input),
  markPart: (input) => invoke(channel.markPart, input),
  compactContext: () => invoke(channel.compactContext),
  listModels: () => invoke(channel.listModels),
  chooseLocalModel: (input) => invoke(channel.chooseLocalModel, input),
  listProviders: () => invoke(channel.listProviders),
  connectProvider: (input) => invoke(channel.connectProvider, input),
  disconnectProvider: (id) => invoke(channel.disconnectProvider, id),
  openProviderKeyPage: (id) => invoke(channel.openProviderKeyPage, id),
  editSpeaker: (input) => invoke(channel.editSpeaker, input),
  answerAction: (input) => invoke(channel.answerAction, input),
  prepare: (input) => invoke(channel.prepare, input),
  searchJobs: (input) => invoke(channel.searchJobs, input),
  jobPosting: (jobId) => invoke(channel.jobPosting, jobId),
  linkJob: (input) => invoke(channel.linkJob, input),
  setSources: (input) => invoke(channel.setSources, input),
  listInterviews: () => invoke(channel.listInterviews),
  openPosting: (url) => invoke(channel.openPosting, url),
  pin: (input) => invoke(channel.pin, input),
  sendSuggestion: (input) => invoke(channel.sendSuggestion, input),
  dismissSuggestion: (id) => invoke(channel.dismissSuggestion, id),
  holdQuestion: () => invoke(channel.holdQuestion),
  stopAnswers: () => invoke(channel.stopAnswers),
  runAction: (action) => invoke(channel.runAction, action),
  updateSettings: (patch) => invoke(channel.updateSettings, patch),
  endSession: (input) => invoke(channel.endSession, input),
  retrySound: (speaker) => invoke(channel.retrySound, speaker),
  installSpeechModel: () => invoke(channel.installSpeechModel),
  setMacIcon: (input) => invoke(channel.setMacIcon, input),
  setPopupView: (command) => invoke(channel.popupView, command),
  onPopupView(listener) {
    const receive = (_event: unknown, look: LivePopupLook) => listener(look);
    ipcRenderer.on(channel.popupView, receive);
    return () => ipcRenderer.removeListener(channel.popupView, receive);
  },
  onEvent(listener) {
    const events = frameEvents(listener);
    const receive = (_event: unknown, event: LiveAssistantEvent) =>
      events.push(event);
    ipcRenderer.removeListener(channel.event, buffer);
    ipcRenderer.on(channel.event, receive);
    for (const event of early.splice(0)) events.push(event);
    void invoke(channel.subscribe).catch(() => undefined);
    return () => {
      ipcRenderer.removeListener(channel.event, receive);
      events.cancel();
    };
  },
};

contextBridge.exposeInMainWorld("nestor", { liveAssistant });
