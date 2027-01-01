import type { useNavigate } from "react-router-dom";

import { searchSelectedSites } from "../../shared/navigation/search-selected-sites";

import {
  siteCount,
  type SourceLead as Lead,
  type SourceLeadReceipt as Receipt,
} from "./source-lead-types";

export function sourceLeadAdditions({
  selected,
  perform,
  setReceipt,
  browse,
  setNotice,
  navigate,
  close,
}: {
  selected: Lead[];
  perform: (action: string, fn: () => Promise<void>) => Promise<void>;
  setReceipt: (receipt: Receipt) => void;
  browse: () => void;
  setNotice: (notice: string) => void;
  navigate: ReturnType<typeof useNavigate>;
  close: () => void;
}) {
  const add = () =>
    perform("add job sites", async () => {
      if (!selected.length) return;
      const result = await window.nestor.jobs.run("add_recommended_sites", {
        fromSavedJobs: true,
        sources: selected.map(({ url, label }) => ({ url, label })),
      });
      setReceipt(result);
    });
  const undo = (undoId: number) =>
    perform("undo site changes", async () => {
      const result = await window.nestor.jobs.run("undo_site_change", {
        undoId,
      });
      browse();
      setNotice(
        result.skipped
          ? `Removed ${siteCount(result.changed)}. Kept ${siteCount(result.skipped)} that changed since you added them.`
          : "Addition undone. Your saved jobs are unchanged.",
      );
    });
  const search = (batch: Receipt) =>
    perform("search these sites", async () => {
      const message = await searchSelectedSites(batch.added, {
        onReadSites: async () => {
          const matches = await window.nestor.jobs.run(
            "match_recommended_sites",
            { urls: batch.added.map((item) => item.url) },
          );
          return new Map(
            matches.flatMap(({ saved }) =>
              saved ? [[saved.id, saved.enabled] as const] : [],
            ),
          );
        },
        onOpenRoute: (route) => {
          close();
          void navigate(route);
        },
      });
      if (message) setNotice(message);
    });

  return { add, undo, search };
}
