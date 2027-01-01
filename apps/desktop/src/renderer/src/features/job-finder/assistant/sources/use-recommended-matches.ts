import { siteComparisonKey } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type RecommendedSourcesPart,
  type SiteMatch,
} from "./recommended-sources-draft";

export function useRecommendedMatches(part: RecommendedSourcesPart) {
  const [saved, setSaved] = useState<Map<string, SiteMatch> | null>(null);
  const urls = JSON.stringify(part.sources.map((site) => site.url));
  const examples = JSON.stringify(
    part.sources.map((site) => site.example?.url ?? null),
  );
  const [knownJobs, setKnownJobs] = useState(new Map<string, number>());
  const [loadError, setLoadError] = useState(false);
  const version = useRef(0);
  const mounted = useRef(false);
  // Resolve the current site list even when the message itself was replayed.
  const sync = useCallback(async () => {
    const request = ++version.current;
    try {
      const matches = await window.nestor.jobs.run("match_recommended_sites", {
        urls: JSON.parse(urls) as string[],
        examples: JSON.parse(examples) as (string | null)[],
      });
      if (request !== version.current) return;
      setKnownJobs(
        new Map(
          matches.flatMap(({ savedOpening }) =>
            savedOpening ? [[savedOpening.url, savedOpening.id] as const] : [],
          ),
        ),
      );
      setLoadError(false);
      setSaved(
        new Map(matches.map((match) => [siteComparisonKey(match.url), match])),
      );
    } catch {
      if (request === version.current) setLoadError(true);
    }
  }, [urls, examples]);
  useEffect(() => {
    mounted.current = true;
    void sync();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "sites" || cause === "found") void sync();
    });
    return () => {
      mounted.current = false;
      version.current++;
      off();
    };
  }, [sync]);

  return { saved, knownJobs, loadError, mounted, sync };
}
