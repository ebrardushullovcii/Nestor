import { useState } from "react";

import { Button } from "@renderer/components/ui/button";

import { createOpeningDraft, useDraftField } from "./opening-draft";
import { savedJobHref } from "../../shared/navigation/job-finder-route-hrefs";

export function openingKey(board: string, url: string) {
  return JSON.stringify([board, url]);
}

export function useOpeningActions(
  perform: (action: string, operation: () => Promise<void>) => Promise<void>,
  setNotice: (message: string) => void,
  openRoute: (route: string) => void,
  draft?: ReturnType<typeof createOpeningDraft>,
) {
  const [state] = useState(() => draft ?? createOpeningDraft());
  const [saved, setSavedJobs] = useDraftField(state.saved);
  const [picks, setPicks] = useDraftField(state.picks);
  const [saving, setSaving] = useState<string | null>(null);
  const saveBoard = async (url: string, openingUrls: string[]) => {
    const result = await window.nestor.jobs.run("save_source_openings", {
      url,
      openingUrls,
    });
    setSavedJobs((prev) => {
      const next = new Map(prev);
      for (const job of result.saved)
        next.set(openingKey(url, job.url), job.id);
      return next;
    });
    // Saved IDs take precedence over picks. Keep the snapshot so View saved
    // stays available if a recheck no longer includes this listing.
    return result;
  };
  const viewJob = (id: number) =>
    void perform("open the saved job", async () => {
      const job = await window.nestor.jobs.run("get_job", { id });
      if (!job) {
        setNotice(
          "This job is no longer saved. Check the board again for current openings.",
        );
        setSavedJobs(
          (prev) => new Map([...prev].filter(([, value]) => value !== id)),
        );
        setPicks(
          (prev) => new Map([...prev].filter(([key]) => saved.get(key) !== id)),
        );
        return;
      }
      openRoute(savedJobHref(job.id, job.stage));
    });
  const saveJob = (board: string, url: string) =>
    void perform("save this opening", async () => {
      setSaving(url);
      try {
        const { saved, failed } = await saveBoard(board, [url]);
        const job = saved[0];
        if (!job) {
          setNotice(
            failed?.[0]?.reason ??
              "The board didn’t return this opening. Check again or open the listing to see what changed.",
          );
          return;
        }
        setNotice(
          job.added
            ? "Saved to Found. Your job sites are unchanged."
            : "Already saved. The job stayed in its current stage.",
        );
      } finally {
        setSaving(null);
      }
    });
  return { saved, saving, viewJob, saveJob, saveBoard, picks, setPicks };
}

type OpeningActions = ReturnType<typeof useOpeningActions>;

export function OpeningAction({
  opening,
  board,
  row,
  disabled,
  name = row.title,
}: {
  opening: OpeningActions;
  name?: string;
  board: string;
  row: { url: string | null; title: string; savedJobId?: number | null };
  disabled: boolean;
}) {
  const { saved, saving, viewJob, saveJob } = opening;
  const url = row.url;
  const id = (url && saved.get(openingKey(board, url))) || row.savedJobId;
  return id != null ? (
    <Button
      size="sm"
      variant="ghost"
      disabled={disabled}
      aria-label={`View saved job ${name}`}
      onClick={() => viewJob(id)}
    >
      View saved
    </Button>
  ) : url ? (
    <Button
      size="sm"
      variant="ghost"
      pending={saving === url}
      disabled={disabled}
      aria-label={`Save job ${name}`}
      onClick={() => saveJob(board, url)}
    >
      Save job
    </Button>
  ) : null;
}
