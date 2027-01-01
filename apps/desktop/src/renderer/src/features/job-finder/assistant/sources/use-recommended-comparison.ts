import { useEffect } from "react";
import { openingKey } from "../../job-sites/openings/source-openings";

import type { createRecommendationDraft } from "./recommended-sources-draft";
import { type ComparedBoard } from "./recommended-sources-draft";

export function useRecommendedComparison(
  comparing: ComparedBoard[] | null,
  draft: ReturnType<typeof createRecommendationDraft>,
  setNotice: (notice: string | null) => void,
) {
  // A follow-up or another chat may have saved one of the displayed
  // postings since the public list was read. Refresh just the local IDs.
  useEffect(() => {
    if (!comparing) return;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const byBoard = new Map<string, Set<string>>();
      for (const site of comparing) {
        const result = draft.openings.completed.get(site.url);
        const urls =
          typeof result === "object"
            ? result.openings.flatMap((row) => (row.url ? [row.url] : []))
            : [];
        byBoard.set(site.url, new Set(urls));
      }
      for (const { board, row } of draft.openings.picks.read().values()) {
        if (row.url) byBoard.get(board)?.add(row.url);
      }
      const urls = [
        ...new Set([...byBoard.values()].flatMap((values) => [...values])),
      ];
      if (!urls.length) return;
      try {
        const known = await window.nestor.jobs.run("saved_jobs_by_url", {
          urls,
        });
        if (request !== revision || !known.length) return;
        draft.openings.saved.set((previous) => {
          const next = new Map(previous);
          for (const [board, addresses] of byBoard)
            for (const job of known)
              if (addresses.has(job.url))
                next.set(openingKey(board, job.url), job.id);
          return next;
        });
      } catch {
        if (request === revision)
          setNotice(
            "Couldn’t refresh saved jobs. Check again for current results.",
          );
      }
    };
    void refresh();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "found") void refresh();
    });
    return () => {
      revision++;
      off();
    };
  }, [comparing, draft, setNotice]);
}
