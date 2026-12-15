import type {
  LiveAssistantSettings,
  LiveSession,
  LiveSpeaker,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { captureSource } from "./capture-source";
import type { RecordedChunk } from "./audio-recorder";
export type CaptureProblems = Partial<Record<LiveSpeaker, string>>;

export function useCallCapture(
  session: LiveSession | null,
  settings: LiveAssistantSettings,
  ready: boolean,
): CaptureProblems {
  const [problems, setProblems] = useState<CaptureProblems>({});
  const sessionId = session?.status === "active" && ready ? session.id : null;
  const { microphone, systemAudio, chunkSeconds, microphoneId } =
    settings.capture;
  const applicationId = settings.capture.application?.id ?? null;
  const { streaming } = settings.transcription;
  const { waitForPauseMs } = settings.questions;
  useEffect(() => {
    setProblems({});
    if (!sessionId)
      return window.nestor.liveAssistant.onFinishCapture(async () => {});
    const plan = {
      sessionId,
      microphoneId,
      applicationId,
      send: (chunk: RecordedChunk) =>
        window.nestor.liveAssistant.sendAudio({ sessionId, ...chunk }),
      streaming,
      chunkSeconds,
      waitForPauseMs,
      report: (speaker: LiveSpeaker, detail: string) =>
        setProblems((current) => ({ ...current, [speaker]: detail })),
    };
    const mic = microphone && captureSource({ ...plan, speaker: "me" });
    const call = systemAudio && captureSource({ ...plan, speaker: "them" });
    const unsubscribe = window.nestor.liveAssistant.onFinishCapture(
      async (id) => {
        if (id !== sessionId) return;
        await Promise.all([mic && mic.finish(), call && call.finish()]);
      },
    );
    return () => {
      unsubscribe();
      if (mic) mic.release();
      if (call) call.release();
    };
  }, [
    sessionId,
    microphoneId,
    applicationId,
    streaming,
    microphone,
    systemAudio,
    chunkSeconds,
    waitForPauseMs,
  ]);
  return problems;
}
