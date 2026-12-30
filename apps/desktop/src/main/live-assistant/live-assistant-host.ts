import type { LiveHotkeyAction, LiveMacIcons } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import {
  createLiveAssistant,
  plainFailure,
  planHotkeys,
  type LiveAssistant,
  type LiveRouteFactories,
} from "@nestor/live-assistant";
import { app, net } from "electron";
import path from "node:path";
import { stealthCall } from "./windows/stealth-call";
import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";
import { followCore, followMeeting, type HostParts } from "./follow-core";
import { runAction, runningCall, runShortcut } from "./call-commands";
import {
  createQuitPresses,
  endCallToQuit,
  type QuitPresses,
} from "./quit-call";
import { createAudioTest } from "./transcription/test-audio";
import { checkSelectedLogins } from "./models/developer-connections";
import { buildAnswerRoute } from "./models/answer-route";
import { onAiProviderKeysChange } from "../services/ai-provider-control";
import { onModelCatalogChange } from "../services/model-catalog";
import {
  createEventBroadcast,
  type EventBroadcast,
} from "./windows/event-broadcast";
import { hideWorkspace } from "./windows/window-protection";
import { createPopupWindow, type PopupWindow } from "./popup/popup-window";
import { openWorkspace } from "./windows/open-workspace";
import { MeetingWindow } from "./meeting/call-meeting";
import { captureWindow, notAsking } from "./meeting/screen-capture";
import { createTypingMode } from "./hotkeys/typing-mode";
import {
  createSessionHotkeys,
  hotkeyArming,
  type SessionHotkeys,
} from "./hotkeys/session-hotkeys";
import {
  createSpeechDownload,
  speechModelFolder,
  type SpeechDownload,
} from "./transcription/speech-model";
import {
  createPrivacyAccess,
  type PrivacyAccess,
} from "./transcription/privacy-access";
import {
  streamingRoute,
  waitForSpeechWorkers,
} from "./transcription/streaming-route";
import { readCv, readProjects, resolveJob } from "./jobs/job-context-port";
import { titleExports } from "./windows/export-dialog";
import { PICTURE_FOLDER, pictureFiles } from "./pictures/picture-files";
import { smallerPicture } from "./pictures/smaller-picture";

/** Live Assistant inside Electron main: the core plus its windows and hotkeys. */
export interface LiveAssistantHost {
  readonly meeting: MeetingWindow;
  readonly core: LiveAssistant;
  readonly audioTest: ReturnType<typeof createAudioTest>;
  readonly popup: PopupWindow;
  readonly typing: ReturnType<typeof createTypingMode>;
  readonly endSession: (sessionId: string, closePins: boolean) => Promise<void>;
  readonly quit: QuitPresses;
  /** End was pressed and the last words are being written down. */
  readonly ending: () => boolean;
  readonly speechDownload: SpeechDownload;
  readonly access: PrivacyAccess;
  readonly broadcast: EventBroadcast;
  readonly tell: (message: string) => void;
  readonly runAction: (action: LiveHotkeyAction) => Promise<void>;
  readonly testHotkeys: () => Promise<LiveHotkeyAction | null>;
  readonly hotkeys: SessionHotkeys;
  readonly armHotkeys: () => void;
}

let host: (LiveAssistantHost & HostParts) | null = null;
let callChanged: () => void = () => undefined;
let quitting: Parameters<typeof onLiveAssistantQuit>[0] | undefined;

function openCore(
  meeting: MeetingWindow,
  transcription: LiveRouteFactories["transcription"],
  capture: () => ReturnType<typeof captureWindow>,
): LiveAssistant {
  const folder = resolveDesktopUserDataDirectory(app);
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "live-assistant.sqlite"),
    legacyFilePath: path.join(folder, "live-assistant-workspace.json"),
  });
  return createLiveAssistant({
    store,
    pictures: pictureFiles(path.join(folder, PICTURE_FOLDER), smallerPicture),
    resolveJob,
    readCv,
    readProjects,
    routes: {
      transcription,
      answer: buildAnswerRoute,
    },
    captureScreen: () => {
      // With the meeting in front macOS isn't asked, so it isn't marked asked.
      if (!notAsking()) host?.access.asked();
      return capture();
    },
    online: () => net.isOnline(),
    meeting,
  });
}

/** Reading the state reads the database, so not for every caption and word. */
function followStealth(
  core: LiveAssistant,
  parts: Pick<HostParts, "broadcast" | "popup" | "hotkeys">,
) {
  const { session, settings } = core.getState();
  const stealth = !!session && settings.popup.stealth;
  stealthCall(stealth, parts);
  parts.hotkeys.keys.hide(stealth);
}

const GAVE_UP =
  "The popup stopped working and was closed. Show popup opens it again.";

/** Reads the call's sound. A model that can't be opened is checked. */
const speechRoute =
  (dir: string, folder: string): LiveRouteFactories["transcription"] =>
  () =>
    streamingRoute(dir, { folder }, () => host?.speechDownload.check());

function followAccess(
  core: LiveAssistant,
  meeting: MeetingWindow,
  broadcast: EventBroadcast,
) {
  return createPrivacyAccess(core, (access, before) => {
    broadcast.send({ type: "access", access });
    if (
      access.screenRecording === "granted" &&
      before.screenRecording !== "granted"
    )
      meeting.screenAllowed();
  });
}

export function getLiveAssistantHost(currentDir: string): LiveAssistantHost {
  if (host) return host;
  const speechFolder = speechModelFolder(resolveDesktopUserDataDirectory(app));
  const transcription = speechRoute(currentDir, speechFolder);
  const meeting = new MeetingWindow();
  const core = openCore(meeting, transcription, () =>
    captureWindow(popup.bounds()),
  );
  const popupSettings = core.getState().settings.popup;
  const broadcast = createEventBroadcast();
  hideWorkspace(popupSettings.hideFromScreenShare);
  titleExports();
  const tell = (message: string) =>
    broadcast.send({ type: "problem", message });
  followMeeting(core, meeting, broadcast);
  core.subscribe((event) => {
    if (event.type === "session" || event.type === "settings")
      followStealth(core, { broadcast, popup, hotkeys });
    if (event.type === "session" || event.type === "sound") callChanged();
  });
  const popup = createPopupWindow({
    currentDir,
    settings: popupSettings,
    keepPlace: (place) => core.updateSettings({ popup: place }),
    onChanged: (now) => broadcast.send({ type: "popup", ...now }),
    gaveUp: () => tell(GAVE_UP),
    openWorkspace,
  });
  const quit = createQuitPresses({ core, broadcast }, () => quitting);
  const press = (action: LiveHotkeyAction) => void run(action);
  const hotkeys = createSessionHotkeys(press, tell, macIconsChanged);
  const typing = createTypingMode(popup, tell, hotkeys.keys);
  const parts: HostParts = {
    broadcast,
    core,
    popup,
    hotkeys,
    armHotkeys: callKeys({ core, typing, popup }, hotkeyArming(core, hotkeys)),
  };
  const calls = {
    ...parts,
    asked: () => host?.access.asked(),
    typing,
    quit,
    ...followCore(parts, (ending) => {
      if (ending) popup.move.cancel();
      broadcast.send({ type: "ending", ending });
      callChanged();
    }),
  };
  const run = (action: LiveHotkeyAction) =>
    runShortcut(calls, action).catch((error: unknown) =>
      // A shortcut that did nothing says why, like the button would.
      tell(plainFailure(error)),
    );
  // Routes read model sizes, addresses and the speech folder when built; an empty update rebuilds them.
  const rebuild = () => {
    if (host?.core === core) core.updateSettings({});
  };
  if (import.meta.env.DEV) checkSelectedLogins(core, rebuild);
  onModelCatalogChange(rebuild);
  // A key saved from any screen reaches the next answer.
  onAiProviderKeysChange(rebuild);
  host = {
    meeting,
    audioTest: createAudioTest(core, transcription),
    ...calls,
    tell,
    speechDownload: createSpeechDownload(
      speechFolder,
      (download) => broadcast.send({ type: "speech-model", download }),
      rebuild,
    ),
    access: followAccess(core, meeting, broadcast),
    runAction: (action) => runAction(calls, action),
    testHotkeys: () =>
      parts.hotkeys.test(
        planHotkeys(core.getState().settings.hotkeys).bindings,
      ),
  };
  return host;
}

export function macIconsChanged(icons: LiveMacIcons) {
  host?.broadcast.send({ type: "mac-icons", icons });
}

/** Runs whenever a call starts, pauses, resumes, ends, or stops being heard. */
export function onLiveAssistantCall(listener: () => void): void {
  callChanged = listener;
}

/** What quitting from the popup needs from the rest of Nestor. */
export function onLiveAssistantQuit(nestor: {
  /** Job Finder has edits that quitting would lose. */
  unsaved: () => boolean;
  /** Quits without a question. */
  quit: () => void;
}): void {
  quitting = nestor;
}

/** Saves the running call before Nestor quits. */
export async function endLiveAssistantCallToQuit(): Promise<void> {
  if (host) await endCallToQuit(host);
}

/** Typing ends with the call, before its shortcuts go. */
const callKeys =
  (
    {
      core,
      typing,
      popup,
    }: Pick<LiveAssistantHost, "core" | "typing" | "popup">,
    arm: () => void,
  ) =>
  () => {
    popup.move.cancel();
    if (!core.getState().session) typing.end();
    arm();
  };

/** Says something in the windows of the running call. False when there is none. */
export function tellLiveAssistantCall(message: string): boolean {
  if (!host?.core.getState().session) return false;
  host.tell(message);
  return true;
}

/** The running call, for the menu bar and tray. */
export function liveAssistantCall() {
  if (!host) return null;
  return runningCall(host, host.endSession);
}

/** What this computer allows, once Live Assistant has been opened. */
export const liveAssistantAccess = () => host?.access;

export function closeLiveAssistantPopup(): void {
  host?.popup.close();
}

export function releaseLiveAssistantHotkeys(): void {
  host?.popup.move.cancel();
  host?.hotkeys.release();
}

/** Ends a running call (its record stays) and closes the database. */
export async function shutdownLiveAssistantHost(): Promise<void> {
  if (!host) return;
  host.hotkeys.release();
  host.popup.close();
  host.audioTest.cancel();
  host.access.close();
  host.meeting.event({ type: "session", session: null });
  host.core.shutdown();
  host = null;
  await waitForSpeechWorkers();
}
