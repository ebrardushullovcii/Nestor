import {
  LiveInterviewKey,
  DesktopBrowserCommandSchema,
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  LiveAddNoteInputSchema,
  LiveMarkPartSchema,
  LiveSpeakerEditSchema,
  LiveAnswerActionSchema,
  LivePracticeSchema,
  LiveReflectionSchema,
  LiveAudioTestSchema,
  LiveMeetingTabActionSchema,
  LiveModelTaskSchema,
  LiveWindowChoiceSchema,
  LiveApplicationCaptureSchema,
  LiveAskInputSchema,
  LiveAnswerDraftSchema,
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
  JobIdSchema,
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
} from "./transcription/application-audio";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { isWorkspace } from "./event-broadcast";
import { readiness } from "./readiness";
import { testModel } from "./answering/test-model";
import { providerRoutes } from "./answering/provider-keys";
import { listInterviews, searchJobs } from "./job-context-port";
import { readSentApplication, refreshed } from "./sent-application";

type Handler = (
  host: LiveAssistantHost,
  input: unknown,
  event: IpcMainInvokeEvent,
) => unknown;

type Routed = Exclude<keyof typeof CHANNEL, "event" | "openRound">;
const HANDLERS: Record<Routed, Handler> = {
  readiness: (host) => readiness(host.core),
  practice: async (host, input) => {
    const p = LivePracticeSchema.parse(input);
    return host.core.practice(await refreshed(p, p.resume && p.jobId));
  },
  draftEmail: (host, input) =>
    host.core.draftEmail(NonEmptyStringSchema.parse(input)),
  markPart: (host, input) =>
    host.core.markPart(LiveMarkPartSchema.parse(input)),
  compactContext: (host) => host.core.compactContext(),
  editSpeaker: (host, input) =>
    host.core.editSpeaker(LiveSpeakerEditSchema.parse(input)),
  reflect: (host, input) =>
    host.core.reflect(LiveReflectionSchema.parse(input)),
  progress: (host) => host.core.progress(),
  answerAction: async (host, input) => {
    await host.core.answerAction(LiveAnswerActionSchema.parse(input));
  },
  attachMeetingWindow: (host, input) => {
    const { id, include } = LiveWindowChoiceSchema.parse(input);
    host.core.attachMeetingWindow(id, include);
  },
  meetingTab: (host, input, event) => {
    if (!isWorkspace(event.sender) && !host.popup.isLive(event.sender.id))
      throw new Error("Not allowed.");
    return host.meeting.tabAction(LiveMeetingTabActionSchema.parse(input));
  },
  listMeetingWindows: (host) => host.meeting.list(),
  selectMeetingWindow: (host, input) => {
    host.meeting.select(NonEmptyStringSchema.nullable().parse(input));
  },
  testModel: (host, input) =>
    testModel(
      LiveModelTaskSchema.parse(input),
      host.core.getState().settings.answer,
    ),
  ...providerRoutes,
  cancelAudioTest: (host) => host.audioTest.cancel(),
  testAudio: (host, input) =>
    host.audioTest.run(LiveAudioTestSchema.parse(input)),
  listAudioApplications: async (host, _input, event) =>
    host.meeting.suggestAudio(await audioApplications(event.sender)),
  captureApplication: (host, input, event) =>
    startApplication(
      host,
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
    const { brief, browsing } = host.core.getState();
    if (
      url !== browsing?.facts.url &&
      !browsing?.openings?.roles.some((role) => role.url === url) &&
      url !== brief?.facts.url &&
      !brief?.openings?.roles.some((role) => role.url === url)
    )
      throw new Error("This posting is no longer in the interview brief.");
    const command = DesktopBrowserCommandSchema.parse({ type: "open", url });
    await (await loadEmbeddedBrowser()).command(command);
  },
  installSpeechModel: (host) => host.installSpeechModel(),
  linkJob: async (host, input) => {
    const link = LiveLinkJobSchema.parse(input);
    return host.core.linkJob(await refreshed(link, link.jobId));
  },
  listInterviews: (host) => {
    const completed = host.core.completedRounds();
    return listInterviews().filter(
      (entry) => !completed.has(LiveInterviewKey(entry)),
    );
  },
  searchJobs: (_host, input) => searchJobs(LiveJobSearchSchema.parse(input)),
  sentApplication: (_host, input) =>
    readSentApplication(JobIdSchema.parse(input)),
  summarize: (host, input) =>
    host.core.summarize(NonEmptyStringSchema.parse(input)),
  getState: (host) => ({
    ...host.core.getState(),
    meeting: host.meeting.state(),
    meetingOptions: host.meeting.choices(),
    layerHidden: host.popup.hidden(),
  }),
  subscribe: (host, _input, event) => host.broadcast.add(event.sender),
  updateSettings: async (host, input) => {
    const patch = LiveAssistantSettingsPatchSchema.parse(input ?? {});
    if (patch.questions?.recoverOverlap) await host.installOverlap();
    return host.core.updateSettings(patch);
  },
  startSession: async (host, input) => {
    const start = LiveStartSessionInputSchema.parse(input ?? {});
    return host.core.startSession(
      await refreshed(start, start.includeResume && start.jobId),
    );
  },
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
  updateDraft: (host, input) =>
    host.core.updateDraft(LiveAnswerDraftSchema.parse(input)),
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
