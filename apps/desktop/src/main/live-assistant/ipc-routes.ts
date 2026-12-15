import {
  DesktopBrowserCommandSchema,
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  LiveAddNoteInputSchema,
  LiveAudioTestSchema,
  LiveModelTaskSchema,
  LiveApplicationCaptureSchema,
  LiveAskInputSchema,
  LiveAssistantSettingsPatchSchema,
  LiveAudioChunkInputSchema,
  LiveEndSessionSchema,
  LiveExportInputSchema,
  LiveHotkeyActionSchema,
  LiveHistoryQuerySchema,
  LiveReviewRequestSchema,
  LiveJobSearchSchema,
  LiveLinkJobSchema,
  LivePrepareSchema,
  LivePinSchema,
  LivePopupCommandSchema,
  LiveSendSuggestionInputSchema,
  LiveStartSessionInputSchema,
  NonEmptyStringSchema,
} from "@nestor/contracts";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  getLiveAssistantHost,
  type LiveAssistantHost,
} from "./live-assistant-host";

import {
  audioApplications,
  startApplication,
  stopApplication,
} from "./application-audio";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { testModel } from "./test-model";
import { listInterviews, searchJobs } from "./job-context-port";

type Handler = (
  host: LiveAssistantHost,
  input: unknown,
  event: IpcMainInvokeEvent,
) => unknown;

const HANDLERS: Record<Exclude<keyof typeof CHANNEL, "event">, Handler> = {
  testModel: (host, input) =>
    testModel(
      LiveModelTaskSchema.parse(input),
      host.core.getState().settings.answer,
    ),
  cancelAudioTest: (host) => host.audioTest.cancel(),
  testAudio: (host, input) =>
    host.audioTest.run(LiveAudioTestSchema.parse(input)),
  listAudioApplications: (_host, _input, event) =>
    audioApplications(event.sender),
  captureApplication: (host, input, event) =>
    startApplication(
      host.core,
      event.sender,
      LiveApplicationCaptureSchema.parse(input),
    ),
  stopApplication: (_host, input, event) =>
    stopApplication(event.sender, NonEmptyStringSchema.parse(input)),
  popupView: (host, input, event) =>
    host.popup.command(event.sender.id, LivePopupCommandSchema.parse(input)),
  pauseForSwitch: (host, input) => {
    const id = NonEmptyStringSchema.parse(input);
    const { session } = host.core.getState();
    if (!session) return;
    if (session.id !== id) throw new Error("The call changed.");
    if (session.status === "active") host.core.togglePause();
  },
  pin: (host, input) => host.popup.pin(LivePinSchema.parse(input)),
  readPins: (host, _input, event) => host.popup.readPins(event.sender.id),
  prepare: (host, input) => host.core.prepare(LivePrepareSchema.parse(input)),
  // A popup can follow links from the current brief without receiving browser controls.
  openPosting: async (host, input) => {
    const url = NonEmptyStringSchema.parse(input);
    const { brief } = host.core.getState();
    if (
      url !== brief?.facts.url &&
      !brief?.openings?.roles.some((role) => role.url === url)
    )
      throw new Error("This posting is no longer in the interview brief.");
    const command = DesktopBrowserCommandSchema.parse({ type: "open", url });
    await (await loadEmbeddedBrowser()).command(command);
  },
  enableStreaming: (host) => host.enableStreaming(),
  linkJob: (host, input) => host.core.linkJob(LiveLinkJobSchema.parse(input)),
  listInterviews,
  searchJobs: (_host, input) => searchJobs(LiveJobSearchSchema.parse(input)),
  summarize: (host, input) =>
    host.core.summarize(NonEmptyStringSchema.parse(input)),
  getState: (host) => ({
    ...host.core.getState(),
    layerHidden: host.popup.hidden(),
  }),
  subscribe: (host, _input, event) => host.broadcast.add(event.sender),
  updateSettings: (host, input) =>
    host.core.updateSettings(
      LiveAssistantSettingsPatchSchema.parse(input ?? {}),
    ),
  startSession: (host, input) =>
    host.core.startSession(LiveStartSessionInputSchema.parse(input ?? {})),
  finishCapture: (host, input, event) =>
    host.broadcast.captureFinished(
      event.sender,
      NonEmptyStringSchema.parse(input),
    ),
  endSession: (host, input) => {
    const { sessionId, closePins } = LiveEndSessionSchema.parse(input);
    return host.endSession(sessionId, closePins);
  },
  runAction: (host, input) =>
    host.runAction(LiveHotkeyActionSchema.parse(input)),
  ask: async (host, input) => {
    await host.core.ask(LiveAskInputSchema.parse(input));
  },
  sendAudio: (host, input) =>
    host.core.receiveAudio(LiveAudioChunkInputSchema.parse(input)),
  sendSuggestion: async (host, input) => {
    await host.core.sendSuggestion(LiveSendSuggestionInputSchema.parse(input));
  },
  dismissSuggestion: (host, input) =>
    host.core.dismissSuggestion(NonEmptyStringSchema.parse(input)),
  listSessions: (host, input) =>
    host.core.listSessions(LiveHistoryQuerySchema.optional().parse(input)),
  getSession: (host, input) => {
    const { sessionId, page } = LiveReviewRequestSchema.parse(input);
    return host.core.getSession(sessionId, page);
  },
  addNote: (host, input) => {
    host.core.addNote(LiveAddNoteInputSchema.parse(input));
  },
  deleteSession: (host, input) =>
    host.core.deleteSession(NonEmptyStringSchema.parse(input)),
  exportSession: (host, input) =>
    host.core.exportSession(LiveExportInputSchema.parse(input)),
};

/** Every Live Assistant channel; the core is opened by the first call. */
export function registerLiveAssistantRoutes(
  ipcMain: IpcMain,
  currentDir: string,
): void {
  for (const [name, handle] of Object.entries(HANDLERS)) {
    ipcMain.handle(
      CHANNEL[name as keyof typeof HANDLERS],
      (event, input: unknown) => {
        if (event.senderFrame !== event.sender.mainFrame)
          throw new Error("Not allowed.");
        return handle(getLiveAssistantHost(currentDir), input, event);
      },
    );
  }
}
