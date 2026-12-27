import type {
  LiveAssistantSettings,
  LiveSession,
  LiveSound,
  LiveSpeaker,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { resilientSource } from "./resilient-source";

/**
 * The call to record. A damaged speech model can go in the middle of it; what
 * is said until the next one is there waits for it.
 */
function useHeardCall(session: LiveSession | null, ready: boolean) {
  const [heard, setHeard] = useState<string>();
  if (session && ready && heard !== session.id) setHeard(session.id);
  if (session?.status !== "active") return null;
  return ready || heard === session.id ? session.id : null;
}

/** Records the call's sources and tells main when one stops, for every window to show. */
export function useCallCapture(
  session: LiveSession | null,
  {
    settings,
    sound,
    ready,
  }: {
    settings: LiveAssistantSettings;
    sound: LiveSound | undefined;
    ready: boolean;
  },
): void {
  const sessionId = useHeardCall(session, ready);
  const { microphone, systemAudio, microphoneId, application } =
    settings.capture;
  const mic = useSource("me", microphone ? sessionId : null, {
    sourceId: microphoneId,
    attempt: sound?.me.attempt,
  });
  const remote = useSource("them", systemAudio ? sessionId : null, {
    sourceId: application?.id ?? null,
    attempt: sound?.them.attempt,
  });
  useEffect(
    () =>
      window.nestor.liveAssistant.onFinishCapture(async (id) => {
        if (id === sessionId)
          await Promise.all([mic.current?.finish(), remote.current?.finish()]);
      }),
    [sessionId, mic, remote],
  );
}

// Each source owns its recorder and reconnect timer. Changing the selected
// microphone cannot tear down the other participant's in-progress phrase.
function useSource(
  speaker: LiveSpeaker,
  sessionId: string | null,
  {
    sourceId,
    attempt,
  }: { sourceId: string | null; attempt: number | undefined },
) {
  const handle = useRef<ReturnType<typeof resilientSource> | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!sessionId) return;
    const live = window.nestor.liveAssistant;
    const source = resilientSource({
      sessionId,
      speaker,
      microphoneId: speaker === "me" ? sourceId : null,
      applicationId: speaker === "them" ? sourceId : null,
      send: (chunk) => live.sendAudio({ sessionId, ...chunk }),
      failed: (problem) =>
        void live
          .reportSound({ sessionId, speaker, problem })
          .catch(() => undefined),
    });
    handle.current = source;
    return () => {
      handle.current = undefined;
      source.release();
    };
  }, [sessionId, speaker, sourceId, attempt]);
  return handle;
}
