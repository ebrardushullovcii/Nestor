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
  report: (speaker: LiveSpeaker, detail: string) => void;
}

/** Stop works even while the OS is still asking for permission. */
export function captureSource(plan: SourcePlan) {
  let recorder: ReturnType<typeof recordChunks> | undefined;
  const pending = new Set<Promise<void>>();
  let cancelled = false;
  const onProblem = (error: unknown) => {
    if (!cancelled)
      plan.report(
        plan.speaker,
        error instanceof Error ? error.message : String(error),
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
    const segment = plan.streaming
      ? packetize()
      : createSpeechSegmenter({ ...plan, sampleRate: 16000 });
    const stop = window.nestor.liveAssistant.captureApplication(
      {
        applicationId: plan.applicationId,
        sessionId: plan.sessionId,
        token: crypto.randomUUID(),
      },
      (packet) => {
        if (cancelled) return;
        if ("error" in packet) return onProblem(packet.error);
        for (let i = 0; i < packet.samples.length; i += 128) {
          const data = segment(packet.samples.subarray(i, i + 128));
          if (data) sendSamples({ ...plan, send }, data);
        }
      },
    );
    recorder = {
      stop,
      finish() {
        const tail = segment.flush();
        if (tail) sendSamples({ ...plan, send }, tail);
      },
    };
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
