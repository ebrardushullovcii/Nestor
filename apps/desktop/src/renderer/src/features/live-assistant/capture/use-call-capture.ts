import type {
  LiveAssistantSettings,
  LiveSession,
  LiveSpeaker,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { resilientSource as captureSource } from "./resilient-source";

export type CaptureProblems = Partial<Record<LiveSpeaker, string>>;

export function useCallCapture(
  session: LiveSession | null,
  settings: LiveAssistantSettings,
  ready: boolean,
): CaptureProblems {
  const sessionId = session?.status === "active" && ready ? session.id : null;
  const { microphone, systemAudio } = settings.capture;
  const mic = useSource("me", microphone ? sessionId : null, settings);
  const remote = useSource("them", systemAudio ? sessionId : null, settings);
  const a = mic.handle,
    b = remote.handle;
  useEffect(
    () =>
      window.nestor.liveAssistant.onFinishCapture(async (id) => {
        if (id === sessionId)
          await Promise.all([a.current?.finish(), b.current?.finish()]);
      }),
    [sessionId, a, b],
  );
  return {
    ...(mic.error ? { me: mic.error } : {}),
    ...(remote.error ? { them: remote.error } : {}),
  };
}

// Each source owns its recorder and reconnect timer. Changing the selected
// microphone cannot tear down the other participant's in-progress phrase.
function useSource(
  speaker: LiveSpeaker,
  sessionId: string | null,
  settings: LiveAssistantSettings,
) {
  const [error, setError] = useState("");
  const handle = useRef<ReturnType<typeof captureSource> | undefined>(
    undefined,
  );
  const { chunkSeconds } = settings.capture;
  const sourceId =
    speaker === "me"
      ? settings.capture.microphoneId
      : (settings.capture.application?.id ?? null);
  const { streaming } = settings.transcription;
  const { waitForPauseMs } = settings.questions;
  const pause = useRef(waitForPauseMs);
  useEffect(() => {
    pause.current = waitForPauseMs;
    handle.current?.setPause(waitForPauseMs);
  }, [waitForPauseMs]);
  useEffect(() => {
    setError("");
    if (!sessionId) return;
    const source = captureSource({
      sessionId,
      speaker,
      streaming,
      chunkSeconds,
      microphoneId: speaker === "me" ? sourceId : null,
      applicationId: speaker === "them" ? sourceId : null,
      waitForPauseMs: pause.current,
      send: (chunk) =>
        window.nestor.liveAssistant.sendAudio({ sessionId, ...chunk }),
      report: (_, detail) => setError(detail),
    });
    handle.current = source;
    return () => {
      handle.current = undefined;
      source.release();
    };
  }, [sessionId, speaker, sourceId, streaming, chunkSeconds]);
  return { handle, error };
}
