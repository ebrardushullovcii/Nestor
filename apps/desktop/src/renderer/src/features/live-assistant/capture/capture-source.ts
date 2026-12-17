import type { LiveSpeaker } from "@nestor/contracts";
import { createSpeechSegmenter, packetize } from "./speech-segmenter";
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
  streaming: boolean;
  chunkSeconds: number;
  waitForPauseMs: number;
  heartbeat?: () => void;
  report: (speaker: LiveSpeaker, detail: string, denied?: boolean) => void;
}

/** Stop works even while the OS is still asking for permission. */
export function captureSource(plan: SourcePlan) {
  let waitForPauseMs = plan.waitForPauseMs;
  let recorder: ReturnType<typeof recordChunks> | undefined;
  const pending = new Set<Promise<void>>();
  let cancelled = false;
  const onProblem = (error: unknown) => {
    if (!cancelled)
      plan.report(
        plan.speaker,
        error instanceof Error ? error.message : String(error),
        error instanceof Error &&
          ["NotAllowedError", "SecurityError"].includes(error.name),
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
      recorder = recordChunks(stream, {
        ...plan,
        waitForPauseMs,
        send,
        onProblem,
      });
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
  function setPause(ms: number) {
    waitForPauseMs = ms;
    recorder?.setPause(ms);
  }
  return { release, finish, setPause };
}

function recordApplication(
  plan: Parameters<typeof recordChunks>[1] & {
    applicationId: string;
    sessionId: string | null;
  },
  cancelled: () => boolean,
): ReturnType<typeof recordChunks> {
  const { onProblem, applicationId } = plan;
  const segment = plan.streaming
    ? packetize()
    : createSpeechSegmenter({ ...plan, sampleRate: 16000 });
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
    setPause(ms) {
      if ("setPause" in segment) segment.setPause(ms);
    },
    finish() {
      const tail = segment.flush();
      if (tail) sendSamples(plan, tail);
    },
  };
}
