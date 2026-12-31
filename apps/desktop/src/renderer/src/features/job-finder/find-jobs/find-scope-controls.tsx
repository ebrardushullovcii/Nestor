import {
  JOB_FIT_BANDS,
  type JobSort,
  type SavedJobReview,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";

export const POSTING_DATES = {
  all: "All dates",
  week: "Past 7 days",
  month: "Past 30 days",
  older: "Over 30 days",
  undated: "Undated",
} as const;
export type PostingDateChoice = keyof typeof POSTING_DATES;
export interface FindJobsToolbarProps {
  review?: SavedJobReview | undefined;
  scopeFilters: number;
  fitDetails: string;
  latest?: { on: boolean; toggle: () => void } | undefined;
  onClearFilters: () => void;
  postingDate?:
    | {
        choice: PostingDateChoice;
        onChange: (choice: PostingDateChoice) => void;
      }
    | undefined;
  onReview?: (value: SavedJobReview | undefined) => void;
  text: string;
  onText: (text: string) => void;
  sort: JobSort;
  sorts: readonly JobSort[];
  onSort: (sort: JobSort) => void;
  /** Null hides the fit floor control (tabs other than Found). */
  fitFloor: { floor: number | null; requested: number | null } | null;
  onFloor: (floor: number | null) => void;
}
export function renderFindScopeControls(props: FindJobsToolbarProps) {
  if (!props.review || !props.onReview) return null;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <SegmentedControl<SavedJobReview>
        className="flex-wrap"
        label="Review saved jobs"
        onValueChange={props.onReview}
        options={[
          {
            value: "all",
            label: "All fits",
            title:
              "Every job in Found, including jobs below your usual fit filter",
          },
          {
            value: "changes",
            label: "Changes",
            title: "Jobs whose score or explanation changed",
          },
          {
            value: "new_good",
            label: "Newly Good",
            title: `Jobs that rose from below ${JOB_FIT_BANDS.good} to Good fit or better`,
          },
          {
            value: "unconfirmed",
            label: "Eligibility unclear",
            title:
              "Jobs whose latest saved assessment leaves eligibility open, at any score",
          },
        ]}
        value={props.review}
      />
      <Button
        type="button"
        size="toolbar"
        variant="ghost"
        onClick={() => props.onReview?.(undefined)}
      >
        Back to Found
      </Button>
    </div>
  );
}
