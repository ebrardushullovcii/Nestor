import type { useShortlistTab } from "../../list/use-shortlist-tab";
import { useState } from "react";
import { usePrefetchResumes } from "../../resume/loading/resume-view-cache";
import { useResume } from "../../resume/use-resume";

export function useShortlistResumeSelection({
  activeId,
  list,
}: {
  activeId: number | null;
  list: ReturnType<typeof useShortlistTab>["list"];
}) {
  const view = useResume(activeId);
  usePrefetchResumes(list.rows, activeId, !list.loading);
  const [displayedJobId, setDisplayedJobId] = useState<number | null>(null);
  const visualActiveId =
    activeId !== null &&
    displayedJobId !== null &&
    list.rows.some((row) => row.id === displayedJobId)
      ? displayedJobId
      : activeId;

  return { view, displayedJobId, setDisplayedJobId, visualActiveId };
}
