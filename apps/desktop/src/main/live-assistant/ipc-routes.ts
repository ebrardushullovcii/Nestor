import { plainFailure } from "@nestor/live-assistant";
import {
  DesktopBrowserCommandSchema,
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  LiveAddNoteInputSchema,
  LiveMarkPartSchema,
  LiveSpeakerEditSchema,
  LiveAnswerActionSchema,
  LivePracticeSchema,
  LiveFollowUpSchema,
  LiveModelTaskSchema,
  LiveVoiceCommandSchema,
  LiveAskInputSchema,
  LiveAnswerDraftSchema,
  LiveDraftAttachmentsSchema,
  LiveAssistantSettingsPatchSchema,
  LiveEndSessionSchema,
  LiveExportInputSchema,
  LiveFileInputSchema,
  LiveHotkeyActionSchema,
  LiveHistoryQuerySchema,
  LiveJobSearchSchema,
  LiveLinkJobSchema,
  LivePrepareSchema,
  LivePinSchema,
  LivePopupCommandSchema,
  LiveMacIconPatchSchema,
  LiveSendSuggestionInputSchema,
  LiveSourcesPatchSchema,
  LiveStartSessionInputSchema,
  JobIdSchema,
  NonEmptyStringSchema,
} from "@nestor/contracts";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  getLiveAssistantHost,
  type LiveAssistantHost,
} from "./live-assistant-host";

import { createPreferencesStore } from "@nestor/db/job-store";
import { getJobStore } from "../services/job-store";
import { macIcons } from "../setup/mac-icons";
import { togglePause } from "./call-commands";
import { soundRoutes } from "./transcription/sound-routes";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { explainInChat } from "./popup/popup-window";
import { meetingRoutes } from "./meeting/meeting-routes";
import { readFile } from "./pictures/read-file";
import { testModel } from "./models/test-model";
import { developerRoutes } from "./models/developer-routes";
import { pictureRoutes } from "./pictures/picture-routes";
import { onRefusalChange } from "./models/key-refusals";
import { providerRoutes } from "./models/provider-routes";
import { readPosting, searchJobs } from "./jobs/job-context-port";
import { roundRoutes } from "./jobs/round-routes";
import { openMeeting, readLink } from "./jobs/web-links";
import { readSentApplication, refreshed } from "./jobs/sent-application";

type Handler = (
  host: LiveAssistantHost,
  input: unknown,
  event: IpcMainInvokeEvent,
) => unknown;

type Routed = Exclude<keyof typeof CHANNEL, "event" | "openRound">;
const HANDLERS: Record<Routed, Handler> = {
  practice: async (host, input) => {
    const p = LivePracticeSchema.parse(input);
    return host.core.practice(await refreshed(p, p.resume && p.jobId));
  },
  draftEmail: (host, input) =>
    host.core.draftEmail(NonEmptyStringSchema.parse(input)),
  saveFollowUp: (host, input) =>
    host.core.saveFollowUp(LiveFollowUpSchema.parse(input)),
  overview: (host) => host.core.overview(),
  readLink: (_host, input) => readLink(input),
  readFile: (_host, input) => readFile(LiveFileInputSchema.parse(input)),
  markPart: (host, input) =>
    host.core.markPart(LiveMarkPartSchema.parse(input)),
  compactContext: (host) => host.core.compactContext(),
  editSpeaker: (host, input) =>
    host.core.editSpeaker(LiveSpeakerEditSchema.parse(input)),
  answerAction: async (host, input) => {
    await host.core.answerAction(LiveAnswerActionSchema.parse(input));
  },
  ...meetingRoutes,
  ...pictureRoutes,
  ...developerRoutes,
  testModel: (host, input) =>
    testModel(LiveModelTaskSchema.parse(input), host.core.getState().settings),
  ...providerRoutes,
  testHotkeys: (host) => host.testHotkeys(),
  cancelHotkeyTest: (host) => host.hotkeys.cancelTest(),
  checkHotkeys: (host) => host.armHotkeys(),
  ...soundRoutes,
  setMacIcon: (_host, input) => {
    if (process.platform !== "darwin") throw new Error("Mac only.");
    const fields = LiveMacIconPatchSchema.parse(input);
    createPreferencesStore(getJobStore()).settings.patch({ fields });
  },
  popupView: (host, input, event) =>
    explainInChat(host.popup, event.sender, () => {
      const command = LivePopupCommandSchema.parse(input);
      if (command === "typing") host.typing.ready(event.sender);
      else return host.popup.command(event.sender.id, command);
    }),
  pauseForSwitch: (host, input) => {
    const id = NonEmptyStringSchema.parse(input);
    const { session } = host.core.getState();
    if (!session) return;
    if (session.id !== id) throw new Error("The call changed.");
    if (session.status === "active") togglePause(host.core);
  },
  pin: (host, input) => host.popup.pin(LivePinSchema.parse(input)),
  readPins: (host, _input, event) => host.popup.readPins(event.sender.id),
  prepare: async (host, input) => {
    const request = LivePrepareSchema.parse(input);
    const reads = request.action === "ask" && request.sources?.resume;
    return host.core.prepare(await refreshed(request, reads && request.jobId));
  },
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
  installSpeechModel: (host) => host.speechDownload.install(),
  linkJob: async (host, input) => {
    const link = LiveLinkJobSchema.parse(input);
    return host.core.linkJob(await refreshed(link, link.jobId));
  },
  ...roundRoutes,
  openMeeting: (_host, input) => openMeeting(input),
  searchJobs: (_host, input) => searchJobs(LiveJobSearchSchema.parse(input)),
  jobPosting: (_host, input) => readPosting(JobIdSchema.parse(input)),
  sentApplication: (_host, input) =>
    readSentApplication(JobIdSchema.parse(input)),
  summarize: (host, input) =>
    host.core.summarize(NonEmptyStringSchema.parse(input)),
  reviewAnswers: async (host, input) => {
    const id = NonEmptyStringSchema.parse(input);
    const job = host.core.getSession(id)?.session.job;
    host.core.reviewAnswers(await refreshed(id, job?.id));
  },
  setSources: async (host, input) => {
    const patch = LiveSourcesPatchSchema.parse(input);
    const { session } = host.core.getState();
    host.core.setSources(await refreshed(patch, session?.job?.id));
  },
  sourceFacts: async (host, input) => {
    const jobId = JobIdSchema.nullable().parse(input);
    return host.core.sourceFacts(await refreshed(jobId, jobId));
  },
  getState: (host) => ({
    ...host.core.getState(),
    macIcons: macIcons(),
    meeting: host.meeting.state(),
    meetingOptions: host.meeting.choices(),
    layerHidden: host.popup.hidden(),
    popupShown: host.popup.visible(),
    pinned: host.popup.pinned(),
    ending: host.ending(),
    quitAsked: host.quit.asked(),
    speechDownload: host.speechDownload.state(),
    access: host.access.read(),
  }),
  subscribe: (host, _input, event) => host.broadcast.add(event.sender),
  updateSettings: (host, input) =>
    host.core.updateSettings(
      LiveAssistantSettingsPatchSchema.parse(input ?? {}),
    ),
  startSession: async (host, input) => {
    const start = LiveStartSessionInputSchema.parse(input ?? {});
    return host.core.startSession(await refreshed(start, start.jobId));
  },
  endSession: (host, input) => {
    const { sessionId, closePins } = LiveEndSessionSchema.parse(input);
    return host.endSession(sessionId, closePins);
  },
  runAction: (host, input, { sender }) =>
    explainInChat(host.popup, sender, () =>
      host.runAction(LiveHotkeyActionSchema.parse(input)),
    ),
  voice: (host, input) => host.core.voice(LiveVoiceCommandSchema.parse(input)),
  updateDraft: (host, input) =>
    host.core.updateDraft(LiveAnswerDraftSchema.parse(input)),
  shareAttachments: (host, input) =>
    host.core.shareAttachments(LiveDraftAttachmentsSchema.parse(input)),
  ask: async (host, input) => {
    await host.core.ask(LiveAskInputSchema.parse(input));
  },
  sendSuggestion: async (host, input) => {
    await host.core.sendSuggestion(LiveSendSuggestionInputSchema.parse(input));
  },
  dismissSuggestion: (host, input) =>
    host.core.dismissSuggestion(NonEmptyStringSchema.parse(input)),
  holdQuestion: (host) => host.core.holdQuestion(),
  stopAnswers: (host) => host.core.stopAnswers(),
  listSessions: (host, input) =>
    host.core.listSessions(LiveHistoryQuerySchema.optional().parse(input)),
  getSession: (host, input) =>
    host.core.getSession(NonEmptyStringSchema.parse(input)),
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
  // An empty update builds the routes again, and every window reads how they stand.
  onRefusalChange(() =>
    getLiveAssistantHost(currentDir).core.updateSettings({}),
  );
  for (const [name, handle] of Object.entries(HANDLERS)) {
    ipcMain.handle(
      CHANNEL[name as keyof typeof HANDLERS],
      async (event, input: unknown) => {
        if (event.senderFrame !== event.sender.mainFrame)
          throw new Error("Not allowed.");
        try {
          return await handle(getLiveAssistantHost(currentDir), input, event);
        } catch (error) {
          throw new Error(plainFailure(error), { cause: error });
        }
      },
    );
  }
}
