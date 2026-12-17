import {
  LIVE_ASSISTANT_CHANNELS,
  LIVE_TAB_AUDIO,
  LiveAudioApplicationSchema,
  type LiveApplicationCapture,
  type LiveApplicationPacket,
  type LiveAssistantState,
} from "@nestor/contracts";
import {
  callAudioHelper,
  captureApplicationAudio,
  listAudioApplications,
} from "@nestor/os-integration";
import type { LiveAssistant } from "@nestor/live-assistant";
import { app, type WebContents } from "electron";
import path from "node:path";
import type { MeetingWindow } from "./meeting-window";
import { isWorkspace } from "./event-broadcast";
import { applicationStream } from "./application-stream";

function binary() {
  const helper = callAudioHelper(process.platform, process.getSystemVersion());
  if (!helper) return null;
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    helper,
  );
}

export async function audioApplications(sender: WebContents) {
  const helper = binary();
  if (!helper || !isWorkspace(sender)) return null;
  const list = await listAudioApplications(helper);
  if (!Array.isArray(list)) throw new Error("Cannot list applications.");
  const unique = new Map<string, { id: string; label: string }>();
  for (const item of list) {
    const parsed = LiveAudioApplicationSchema.safeParse(item);
    if (parsed.success) unique.set(parsed.data.id, parsed.data);
  }
  return [...unique.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const running = new Map<
  WebContents,
  { token: string; stop: () => void; finish: (id: string) => void }
>();
export function stopApplication(sender: WebContents, token: string) {
  const capture = running.get(sender);
  if (capture?.token === token) capture.stop();
}

function matches(input: LiveApplicationCapture, state: LiveAssistantState) {
  const {
    session,
    settings: { capture },
  } = state;
  return (
    capture.systemAudio &&
    capture.application?.id === input.applicationId &&
    (session
      ? session.status === "active" && session.id === input.sessionId
      : input.sessionId === null)
  );
}

// Only End drains a partial packet. Pause, navigation and source replacement discard it.
export function finishApplication(sessionId: string) {
  for (const capture of running.values()) capture.finish(sessionId);
}

interface AudioHost {
  core: LiveAssistant;
  meeting: Pick<MeetingWindow, "listenAudio">;
}

function selectedHelper(input: LiveApplicationCapture) {
  if (input.applicationId === LIVE_TAB_AUDIO.id) {
    if (!input.sessionId)
      throw new Error(
        "Start a call and connect a meeting tab to hear its audio.",
      );
    return null;
  }
  const helper = binary();
  if (!helper) throw new Error("Check the selected call app and try again.");
  return helper;
}

export function startApplication(
  { core, meeting }: AudioHost,
  sender: WebContents,
  input: LiveApplicationCapture,
) {
  const helper = selectedHelper(input);
  const state = core.getState();
  if (!isWorkspace(sender) || !matches(input, state))
    throw new Error("Check the selected call app and try again.");
  running.get(sender)?.stop();
  const { token, sessionId } = input;
  const streaming = state.settings.transcription.streaming;
  let release: (() => void) | undefined;
  const active = () => running.get(sender)?.stop === stop;
  const deliver = (packet: LiveApplicationPacket) => {
    if (active() && isWorkspace(sender))
      sender.send(LIVE_ASSISTANT_CHANNELS.captureApplication, packet);
  };
  const stream =
    sessionId && streaming
      ? applicationStream(sessionId, core.receiveAudio, () =>
          deliver({ token, active: true }),
        )
      : null;
  const error = (error: string, denied = false) => {
    deliver({ token, error, ...(denied ? { denied } : {}) });
    stop();
  };
  const audio = (samples: Float32Array) => {
    if (!active() || !isWorkspace(sender)) return stop();
    try {
      if (stream) stream.write(samples);
      else deliver({ token, samples });
    } catch (cause) {
      error(
        cause instanceof Error ? cause.message : "Could not process audio.",
      );
    }
  };
  const unsubscribe = watchSource(core, { input, streaming }, stop);
  const navigate = () => {
    if (!isWorkspace(sender)) stop();
  };
  const timer = sessionId === null ? setTimeout(stop, 15000) : undefined;
  function stop() {
    if (!active()) return;
    running.delete(sender);
    clearTimeout(timer);
    unsubscribe();
    sender.off("destroyed", stop);
    sender.off("did-navigate", stop);
    sender.off("did-navigate-in-page", navigate);
    sender.off("render-process-gone", stop);
    release?.();
  }
  function finish(id: string) {
    if (id !== sessionId || !stream) return;
    stop();
    if (isWorkspace(sender)) stream.finish();
  }
  running.set(sender, { token, stop, finish });
  sender.once("destroyed", stop);
  sender.once("did-navigate", stop);
  sender.on("did-navigate-in-page", navigate);
  sender.once("render-process-gone", stop);
  try {
    release = !helper
      ? meeting.listenAudio(audio)
      : captureApplicationAudio(helper, input.applicationId, { audio, error });
    if (!active()) release();
  } catch (cause) {
    stop();
    throw cause;
  }
}

function watchSource(
  core: LiveAssistant,
  { input, streaming }: { input: LiveApplicationCapture; streaming: boolean },
  stop: () => void,
) {
  return core.subscribe((event) => {
    if (event.type !== "settings" && event.type !== "session") return;
    const next = core.getState();
    if (
      !matches(input, next) ||
      next.settings.transcription.streaming !== streaming
    )
      stop();
  });
}
