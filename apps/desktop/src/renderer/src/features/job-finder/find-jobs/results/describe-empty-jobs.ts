import {
  JOB_FIT_BANDS,
  type JobStageCounts,
  type SavedJobReview,
  type TriageStage,
} from "@nestor/contracts";
import { STAGE_LABEL } from "../../lists";
import type { PausedSearch } from "../../shared/notices/paused-search";
import type { emptyFitReason } from "../fit/empty-fit";
import { describeFloor } from "./find-jobs-list";
import type { useFindRoute } from "../use-find-route";

type EmptyJobs = {
  dateFiltered: boolean;
  counts: JobStageCounts;
  scoped: boolean;
  review: SavedJobReview | undefined;
  stage: TriageStage;
  text: string;
  paused: PausedSearch | null;
  status: ReturnType<typeof useFindRoute>["status"];
  sortedJobs: number;
  siteTotal: number | null;
  filtered: boolean;
  total: number;
  companyFilter: string | null;
  floor: number | null;
  emptyFit: boolean;
  fitReason: ReturnType<typeof emptyFitReason>;
};
export function describeEmptyJobs(input: EmptyJobs) {
  const { dateFiltered, counts, scoped, review, stage, text, filtered, total } =
    input;
  if (dateFiltered && counts.found > 0)
    return [
      "No jobs match these filters",
      "Keep your other filters and include jobs from all dates and searches.",
    ];
  if (scoped && review === "all" && !text.trim())
    return [
      "No saved jobs from these sites in Found",
      "This view includes all dates. Shortlisted and hidden jobs stay in their tabs.",
    ];
  if (review && !text.trim() && counts.found > 0)
    return describeEmptyReview(review);
  if (stage === "found" && counts.found === 0) return describeEmptyFound(input);
  return filtered && total === 0
    ? describeEmptyFilter(input)
    : [
        stage === "shortlisted" ? "Nothing shortlisted" : "Nothing hidden",
        stage === "shortlisted"
          ? "Press S on a job in Found."
          : "Jobs you hide, and ones a search skipped, show up here.",
      ];
}
function describeEmptyReview(review: SavedJobReview) {
  return review === "new_good"
    ? [
        "No newly good fits yet",
        `Jobs appear here when their score rises from below ${JOB_FIT_BANDS.good} to Good fit or better.`,
      ]
    : review === "unconfirmed"
      ? [
          "No open eligibility questions in these results",
          "This view shows jobs whose latest saved assessment leaves a location or work requirement unclear.",
        ]
      : [
          "No fit changes yet",
          "Select jobs in All fits and re-score them to compare their scores and reasons.",
        ];
}
function describeEmptyFound({
  paused,
  status,
  sortedJobs,
  siteTotal,
}: EmptyJobs) {
  return paused
    ? [`Search paused: ${paused.reason}`, paused.next]
    : (status.progress?.failed ?? 0) > 0 ||
        (status.search?.state === "failed" && !status.progress?.needsYou)
      ? [
          "Some sites could not be read",
          "Open What each site found above to see why, fix their URLs or search again.",
        ]
      : (status.progress?.needsYou ?? 0) > 0
        ? [
            "Some sites need you",
            "Open Needs you to sign in or finish verification, then retry those sites.",
          ]
        : sortedJobs > 0
          ? ["All caught up", "There are no jobs left to sort in Found."]
          : siteTotal === 0
            ? [
                "Add a job site first",
                "Add a careers page or job board above, or ask the Assistant to find sites for your profile.",
              ]
            : ["No jobs yet", "Pick how to search above and press Search."];
}
function describeEmptyFilter({
  companyFilter,
  text,
  stage,
  floor,
  emptyFit,
  fitReason,
}: EmptyJobs) {
  return [
    companyFilter && text.trim() !== ""
      ? `No ${STAGE_LABEL[stage].toLowerCase()} jobs at ${companyFilter} matching “${text.trim()}”`
      : companyFilter
        ? `No ${STAGE_LABEL[stage].toLowerCase()} jobs at ${companyFilter}`
        : text.trim() === "" && stage === "found" && floor !== null
          ? `No found jobs at ${describeFloor(floor).toLowerCase()} or better`
          : `No ${STAGE_LABEL[stage].toLowerCase()} jobs match “${text.trim()}”`,
    emptyFit ? fitReason.detail : null,
  ];
}
