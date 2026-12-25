import {
  JOB_FIT_BANDS,
  type JobRow,
  type JobSort,
  type SavedJobReview,
} from "@nestor/contracts";
import { X } from "lucide-react";
import { memo, useMemo } from "react";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import {
  Fit,
  ListRowFrame,
  describeAge,
  describeDay,
  describeFullDay,
  describeEmployerPacing,
  describeFit,
  describeWhere,
  type ListRowState,
} from "@renderer/features/job-lists";

const SORT_LABEL: Record<JobSort, string> = {
  best_fit: "Best fit",
  newest: "Newest found",
  posted: "Newest posted",
  recent: "Recently moved",
};

export const FIND_JOBS_FILTER_SELECTOR = "[data-find-jobs-filter]";

const POSTING_DATES = {
  all: "All dates",
  week: "Past 7 days",
  month: "Past 30 days",
  older: "Over 30 days",
  undated: "Undated",
} as const;
export type PostingDateChoice = keyof typeof POSTING_DATES;

/** A fit floor in words: "Good fit" for 65, "Strong fit" for 85. */
export function describeFloor(floor: number): string {
  if (floor >= JOB_FIT_BANDS.strong) return "Strong fit";
  if (floor >= JOB_FIT_BANDS.good) return "Good fit";
  return `Fit ${floor}`;
}

/** The fit floors offered in the list, from widest to narrowest. */
const FLOOR_CHOICES = [
  {
    value: "any",
    label: "Any fit",
    title: "Show every found job, whatever its fit.",
  },
  {
    value: String(JOB_FIT_BANDS.good),
    label: "Good+",
    title: `Show good fits and up (scored ${JOB_FIT_BANDS.good} or more). Jobs not scored yet join once they are.`,
  },
  {
    value: String(JOB_FIT_BANDS.strong),
    label: "Strong",
    title: `Show strong fits only (scored ${JOB_FIT_BANDS.strong} or more). Jobs not scored yet join once they are.`,
  },
] as const satisfies readonly SegmentedControlOption<string>[];

/**
 * One Find jobs row in two lines: the title (up to 2 lines) with its fit,
 * then the employer and place (kept visible ahead of the fit reason), with
 * the age at the line's end. Where it was listed lives in the details.
 * Memoized, so a J press re-renders only the row it leaves and the row it
 * opens; the handlers must be stable.
 */
export const FindJobsRow = memo(function FindJobsRow(
  props: ListRowState & {
    row: JobRow;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
  },
) {
  const { row } = props;
  const content = useMemo(() => {
    const before = row.previousFitScore;
    const scoreChanged = before !== undefined && before !== row.fitScore;
    // One date format down the column: "Posted Dec 17" when the listing
    // gave its date, "Found Dec 3" when only the day Nestor saw it is known.
    const postedDay = describeDay(row.postedAt);
    const foundDay = postedDay ? null : describeDay(row.foundAt);
    const age = postedDay
      ? `Posted ${postedDay}`
      : foundDay
        ? `Found ${foundDay}`
        : null;
    const ageTitle = postedDay
      ? `Posted ${describeFullDay(row.postedAt)} (${describeAge(row.postedAt)})`
      : foundDay
        ? `Found ${describeFullDay(row.foundAt)} (${describeAge(row.foundAt)}) · Posting date unknown`
        : undefined;
    const fitLabel =
      row.fitScore !== null && row.fitStale
        ? "Earlier score"
        : describeFit(row.fitScore, row.stage).label;
    const sources = row.matchingSourceLabels?.join(", ");
    const notice = [
      row.eligibilityUnconfirmed && "Eligibility unclear",
      describeEmployerPacing(row),
    ].filter(Boolean).join(" · ");
    // Employer and location always lead the meta line so weekly-limit or
    // eligibility qualifiers never push the company name out of sight.
    const withNotice = (text: string) =>
      notice && text ? `${text} · ${notice}` : text || notice;
    const reason = row.stageNote
      ? row.hideOwner === "ineligible_listing"
        ? `Hidden automatically · ${row.stageNote}`
        : `Hidden by the search: ${row.stageNote}`
      : (row.fitSummary ?? row.salaryText ?? "");
    return {
      // The title line is the title and its fit, nothing else: the age
      // waits at the end of the line under it. A narrower row drops the age
      // first and keeps the fit word ("Good fit") to about 320px; only
      // below that does the fit read as score and marks alone.
      badge: (
        <span className="inline-flex items-center gap-1.5">
          {scoreChanged ? (
            <span className="whitespace-nowrap text-(length:--text-small) tabular-nums text-foreground-muted">
              {before} →
            </span>
          ) : null}
          <Fit
            labelClassName="sr-only @[22rem]/row:not-sr-only"
            score={row.fitScore}
            stage={row.stage}
            stale={row.fitStale === true}
          />
        </span>
      ),
      metaTrailing: age ? (
        <span
          className="hidden shrink-0 whitespace-nowrap text-(length:--text-small) text-foreground-soft @[30rem]/row:inline"
          data-row-age
          title={ageTitle}
        >
          {age}
        </span>
      ) : null,
      nameParts: {
        badge:
          row.fitScore === null
            ? fitLabel
            : `${scoreChanged ? `from ${before} to ` : ""}${row.fitScore}, ${fitLabel}`,
        trailing: age,
      },
      meta: withNotice(describeWhere(row)),
      metaMinimum: withNotice(
        [row.company.trim(), row.location.trim()].filter(Boolean).join(" · "),
      ),
      metaReason: sources ? `Via ${sources}` : reason || undefined,
      metaReasonShort:
        !sources && !row.stageNote && row.fitSummary
          ? (row.fitShort ?? null)
          : null,
    };
  }, [row]);
  return (
    <ListRowFrame
      active={props.active}
      checked={props.checked}
      last={props.last}
      exiting={props.exiting}
      motion={props.motion}
      index={props.index}
      measureRef={props.measureRef}
      setSize={props.setSize}
      top={props.top}
      badge={content.badge}
      metaTrailing={content.metaTrailing}
      id={row.id}
      nameParts={content.nameParts}
      meta={content.meta}
      metaMinimum={content.metaMinimum}
      metaReason={content.metaReason}
      metaReasonShort={content.metaReasonShort}
      onActivate={props.onActivate}
      onToggle={props.onToggle}
      title={row.title}
    />
  );
});

/**
 * Filter, the fit floor and the sort, above the rows. The fit floor is the
 * one fit control on Find jobs: it decides which found jobs the list shows,
 * and the next search records it as how picky it was.
 */
export const FindJobsToolbar = memo(function FindJobsToolbar(props: {
  review?: SavedJobReview | undefined;
  sourceScope?: { labels: string[]; clear: () => void } | undefined;
  companyScope?: { company: string; clear: () => void } | undefined;
  postingDate?: {
    choice: PostingDateChoice;
    onChange: (choice: PostingDateChoice) => void;
  } | undefined;
  onReview?: (value: SavedJobReview | undefined) => void;
  text: string;
  onText: (text: string) => void;
  sort: JobSort;
  sorts: readonly JobSort[];
  onSort: (sort: JobSort) => void;
  /** Null hides the fit floor control (tabs other than Found). */
  fitFloor: { floor: number | null; requested: number | null } | null;
  onFloor: (floor: number | null) => void;
}) {
  const floor = props.fitFloor?.floor ?? null;
  const floorValue = floor === null ? "any" : String(floor);
  const requestedValue = String(props.fitFloor?.requested ?? "any");
  const switching = requestedValue !== floorValue;
  // A floor the assistant set that is not one of the three still shows.
  const floorOptions: readonly SegmentedControlOption<string>[] =
    floor === null ||
    FLOOR_CHOICES.some((choice) => choice.value === floorValue)
      ? FLOOR_CHOICES
      : [
          ...FLOOR_CHOICES,
          {
            value: floorValue,
            label: `${floor}+`,
            title: `Show jobs scored ${floor} or more.`,
          },
        ];
  // The fit floor and the sort keep their whole labels and travel together:
  // when the row is too narrow for both beside the filter (a narrow list, or
  // larger text), they wrap as a pair under a full-width filter, never one
  // control alone and never a sort squeezed to "E". Both rows then end at
  // the same right edge. In a window of 64rem and more (1024px at the
  // default text size) the sort is as wide as the choice it shows, so the
  // filter, the floor and the sort share one row at 1024 and up; with larger
  // text (a narrower window in rem) it keeps its longest choice's width.
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      {props.sourceScope ? (
        <div className="flex w-full min-w-0 items-center gap-2 text-(length:--text-small)">
          <span
            className="min-w-0 flex-1 truncate"
            title={props.sourceScope.labels.join(", ")}
          >
            All dates ·{" "}
            {props.sourceScope.labels.join(", ") || "Selected sites"}
          </span>
          <Button
            type="button"
            size="toolbar"
            variant="ghost"
            onClick={props.sourceScope.clear}
          >
            Clear site filter
          </Button>
        </div>
      ) : null}
      {props.companyScope ? (
        <div
          className="flex w-full min-w-0 items-center gap-2 text-(length:--text-small)"
          data-company-filter-bar
        >
          <span className="min-w-0 flex-1 truncate">
            Employer:{" "}
            <strong className="font-medium text-foreground">
              {props.companyScope.company}
            </strong>
          </span>
          <Button
            aria-label={`Clear employer filter ${props.companyScope.company}`}
            onClick={props.companyScope.clear}
            size="xs"
            type="button"
            variant="outline"
          >
            <X aria-hidden="true" />
            All employers
          </Button>
        </div>
      ) : null}
      {props.review && props.onReview ? (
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
      ) : null}
      <Input
        aria-label={props.review ? "Search saved jobs" : "Filter jobs"}
        // Takes nearly all the free room while the pair sits beside it;
        // wrapped, the pair below takes its row's room (the sort grows).
        className="min-w-32 flex-[999_1_0%]"
        data-find-jobs-filter
        data-list-search
        onChange={(event) => props.onText(event.target.value)}
        maxLength={200}
        placeholder={
          props.review ? "Search descriptions and fit history  /" : "Filter  /"
        }
        size="toolbar"
        title={
          props.review
            ? "Search titles, companies, places, full descriptions and past fit explanations  /"
            : "Filter by title, company or place  /"
        }
        value={props.text}
      />
      {props.postingDate ? (
        <select
          aria-label="Filter by posting date"
          className="h-8 shrink-0 rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground field-sizing-content"
          data-find-jobs-dates
          onChange={(event) => props.postingDate?.onChange(event.target.value as PostingDateChoice)}
          title="Filter saved jobs by the published date. Undated jobs have no posting date."
          value={props.postingDate.choice}
        >
          {Object.entries(POSTING_DATES).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      ) : null}
      <div className="flex min-w-0 grow flex-wrap items-center gap-2">
        {props.fitFloor ? (
          <SegmentedControl
            className="shrink-0"
            data-find-jobs-fit-floor
            // Sliding across Good+ on the way to Strong would paint a
            // different fit over the new counts. Only ease the label color.
            segmentClassName="data-[thumb-glide]:before:transform-none!"
            aria-busy={switching || undefined}
            // The switcher ignores the selected button. During a read it
            // also lets the person go back to the floor still on screen.
            onClick={(event) => {
              if (
                switching &&
                event.target instanceof Element &&
                event.target.closest('button[aria-pressed="true"]')
              ) {
                props.onFloor(floor);
              }
            }}
            label="Show fit"
            onValueChange={(value) =>
              props.onFloor(value === "any" ? null : Number(value))
            }
            options={
              switching
                ? floorOptions.map((option) =>
                    option.value === requestedValue
                      ? {
                          ...option,
                          label: (
                            <span className="text-foreground underline underline-offset-4">
                              {option.label}
                            </span>
                          ),
                        }
                      : option,
                  )
                : floorOptions
            }
            value={floorValue}
          />
        ) : null}
        <select
          aria-label="Sort"
          // With larger text, as wide as its longest choice, so picking one
          // never resizes it; in a wide window, as wide as its choice.
          className="h-8 shrink-0 grow rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground window-wide:field-sizing-content"
          data-find-jobs-sort
          onChange={(event) => props.onSort(event.target.value as JobSort)}
          value={props.sort}
        >
          {props.sorts.map((sort) => (
            <option key={sort} value={sort}>
              {SORT_LABEL[sort]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
});
