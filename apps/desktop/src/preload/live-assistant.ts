import {
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  type DesktopLiveAssistantBridge,
  type LiveCoachingBridge,
  type LiveAssistantEvent,
  type LiveApplicationPacket,
} from "@nestor/contracts";

type Listener = (event: unknown, payload: unknown) => void;

interface LiveIpc {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: Listener) => void;
  removeListener: (channel: string, listener: Listener) => void;
}

function listen<T>(
  ipc: LiveIpc,
  channel: string,
  listener: (value: T) => void,
) {
  const receive: Listener = (_event, value) => listener(value as T);
  ipc.on(channel, receive);
  return () => ipc.removeListener(channel, receive);
}

/** Electron prefixes every refusal with the channel; people see the reason. */
function plainError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : String(reason);
  return new Error(
    message.replace(
      /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/u,
      "",
    ),
  );
}

function listenForFinish(
  ipc: LiveIpc,
  listener: (id: string) => Promise<void>,
) {
  const finish: Listener = (_event, id) => {
    if (typeof id !== "string") return;
    void listener(id)
      .finally(() => ipc.invoke(CHANNEL.finishCapture, id))
      .catch(() => undefined);
  };
  ipc.on(CHANNEL.finishCapture, finish);
  return () => ipc.removeListener(CHANNEL.finishCapture, finish);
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
    cancelAudioTest: () => call(CHANNEL.cancelAudioTest),
    testAudio: (input) => call(CHANNEL.testAudio, input),
    listAudioApplications: () => call(CHANNEL.listAudioApplications),
    captureApplication(input, listener) {
      const { token } = input;
      const receive: Listener = (_event, value) => {
        const packet = value as LiveApplicationPacket;
        if (packet.token === token) listener(packet);
      };
      ipc.on(CHANNEL.captureApplication, receive);
      void call(CHANNEL.captureApplication, input).catch((reason: unknown) => {
        listener({
          token,
          error: plainError(reason).message,
        });
      });
      return () => {
        ipc.removeListener(CHANNEL.captureApplication, receive);
        void call(CHANNEL.stopApplication, token).catch(() => undefined);
      };
    },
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
    onFinishCapture: (listener) => listenForFinish(ipc, listener),
    endSession: (input) => call(CHANNEL.endSession, input),
    runAction: (action) => call(CHANNEL.runAction, action),
    updateDraft: (input) => call(CHANNEL.updateDraft, input),
    ask: (input) => call(CHANNEL.ask, input),
    sendAudio: (input) => call(CHANNEL.sendAudio, input),
    sendSuggestion: (input) => call(CHANNEL.sendSuggestion, input),
    dismissSuggestion: (id) => call(CHANNEL.dismissSuggestion, id),
    listSessions: (query) => call(CHANNEL.listSessions, query),
    getSession: (sessionId, page) =>
      call(CHANNEL.getSession, { sessionId, page }),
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
  | "readTurnImages"
> {
  return {
    suggestionPicture: (input) => call(CHANNEL.suggestionPicture, input),
    addScreenshot: () => call(CHANNEL.addScreenshot),
    meetingTab: (action) => call(CHANNEL.meetingTab, action),
    listMeetingWindows: () => call(CHANNEL.listMeetingWindows),
    selectMeetingWindow: (token) => call(CHANNEL.selectMeetingWindow, token),
    screenshotWholeTab: (question) =>
      call(CHANNEL.screenshotWholeTab, question),
    readTurnImages: (turnId) => call(CHANNEL.readTurnImages, turnId),
  };
}

/** Models, their test call and the provider keys that unlock them. */
function modelBridge(
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): Pick<
  DesktopLiveAssistantBridge,
  | "testModel"
  | "listModels"
  | "chooseLocalModel"
  | "testHotkeys"
  | "checkHotkeys"
  | "listProviders"
  | "connectProvider"
  | "disconnectProvider"
  | "openProviderKeyPage"
> {
  return {
    testModel: (task) => call(CHANNEL.testModel, task),
    listModels: () => call(CHANNEL.listModels),
    chooseLocalModel: (input) => call(CHANNEL.chooseLocalModel, input),
    testHotkeys: () => call(CHANNEL.testHotkeys),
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
    reflect: (input) => call(CHANNEL.reflect, input),
    progress: () => call(CHANNEL.progress),
    draftEmail: (input) => call(CHANNEL.draftEmail, input),
    saveFollowUp: (input) => call(CHANNEL.saveFollowUp, input),
    readiness: () => call(CHANNEL.readiness),
  };
}
