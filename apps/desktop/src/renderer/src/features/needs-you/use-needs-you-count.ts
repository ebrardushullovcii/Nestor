import { useEffect, useState } from "react";
import type { NeedsYouCounts } from "@nestor/contracts";
import { useAiAccountNeeds } from "./use-ai-account-needs";

export function countOpenNeedsYouTasks(counts: NeedsYouCounts): number {
  return (
    counts.question +
    counts.sign_in +
    counts.captcha +
    counts.mfa +
    counts.other
  );
}

/**
 * The badge and Needs you count the same open store tasks, and the AI
 * account step while one is open.
 */
export function useNeedsYouCount(): number {
  const accountSteps = useAiAccountNeeds().length;
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    let latestRead = 0;
    const load = async () => {
      const read = ++latestRead;
      try {
        const counts = await window.nestor.needsYou.run("needs_you_counts", {});
        if (live && read === latestRead)
          setCount(countOpenNeedsYouTasks(counts));
      } catch {
        /* A later store event retries the read. */
      }
    };
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (change.cause === "application") void load();
    });
    void load();
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return count + accountSteps;
}
