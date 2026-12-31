import type { useShortlistTab } from "../list/use-shortlist-tab";
import type { useResume } from "../resume/use-resume";
import { type ShortlistedRow } from "@nestor/contracts";
import { useRef } from "react";

export function useDisplayedShortlistRow({
  list,
  activeId,
  view,
}: {
  list: ReturnType<typeof useShortlistTab>["list"];
  activeId: number | null;
  view: ReturnType<typeof useResume>;
}) {
  const activeRow = list.rows.find((row) => row.id === activeId);
  const lastDisplayedRowRef = useRef<ShortlistedRow | undefined>(undefined);
  // Keep ResumePane's row-derived notices (application failure, employer Needs you)
  // matched to `view.job.id` across list reloads or filter switches so banners
  // never flicker out for a frame and reflow CompactNoteStrip / the paper.
  const displayedRow =
    (view.job ? list.rows.find((row) => row.id === view.job!.id) : activeRow) ??
    (view.job && lastDisplayedRowRef.current?.id === view.job.id
      ? lastDisplayedRowRef.current
      : undefined);
  if (displayedRow) lastDisplayedRowRef.current = displayedRow;
  // Explicit selections and exclusions only come from loaded rows.

  return { activeRow, displayedRow };
}
