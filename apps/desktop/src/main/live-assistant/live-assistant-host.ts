import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveSpeechModel,
} from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import {
  createLiveAssistant,
  planHotkeys,
  type LiveAssistant,
  type LiveRouteFactories,
} from "@nestor/live-assistant";
import { app } from "electron";
import path from "node:path";
import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";
import { finishApplication } from "./application-audio";
import { runAction } from "./call-actions";
import { createAudioTest } from "./test-audio";
import { buildAnswerRoute } from "./answer-route";
import { createEventBroadcast, type EventBroadcast } from "./event-broadcast";
import { createPopupWindow, type PopupWindow } from "./popup-window";
import { MeetingWindow } from "./meeting-window";
import { captureScreen } from "./screen-capture";
import { createSessionHotkeys, type SessionHotkeys } from "./session-hotkeys";
import { installSpeechModel, speechModelFolder } from "./speech-model";
import { streamingRoute, waitForSpeechWorkers } from "./streaming-route";
import { resolveJob } from "./job-context-port";
import { buildTranscriptionRoute } from "./transcription-route";

/** Live Assistant inside Electron main: the core plus its windows and hotkeys. */
export interface LiveAssistantHost {
  readonly meeting: MeetingWindow;
  readonly core: LiveAssistant;
  readonly audioTest: ReturnType<typeof createAudioTest>;
  readonly popup: PopupWindow;
  readonly endSession: (sessionId: string, closePins: boolean) => Promise<void>;
  readonly installOverlap: () => Promise<void>;
  readonly enableStreaming: (model: LiveSpeechModel) => Promise<void>;
  readonly broadcast: EventBroadcast;
  readonly runAction: (action: LiveHotkeyAction) => Promise<void>;
}

interface HostParts {
  readonly broadcast: EventBroadcast;
  readonly core: LiveAssistant;
  readonly popup: PopupWindow;
  readonly hotkeys: SessionHotkeys;
}

let host: (LiveAssistantHost & HostParts) | null = null;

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

function followCore(parts: HostParts): LiveAssistantHost["endSession"] {
  let ending: { closePins: boolean } | undefined;
  let settings: LiveAssistantSettings = parts.core.getState().settings;
  let inCall = false;
  const armHotkeys = () => {
    const plan = planHotkeys(settings.hotkeys);
    const refused = inCall ? parts.hotkeys.register(plan.bindings) : [];
    if (!inCall) parts.hotkeys.release();
    parts.core.reportHotkeyConflicts([...plan.conflicts, ...refused]);
  };
  const applySettings = (next: LiveAssistantSettings) => {
    const previous = settings;
    settings = next;
    parts.popup.apply(settings.popup);
    if (
      previous.popup.hideFromScreenShare !== settings.popup.hideFromScreenShare
    )
      parts.broadcast.protect(settings.popup.hideFromScreenShare);
    if (JSON.stringify(previous.hotkeys) !== JSON.stringify(settings.hotkeys))
      armHotkeys();
  };
  const react = (event: LiveAssistantEvent) => {
    if (event.type === "settings") {
      applySettings(event.settings);
    } else if (
      event.type === "turn" &&
      event.turn.trigger === "screenshot" &&
      event.turn.status === "streaming"
    ) {
      parts.popup.show();
    } else if (
      event.type === "session" &&
      inCall !== (event.session !== null)
    ) {
      inCall = event.session !== null;
      armHotkeys();
      if (inCall && settings.popup.showOnStart) parts.popup.show();
      if (!inCall) {
        parts.popup.endCall(ending?.closePins);
        parts.broadcast.send({ type: "layer", hidden: false });
        parts.broadcast.minimize(false);
      }
    }
  };
  parts.core.subscribe((event) => {
    parts.broadcast.send(event);
    react(event);
  });
  armHotkeys();
  return async (sessionId, closePins) => {
    const { session } = parts.core.getState();
    if (session?.id !== sessionId) throw new Error("The call changed.");
    if (ending) return;
    ending = { closePins };
    try {
      await parts.core.endSession(
        session.status === "active"
          ? () => {
              finishApplication(sessionId);
              return parts.broadcast.finishCapture(sessionId);
            }
          : undefined,
      );
    } finally {
      ending = undefined;
    }
  };
}

export function getLiveAssistantHost(currentDir: string): LiveAssistantHost {
  if (host) return host;
  const home = resolveDesktopUserDataDirectory(app);
  const transcription: LiveRouteFactories["transcription"] = (settings) =>
    settings.transcription.streaming
      ? streamingRoute(currentDir, {
          folder: speechModelFolder(home, settings.transcription.model),
          model: settings.transcription.model,
          pauseMs: settings.questions.waitForPauseMs,
        })
      : buildTranscriptionRoute(settings);
  const meeting = new MeetingWindow({ dir: currentDir, home });
  const core = openCore(meeting, transcription, async () => {
    const hidden = popup.hidden();
    try {
      return await captureScreen(popup);
    } finally {
      if (!hidden && popup.hidden()) broadcast.minimize(true);
    }
  });
  const popupSettings = core.getState().settings.popup;
  const broadcast = createEventBroadcast(popupSettings.hideFromScreenShare);
  meeting.watch(
    core.getState().settings,
    (event) => broadcast.send(event),
    () => core.meetingChanged(),
  );
  core.subscribe((event) => meeting.event(event));
  const popup = createPopupWindow({
    currentDir,
    settings: popupSettings,
    onBounds: (bounds) => core.updateSettings({ popup: { bounds } }),
  });
  const parts: HostParts = {
    broadcast,
    core,
    popup,
    hotkeys: createSessionHotkeys((action) => void run(action)),
  };
  const run = (action: LiveHotkeyAction) =>
    runAction(parts, action).catch(() => undefined);
  host = {
    meeting,
    audioTest: createAudioTest(core, transcription),
    endSession: followCore(parts),
    ...parts,
    installOverlap: () =>
      installSpeechModel(speechModelFolder(home, "overlap"), "overlap"),
    async enableStreaming(model) {
      const sessionId = core.getState().session?.id;
      await installSpeechModel(speechModelFolder(home, model), model);
      if (host?.core !== core) return;
      if (core.getState().session?.id !== sessionId)
        throw new Error(
          "The model is ready. Enable captions in Settings when convenient.",
        );
      core.updateSettings({ transcription: { streaming: true, model } });
    },
    runAction: (action) => runAction(parts, action),
  };
  return host;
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
