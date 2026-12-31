import { JOB_FIT_BANDS, type SavedJobReview } from "@nestor/contracts";
import { plural, type useJobList } from "../lists";
import { AskAssistantButton } from "../shared/ask-assistant-button";
import type { useFindRoute } from "./use-find-route";

export function renderFindSummaryActions(input: {
  status: ReturnType<typeof useFindRoute>["status"];
  list: ReturnType<typeof useJobList>;
  review: SavedJobReview | undefined;
}) {
  const fitStatus = describeFitWait(input.status);
  return (
    <>
      {renderReviewSummary(input)}
      {fitStatus === null ? null : (
        // Sized to its whole phrase (flex-auto, not flex-1's zero
        // basis): when it does not fit beside the toggles it wraps onto
        // its own line instead of shrinking to "Che…".
        <span className="min-w-0 flex-auto">
          <span className="block" role="status">
            {fitStatus}
          </span>
        </span>
      )}
    </>
  );
}

function describeFitWait(status: ReturnType<typeof useFindRoute>["status"]) {
  const checkingFit = (status.fitChecking ?? 0) - (status.fitRechecking ?? 0);
  const recheckingFit = status.fitRechecking ?? 0; // Live fit progress is already rendered in the search status bar directly
  // above the list (`Checking fit for …`), so the list summary only notes
  // queued/deferred jobs when fit is idle/paused rather than repeating it.
  const fitStatus =
    status.fitRunning === false && checkingFit + recheckingFit > 0
      ? status.fitWaitingOnApply
        ? `${plural(checkingFit + recheckingFit, "job")} waiting to be scored (Apply active)`
        : `${plural(checkingFit + recheckingFit, "job")} waiting to be scored`
      : null;
  return fitStatus;
}

function renderReviewSummary(
  input: Parameters<typeof renderFindSummaryActions>[0],
) {
  const { review, list } = input;
  const eligibilityReview =
    review === "new_good" && !list.loading && !list.error
      ? list.rows.filter((row) => row.eligibilityUnconfirmed)
      : [];
  return review ? (
    <>
      <span>
        {review === "new_good"
          ? `Rose to ${JOB_FIT_BANDS.good}+`
          : review === "changes"
            ? "Score or reasons changed"
            : review === "unconfirmed"
              ? "Eligibility unclear at any score"
              : "All scores"}
      </span>
      <span>Browsing uses no AI</span>
      {eligibilityReview.length > 0 ? (
        <span
          className="mt-1 flex basis-full flex-wrap items-center gap-x-2 gap-y-1"
          data-review-eligibility
        >
          <span>
            {eligibilityReview.length.toLocaleString()} with unclear eligibility
            {list.nextCursor ||
            list.totalCapped ||
            list.total > list.rows.length
              ? ` among ${list.rows.length.toLocaleString()} loaded`
              : ""}
          </span>
          <AskAssistantButton
            label={`Check ${plural(eligibilityReview.length, "job")} with Assistant`}
            mentions={eligibilityReview.map(
              ({ id, title, company, location }) => ({
                kind: "job",
                id: String(id),
                label: [company, title, location]
                  .filter(Boolean)
                  .join(" · ")
                  .slice(0, 300),
              }),
            )}
            prompt="Can I work in each of the jobs attached to this message? Compare my location, relocation choices and work permission with current employer evidence, including hiring regions, time zones and onsite requirements. Distinguish confirmed matches, conflicts and anything still unclear. Give the reason and source for each role. Keep this research read-only."
          />
        </span>
      ) : null}
    </>
  ) : null;
}
