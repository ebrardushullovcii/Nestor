import { type JobStageCounts, type ShortlistedPage } from "@nestor/contracts";

/**
 * The sidebar's "to review" count leaves out the jobs Apply already handles.
 * The To review tab counts the same, and names the ones it still lists.
 */
export function shortlistTabCounts(counts: ShortlistedPage["counts"]) {
  const toReview =
    (counts as JobStageCounts).shortlistedToReview ?? counts.shortlisted;
  return {
    toReview,
    withApply: Math.max(0, counts.shortlisted - toReview),
  };
}
