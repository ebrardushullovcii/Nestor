import type { LiveSourceFacts } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useLiveValue } from "../state/live-store";

/**
 * Whose CV there is, and how many earlier rounds, before a call. Looked up
 * again after a call, a send, or a visit to the page where the CV is added.
 */
export function useSourceFacts(jobId: number | null) {
  const [found, setFound] = useState<{
    jobId: number | null;
    facts: LiveSourceFacts;
  }>();
  const calls = useLiveValue((view) => view.historyVersion);
  useEffect(() => {
    let current = true;
    const look = () =>
      void window.nestor.liveAssistant
        .sourceFacts(jobId)
        .then((facts) => current && setFound({ jobId, facts }))
        // Without them each source keeps its plain name.
        .catch(() => undefined);
    look();
    const stop = window.nestor.jobs.onChange(look);
    window.addEventListener("focus", look);
    return () => {
      current = false;
      stop();
      window.removeEventListener("focus", look);
    };
  }, [jobId, calls]);
  return found?.jobId === jobId ? found.facts : undefined;
}
