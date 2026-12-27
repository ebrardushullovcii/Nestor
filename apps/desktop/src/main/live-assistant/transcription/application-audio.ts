import {
  LIVE_ASSISTANT_CHANNELS,
  LIVE_TAB_AUDIO,
  LiveAudioApplicationSchema,
  type LiveApplicationCapture,
  type LiveApplicationPacket,
  type LiveAssistantState,
  type LiveAudioChunkInput,
} from "@nestor/contracts";
import {
  captureApplicationAudio,
  listAudioApplications,
} from "@nestor/os-integration";
import { plainFailure, type LiveAssistant } from "@nestor/live-assistant";
import type { WebContents } from "electron";
import type { MeetingWindow } from "../meeting/call-meeting";
import { isWorkspace } from "../windows/window-protection";
import type { PrivacyAccess } from "./privacy-access";
import { audioHelper } from "../native-helpers";
import { packetize } from "../../../shared/pcm-packets";

export async function audioApplications(sender: WebContents) {
  const helper = audioHelper();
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

// Before End and Pause, so the last word is whole. Navigation and another source discard a partial packet.
export function finishApplication(sessionId: string) {
  for (const capture of running.values()) capture.finish(sessionId);
}

interface AudioHost {
  core: LiveAssistant;
  meeting: Pick<MeetingWindow, "listenAudio">;
  access: Pick<PrivacyAccess, "asked">;
}

function selectedHelper(input: LiveApplicationCapture) {
  if (input.applicationId === LIVE_TAB_AUDIO.id) {
    if (!input.sessionId)
      throw new Error(
        "Start a call and connect a meeting tab to hear its audio.",
      );
    return null;
  }
  const helper = audioHelper();
  if (!helper) throw new Error("Check the selected call app and try again.");
  return helper;
}

export function startApplication(
  { core, meeting, access }: AudioHost,
  sender: WebContents,
  input: LiveApplicationCapture,
) {
  const helper = selectedHelper(input);
  const state = core.getState();
  if (!isWorkspace(sender) || !matches(input, state))
    throw new Error("Check the selected call app and try again.");
  running.get(sender)?.stop();
  if (helper) access.asked();
  const { token, sessionId } = input;
  let release: (() => void) | undefined;
  const active = () => running.get(sender)?.stop === stop;
  const deliver = (packet: LiveApplicationPacket) => {
    if (active() && isWorkspace(sender))
      sender.send(LIVE_ASSISTANT_CHANNELS.captureApplication, packet);
  };
  const stream = sessionId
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
      error(plainFailure(cause));
    }
  };
  const unsubscribe = watchSource(core, input, stop);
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
  input: LiveApplicationCapture,
  stop: () => void,
) {
  return core.subscribe((event) => {
    if (event.type !== "settings" && event.type !== "session") return;
    if (!matches(input, core.getState())) stop();
  });
}

// Selected applications and tabs already arrive in main as 16 kHz mono.
// Keep the same packet boundaries as the microphone worklet.
function applicationStream(
  sessionId: string,
  receive: (chunk: LiveAudioChunkInput) => void,
  heartbeat: () => void,
) {
  const push = packetize();
  let nextPulse = 0;
  function send(samples: Int16Array) {
    const now = Date.now();
    receive({
      sessionId,
      speaker: "them",
      mimeType: "audio/pcm",
      bytes: new Uint8Array(
        samples.buffer,
        samples.byteOffset,
        samples.byteLength,
      ),
      startedAt: new Date(now - samples.length / 16).toISOString(),
      endedAt: new Date(now).toISOString(),
      endOfUtterance: false,
    });
  }
  return {
    write(frame: Float32Array) {
      const packet = push(frame);
      if (!packet) return;
      send(packet.samples);
      if (Date.now() >= nextPulse) {
        nextPulse = Date.now() + 2000;
        heartbeat();
      }
    },
    finish() {
      const tail = push.flush();
      if (tail) send(tail.samples);
    },
  };
}
