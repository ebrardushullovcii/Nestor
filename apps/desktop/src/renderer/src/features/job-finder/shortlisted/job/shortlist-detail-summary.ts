import type { useResume } from "../resume/use-resume";
import type { ShortlistedRow } from "@nestor/contracts";
import type { useReadingLayout } from "../resume/use-reading-layout";
import type { useShortlistTab } from "../list/use-shortlist-tab";
import { canApplyToJob } from "../../shared/resume/resume-format";

interface ShortlistDetailSummaryInput {
  view: ReturnType<typeof useResume>;
  displayedRow: ShortlistedRow | undefined;
  reading: ReturnType<typeof useReadingLayout>;
  list: ReturnType<typeof useShortlistTab>["list"];
  filtered: boolean;
  bulkReadyTotal: number;
  activeRow: ShortlistedRow | undefined;
  activeId: number | null;
}

export function shortlistDetailSummary({
  view,
  displayedRow,
  reading,
  list,
  filtered,
  bulkReadyTotal,
  activeRow,
  activeId,
}: ShortlistDetailSummaryInput) {
  const eligibilityNote = displayedEligibility(view, displayedRow);
  const showsOnlyReadyJob =
    !reading.sheet &&
    list.total === 1 &&
    !filtered &&
    bulkReadyTotal === 1 &&
    activeRow !== undefined &&
    canApplyToJob(activeRow) &&
    view.job?.id === activeId &&
    !activeRow.application;

  return { eligibilityNote, showsOnlyReadyJob };
}

function displayedEligibility(
  view: ShortlistDetailSummaryInput["view"],
  displayedRow: ShortlistDetailSummaryInput["displayedRow"],
) {
  // Keep eligibility matched to `view.job` (not `activeId`) so the note strip
  // stays synchronized with the displayed job snapshot during switches.
  const openJob = view.job;
  const eligibility = openJob?.fit?.eligibility;
  // A posting check's verdict supersedes the earlier fit's eligibility read,
  // the same way the row marks that fit an "Earlier score".
  const postingVerdict = displayedRow?.resume?.postingResult;
  return (
    openJob?.facts.employerPageLocation?.eligibilityNote ??
    (eligibility &&
    eligibility.assessment !== "compatible" &&
    !openJob?.fitStale &&
    !postingVerdict
      ? eligibility.explanation
      : null)
  );
}
