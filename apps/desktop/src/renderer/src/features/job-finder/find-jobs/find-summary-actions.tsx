import {
  JOB_FIT_BANDS,
  type JobStageCounts,
  type SavedJobReview,
  type TriageStage,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import { plural, type useJobList } from "../lists";
import { AskAssistantButton } from "../shared/ask-assistant-button";
import { SummaryPart } from "./find-summary-part";
import type { useFindRoute } from "./use-find-route";

export function renderFindSummaryActions(input: {
  status: ReturnType<typeof useFindRoute>["status"];
  list: ReturnType<typeof useJobList>;
  counts: JobStageCounts;
  stage: TriageStage;
  review: SavedJobReview | undefined;
  showDates: boolean;
  latestOnly: boolean;
  setLatestOnly: Dispatch<SetStateAction<boolean>>;
  normalText: string;
  setReviewText: (text: string) => void;
  setReview: (review: SavedJobReview | undefined) => void;
}) {
  const {
    status,
    counts,
    stage,
    review,
    showDates,
    latestOnly,
    setLatestOnly,
  } = input;
  const fitStatus = describeFitWait(status);
  const hasLatestToggle =
    showDates && Boolean(status.search) && counts.found > 0;
  const hasReviewToggle = !review && stage === "found" && counts.found > 0;
  const hasActionRow =
    hasLatestToggle || Boolean(review) || hasReviewToggle || fitStatus !== null;
  return hasActionRow ? (
    <span className="contents">
      {hasLatestToggle ? (
        <SummaryPart className="shrink-0">
          <Button
            className="px-0 font-medium underline-offset-2"
            data-find-jobs-latest
            onClick={() => setLatestOnly((value) => !value)}
            aria-pressed={latestOnly}
            size="xs"
            title="Filter by when Nestor first found the job, regardless of when the employer posted it"
            type="button"
            variant="link"
          >
            {latestOnly ? "Latest search only · Clear" : "New in latest search"}
          </Button>
        </SummaryPart>
      ) : null}
      {renderReviewSummary(input, hasReviewToggle)}
      {fitStatus === null ? null : (
        // Sized to its whole phrase (flex-auto, not flex-1's zero
        // basis): when it does not fit beside the toggles it wraps onto
        // its own line instead of shrinking to "Che…".
        <SummaryPart className="min-w-0 flex-auto">
          <span className="block" role="status">
            {fitStatus}
          </span>
        </SummaryPart>
      )}
    </span>
  ) : null;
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
  hasReviewToggle: boolean,
) {
  const { review, list, setReviewText, normalText, setReview } = input;
  const eligibilityReview =
    review === "new_good" && !list.loading && !list.error
      ? list.rows.filter((row) => row.eligibilityUnconfirmed)
      : [];
  return review ? (
    <>
      <SummaryPart>
        {review === "new_good"
          ? `Rose to ${JOB_FIT_BANDS.good}+`
          : review === "changes"
            ? "Score or reasons changed"
            : review === "unconfirmed"
              ? "Eligibility unclear at any score"
              : "All scores"}
      </SummaryPart>
      <SummaryPart>Browsing uses no AI</SummaryPart>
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
  ) : hasReviewToggle ? (
    <SummaryPart className="shrink-0">
      <Button
        className="px-0 font-medium underline-offset-2"
        onClick={() => {
          setReviewText(normalText);
          setReview("all");
        }}
        size="xs"
        title="Search every fit level, full descriptions and past fit reasons without using AI"
        type="button"
        variant="link"
      >
        Review saved jobs
      </Button>
    </SummaryPart>
  ) : null;
}
