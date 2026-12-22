import type { LiveSpeaker } from "@nestor/contracts";
import { packetize } from "../../../../../shared/pcm-packets";
import {
  openMicrophone,
  openSystemAudio,
  recordChunks,
  sendSamples,
  type RecordedChunk,
} from "./audio-recorder";

interface SourcePlan {
  sessionId: string | null;
  microphoneId: string | null;
  applicationId: string | null;
  send: (chunk: RecordedChunk) => Promise<void>;
  speaker: LiveSpeaker;
  heartbeat?: () => void;
  report: (speaker: LiveSpeaker, detail: string, denied?: boolean) => void;
}

const DENIED: Record<LiveSpeaker, string> = {
  me: "Allow the microphone for Nestor in privacy settings.",
  them: "Allow sound recording for Nestor in privacy settings.",
};

/** The browser's own words mean nothing to a person. Nestor's do. */
function plainReason(speaker: LiveSpeaker, error: unknown) {
  if (!(error instanceof Error)) return String(error);
  if (!(error instanceof DOMException))
    return error.message || "The sound stopped.";
  if (speaker === "them") return "This computer didn’t share the call’s sound.";
  if (["NotFoundError", "OverconstrainedError"].includes(error.name))
    return "The microphone isn’t connected.";
  return "The microphone is in use by another app, or not responding.";
}

/** Stop works even while the OS is still asking for permission. */
export function captureSource(plan: SourcePlan) {
  let recorder: ReturnType<typeof recordChunks> | undefined;
  const pending = new Set<Promise<void>>();
  let cancelled = false;
  const onProblem = (error: unknown) => {
    if (cancelled) return;
    const denied =
      error instanceof Error &&
      ["NotAllowedError", "SecurityError"].includes(error.name);
    plan.report(
      plan.speaker,
      denied ? DENIED[plan.speaker] : plainReason(plan.speaker, error),
      denied,
    );
  };
  const send = (chunk: RecordedChunk) => {
    if (cancelled) return;
    const sent = plan.send(chunk).catch(onProblem);
    pending.add(sent);
    void sent.then(() => pending.delete(sent));
  };
  const open = async () => {
    const stream = await (plan.speaker === "me"
      ? openMicrophone(plan.microphoneId)
      : openSystemAudio());
    const release = () => stream.getTracks().forEach((track) => track.stop());
    if (cancelled) return release();
    try {
      recorder = recordChunks(stream, { ...plan, send, onProblem });
    } catch (error) {
      release();
      throw error;
    }
  };
  if (plan.speaker === "them" && plan.applicationId) {
    recorder = recordApplication(
      { ...plan, applicationId: plan.applicationId, send, onProblem },
      () => cancelled,
    );
  } else void open().catch(onProblem);
  function release() {
    if (cancelled) return;
    cancelled = true;
    recorder?.stop();
  }
  async function finish() {
    if (cancelled) return;
    await recorder?.finish();
    release();
    await Promise.all(pending);
  }
  return { release, finish };
}

function recordApplication(
  plan: Parameters<typeof recordChunks>[1] & {
    applicationId: string;
    sessionId: string | null;
  },
  cancelled: () => boolean,
): ReturnType<typeof recordChunks> {
  const { onProblem, applicationId } = plan;
  const segment = packetize();
  const stop = window.nestor.liveAssistant.captureApplication(
    {
      applicationId,
      sessionId: plan.sessionId,
      token: crypto.randomUUID(),
    },
    (packet) => {
      if (cancelled()) return;
      if ("error" in packet)
        return onProblem(
          packet.denied
            ? Object.assign(new Error(packet.error), {
                name: "NotAllowedError",
              })
            : packet.error,
        );
      plan.heartbeat?.();
      if ("active" in packet) return;
      for (let i = 0; i < packet.samples.length; i += 128) {
        const data = segment(packet.samples.subarray(i, i + 128));
        if (data) sendSamples(plan, data);
      }
    },
  );
  return {
    stop,
    finish() {
      const tail = segment.flush();
      if (tail) sendSamples(plan, tail);
    },
  };
}
