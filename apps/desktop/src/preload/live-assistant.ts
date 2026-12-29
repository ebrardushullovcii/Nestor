import {
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  type DesktopLiveAssistantBridge,
  type LiveCoachingBridge,
  type LiveDeveloperBridge,
  type LivePictureBridge,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import {
  plainError,
  soundBridge,
  type Listener,
  type LiveIpc,
} from "./live-sound";

function listen<T>(
  ipc: LiveIpc,
  channel: string,
  listener: (value: T) => void,
) {
  const receive: Listener = (_event, value) => listener(value as T);
  ipc.on(channel, receive);
  return () => ipc.removeListener(channel, receive);
}

/** `window.nestor.liveAssistant`: typed calls plus one shared event listener. */
export function createLiveAssistantBridge(
  ipc: LiveIpc,
): DesktopLiveAssistantBridge {
  const listeners = new Set<(event: LiveAssistantEvent) => void>();
  const relay: Listener = (_event, payload) => {
    for (const listener of [...listeners])
      listener(payload as LiveAssistantEvent);
  };
  let subscribed: Promise<unknown> | null = null;
  const call = async <T>(channel: string, input?: unknown) => {
    try {
      return (await ipc.invoke(channel, input)) as T;
    } catch (reason) {
      throw plainError(reason);
    }
  };

  return {
    ...coachingBridge(call),
    ...scheduleBridge(ipc, call),
    ...modelBridge(call),
    ...meetingBridge(call),
    ...pictureBridge(call),
    ...developerBridge(call),
    ...soundBridge(ipc, call),
    setMacIcon: (input) => call(CHANNEL.setMacIcon, input),
    setPopupView: (command) => call(CHANNEL.popupView, command),
    onPopupView: (listener) => listen(ipc, CHANNEL.popupView, listener),
    pauseForSwitch: (id) => call(CHANNEL.pauseForSwitch, id),
    pin: (input) => call(CHANNEL.pin, input),
    onPinChange: (listener) => listen(ipc, CHANNEL.readPins, listener),
    readPins: () => call(CHANNEL.readPins),
    prepare: (input) => call(CHANNEL.prepare, input),
    openPosting: (url) => call(CHANNEL.openPosting, url),
    installSpeechModel: () => call(CHANNEL.installSpeechModel),
    summarize: (id) => call(CHANNEL.summarize, id),
    reviewAnswers: (id) => call(CHANNEL.reviewAnswers, id),
    setSources: (input) => call(CHANNEL.setSources, input),
    sourceFacts: (jobId) => call(CHANNEL.sourceFacts, jobId),
    readPlans: () => call(CHANNEL.readPlans),
    savePlans: (plans) => call(CHANNEL.savePlans, plans),
    getState: () => call(CHANNEL.getState),
    onEvent(listener) {
      subscribed ??= call(CHANNEL.subscribe).catch(() => (subscribed = null));
      if (listeners.size === 0) ipc.on(CHANNEL.event, relay);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) ipc.removeListener(CHANNEL.event, relay);
      };
    },
    updateSettings: (patch) => call(CHANNEL.updateSettings, patch),
    startSession: (input) => call(CHANNEL.startSession, input),
    endSession: (input) => call(CHANNEL.endSession, input),
    runAction: (action) => call(CHANNEL.runAction, action),
    voice: (input) => call(CHANNEL.voice, input),
    updateDraft: (input) => call(CHANNEL.updateDraft, input),
    shareAttachments: (input) => call(CHANNEL.shareAttachments, input),
    ask: (input) => call(CHANNEL.ask, input),
    sendSuggestion: (input) => call(CHANNEL.sendSuggestion, input),
    dismissSuggestion: (id) => call(CHANNEL.dismissSuggestion, id),
    holdQuestion: () => call(CHANNEL.holdQuestion),
    stopAnswers: () => call(CHANNEL.stopAnswers),
    listSessions: (query) => call(CHANNEL.listSessions, query),
    getSession: (sessionId) => call(CHANNEL.getSession, sessionId),
    addNote: (input) => call(CHANNEL.addNote, input),
    deleteSession: (sessionId) => call(CHANNEL.deleteSession, sessionId),
    exportSession: (input) => call(CHANNEL.exportSession, input),
  };
}

/** Choosing the meeting and the pictures taken from it. */
function meetingBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): Pick<
  DesktopLiveAssistantBridge,
  | "suggestionPicture"
  | "addScreenshot"
  | "meetingTab"
  | "listMeetingWindows"
  | "selectMeetingWindow"
  | "screenshotWholeTab"
  | "answerMeetingScreen"
  | "readTurnImages"
  | "readFile"
> {
  return {
    suggestionPicture: (input) => call(CHANNEL.suggestionPicture, input),
    addScreenshot: () => call(CHANNEL.addScreenshot),
    meetingTab: (action) => call(CHANNEL.meetingTab, action),
    listMeetingWindows: () => call(CHANNEL.listMeetingWindows),
    selectMeetingWindow: (token) => call(CHANNEL.selectMeetingWindow, token),
    screenshotWholeTab: (question) =>
      call(CHANNEL.screenshotWholeTab, question),
    answerMeetingScreen: () => call(CHANNEL.answerMeetingScreen),
    readTurnImages: (turnId) => call(CHANNEL.readTurnImages, turnId),
    readFile: (input) => call(CHANNEL.readFile, input),
  };
}

/** The pictures saved with calls. */
function pictureBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): LivePictureBridge {
  return {
    readPicture: (id) => call(CHANNEL.readPicture, id),
    keepPicture: (input) => call(CHANNEL.keepPicture, input),
    deletePicture: (id) => call(CHANNEL.deletePicture, id),
    savePictureAs: (id) => call(CHANNEL.savePictureAs, id),
    picturesUsed: () => call(CHANNEL.picturesUsed),
    deletePictures: () => call(CHANNEL.deletePictures),
    openPictureFolder: () => call(CHANNEL.openPictureFolder),
  };
}

/** Development builds only; main refuses them everywhere else. */
function developerBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): LiveDeveloperBridge {
  return {
    developerConnections: () => call(CHANNEL.developerConnections),
    testDeveloperRoute: (input) => call(CHANNEL.testDeveloperRoute, input),
    connectProxy: (input) => call(CHANNEL.connectProxy, input),
  };
}

/** Models, their test call and the provider keys that unlock them. */
function modelBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): Pick<
  DesktopLiveAssistantBridge,
  | "testScreenshot"
  | "testModel"
  | "listModels"
  | "chooseLocalModel"
  | "testHotkeys"
  | "cancelHotkeyTest"
  | "checkHotkeys"
  | "listProviders"
  | "connectProvider"
  | "disconnectProvider"
  | "openProviderKeyPage"
> {
  return {
    testScreenshot: () => call(CHANNEL.testScreenshot),
    testModel: (task) => call(CHANNEL.testModel, task),
    listModels: () => call(CHANNEL.listModels),
    chooseLocalModel: (input) => call(CHANNEL.chooseLocalModel, input),
    testHotkeys: () => call(CHANNEL.testHotkeys),
    cancelHotkeyTest: () => call(CHANNEL.cancelHotkeyTest),
    checkHotkeys: () => call(CHANNEL.checkHotkeys),
    listProviders: () => call(CHANNEL.listProviders),
    connectProvider: (input) => call(CHANNEL.connectProvider, input),
    disconnectProvider: (id) => call(CHANNEL.disconnectProvider, id),
    openProviderKeyPage: (id) => call(CHANNEL.openProviderKeyPage, id),
  };
}

/** The schedule, job links and what each application sent. */
function scheduleBridge(
  ipc: LiveIpc,
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): Pick<
  DesktopLiveAssistantBridge,
  | "linkJob"
  | "listInterviews"
  | "overview"
  | "openMeeting"
  | "readLink"
  | "searchJobs"
  | "jobPosting"
  | "sentApplication"
  | "onOpenRound"
> {
  return {
    linkJob: (input) => call(CHANNEL.linkJob, input),
    listInterviews: () => call(CHANNEL.listInterviews),
    overview: () => call(CHANNEL.overview),
    openMeeting: (url) => call(CHANNEL.openMeeting, url),
    readLink: (url) => call(CHANNEL.readLink, url),
    searchJobs: (input) => call(CHANNEL.searchJobs, input),
    jobPosting: (jobId) => call(CHANNEL.jobPosting, jobId),
    sentApplication: (jobId) => call(CHANNEL.sentApplication, jobId),
    onOpenRound: (listener) => listen(ipc, CHANNEL.openRound, listener),
  };
}

function coachingBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): LiveCoachingBridge {
  return {
    markPart: (input) => call(CHANNEL.markPart, input),
    compactContext: () => call(CHANNEL.compactContext),
    editSpeaker: (input) => call(CHANNEL.editSpeaker, input),
    practice: (input) => call(CHANNEL.practice, input),
    answerAction: (input) => call(CHANNEL.answerAction, input),
    draftEmail: (input) => call(CHANNEL.draftEmail, input),
    saveFollowUp: (input) => call(CHANNEL.saveFollowUp, input),
  };
}
