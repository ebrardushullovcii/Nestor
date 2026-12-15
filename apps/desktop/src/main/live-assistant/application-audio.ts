import {
  LIVE_ASSISTANT_CHANNELS,
  LiveAudioApplicationSchema,
  type LiveApplicationCapture,
  type LiveApplicationPacket,
  type LiveAssistantState,
} from "@nestor/contracts";
import {
  captureApplicationAudio,
  listAudioApplications,
} from "@nestor/os-integration";
import type { LiveAssistant } from "@nestor/live-assistant";
import { app, type WebContents } from "electron";
import path from "node:path";
import { isWorkspace } from "./event-broadcast";

const supported = () =>
  process.platform === "darwin" &&
  Number(process.getSystemVersion().split(".")[0]) >= 13;
const binary = () =>
  path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    "call-audio",
  );

export async function audioApplications(sender: WebContents) {
  if (!isWorkspace(sender) || !supported()) return null;
  const list = await listAudioApplications(binary());
  if (!Array.isArray(list)) throw new Error("Cannot list applications.");
  const unique = new Map<string, { id: string; label: string }>();
  for (const item of list) {
    const parsed = LiveAudioApplicationSchema.safeParse(item);
    if (parsed.success) unique.set(parsed.data.id, parsed.data);
  }
  return [...unique.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const running = new Map<WebContents, { token: string; stop: () => void }>();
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

export function startApplication(
  core: LiveAssistant,
  sender: WebContents,
  input: LiveApplicationCapture,
) {
  if (!supported() || !isWorkspace(sender) || !matches(input, core.getState()))
    throw new Error("Check the selected call app and try again.");
  running.get(sender)?.stop();
  const token = input.token;
  const deliver = (packet: LiveApplicationPacket) => {
    if (!isWorkspace(sender)) return stop();
    sender.send(LIVE_ASSISTANT_CHANNELS.captureApplication, packet);
  };
  const release = captureApplicationAudio(binary(), input.applicationId, {
    audio: (samples) => deliver({ token, samples }),
    error: (error) => {
      deliver({ token, error });
      stop();
    },
  });
  const unsubscribe = core.subscribe((event) => {
    if (
      (event.type === "settings" || event.type === "session") &&
      !matches(input, core.getState())
    )
      stop();
  });
  const navigate = () => {
    if (!isWorkspace(sender)) stop();
  };
  const timer = input.sessionId === null ? setTimeout(stop, 15000) : undefined;
  function stop() {
    if (running.get(sender)?.token !== token) return;
    running.delete(sender);
    clearTimeout(timer);
    unsubscribe();
    sender.off("destroyed", stop);
    sender.off("did-navigate", stop);
    sender.off("did-navigate-in-page", navigate);
    sender.off("render-process-gone", stop);
    release();
  }
  running.set(sender, { token, stop });
  sender.once("destroyed", stop);
  sender.once("did-navigate", stop);
  sender.on("did-navigate-in-page", navigate);
  sender.once("render-process-gone", stop);
}
