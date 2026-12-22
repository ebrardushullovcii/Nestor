import type { LiveHotkeyAction } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import {
  createLiveAssistant,
  plainFailure,
  planHotkeys,
  type LiveAssistant,
  type LiveRouteFactories,
} from "@nestor/live-assistant";
import { app } from "electron";
import path from "node:path";
import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";
import { followCore, type HostParts } from "./follow-core";
import { runAction, runningCall } from "./hotkeys/call-actions";
import { createAudioTest } from "./transcription/test-audio";
import { buildAnswerRoute } from "./answering/answer-route";
import { onAiProviderKeysChange } from "../services/ai-provider-control";
import { onModelCatalogChange } from "../services/model-catalog";
import { createEventBroadcast, type EventBroadcast } from "./event-broadcast";
import { createPopupWindow, type PopupWindow } from "./popup/popup-window";
import { openWorkspace } from "./round-reminders";
import { MeetingWindow } from "./meeting/meeting-window";
import { captureScreen } from "./meeting/screen-capture";
import { hotkeyArming } from "./hotkeys/arm-hotkeys";
import {
  createSessionHotkeys,
  type SessionHotkeys,
} from "./hotkeys/session-hotkeys";
import {
  installSpeechModel,
  speechModelFolder,
} from "./transcription/speech-model";
import {
  streamingRoute,
  waitForSpeechWorkers,
} from "./transcription/streaming-route";
import { resolveJob } from "./job-context-port";

/** Live Assistant inside Electron main: the core plus its windows and hotkeys. */
export interface LiveAssistantHost {
  readonly meeting: MeetingWindow;
  readonly core: LiveAssistant;
  readonly audioTest: ReturnType<typeof createAudioTest>;
  readonly popup: PopupWindow;
  readonly endSession: (sessionId: string, closePins: boolean) => Promise<void>;
  readonly installOverlap: () => Promise<void>;
  readonly installSpeechModel: () => Promise<void>;
  readonly broadcast: EventBroadcast;
  readonly runAction: (action: LiveHotkeyAction) => Promise<void>;
  readonly testHotkeys: () => Promise<LiveHotkeyAction | null>;
  readonly hotkeys: SessionHotkeys;
  readonly armHotkeys: () => void;
}

let host: (LiveAssistantHost & HostParts) | null = null;
let callChanged: () => void = () => undefined;

function openCore(
  meeting: MeetingWindow,
  transcription: LiveRouteFactories["transcription"],
  capture: () => ReturnType<typeof captureScreen>,
): LiveAssistant {
  const folder = resolveDesktopUserDataDirectory(app);
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "live-assistant.sqlite"),
    legacyFilePath: path.join(folder, "live-assistant-workspace.json"),
  });
  return createLiveAssistant({
    store,
    resolveJob,
    routes: {
      transcription,
      answer: buildAnswerRoute,
    },
    captureScreen: capture,
    meeting,
  });
}

export function getLiveAssistantHost(currentDir: string): LiveAssistantHost {
  if (host) return host;
  const home = resolveDesktopUserDataDirectory(app);
  const transcription: LiveRouteFactories["transcription"] = () =>
    streamingRoute(currentDir, { folder: speechModelFolder(home) });
  const meeting = new MeetingWindow({ dir: currentDir, home });
  const core = openCore(meeting, transcription, () =>
    captureScreen(popup.bounds()),
  );
  const popupSettings = core.getState().settings.popup;
  const broadcast = createEventBroadcast(popupSettings.hideFromScreenShare);
  meeting.watch(core.getState().settings, {
    emit: (event) => broadcast.send(event),
    changed: () => core.meetingChanged(),
    allowPictures: () => {
      if (!core.getState().settings.questions.screenQuestions)
        core.updateSettings({ questions: { screenQuestions: true } });
    },
  });
  core.subscribe((event) => {
    meeting.event(event);
    if (event.type === "session" || event.type === "sound") callChanged();
  });
  const popup = createPopupWindow({
    currentDir,
    settings: popupSettings,
    onBounds: (bounds) => core.updateSettings({ popup: { bounds } }),
    openSettings: (settings) => openWorkspace({ settings }),
  });
  const hotkeys = createSessionHotkeys((action) => void run(action));
  const parts: HostParts = {
    broadcast,
    core,
    popup,
    hotkeys,
    armHotkeys: hotkeyArming(core, hotkeys),
  };
  const run = (action: LiveHotkeyAction) =>
    runAction(parts, action).catch((error: unknown) =>
      // A shortcut that did nothing says why, like the button would.
      broadcast.send({
        type: "screenshot-error",
        message: plainFailure(error),
      }),
    );
  // Routes read model sizes and addresses when built; an empty update rebuilds them.
  const rebuild = () => {
    if (host?.core === core) core.updateSettings({});
  };
  onModelCatalogChange(rebuild);
  // A key saved from any screen reaches the next answer.
  onAiProviderKeysChange(rebuild);
  host = {
    meeting,
    audioTest: createAudioTest(core, transcription),
    endSession: followCore(parts),
    ...parts,
    installOverlap: () =>
      installSpeechModel(speechModelFolder(home, "overlap"), "overlap"),
    async installSpeechModel() {
      await installSpeechModel(speechModelFolder(home));
      // The route reads the folder when built; an empty update rebuilds it.
      if (host?.core === core) core.updateSettings({});
    },
    runAction: (action) => runAction(parts, action),
    testHotkeys: () =>
      parts.hotkeys.test(
        planHotkeys(core.getState().settings.hotkeys).bindings,
      ),
  };
  return host;
}

/** Runs whenever a call starts, pauses, resumes, ends, or stops being heard. */
export function onLiveAssistantCall(listener: () => void): void {
  callChanged = listener;
}

/** The running call, for the menu bar and tray. */
export function liveAssistantCall() {
  if (!host) return null;
  return runningCall(host, host.endSession);
}

export function closeLiveAssistantPopup(): void {
  host?.popup.close();
}

export function releaseLiveAssistantHotkeys(): void {
  host?.hotkeys.release();
}

/** Ends a running call (its record stays) and closes the database. */
export async function shutdownLiveAssistantHost(): Promise<void> {
  if (!host) return;
  host.hotkeys.release();
  host.popup.close();
  host.audioTest.cancel();
  host.meeting.event({ type: "session", session: null });
  host.core.shutdown();
  host = null;
  await waitForSpeechWorkers();
}
