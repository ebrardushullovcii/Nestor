import { JOB_FIT_BANDS, type JobRow } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { memo, useMemo } from "react";
import {
  Fit,
  ListRowFrame,
  describeAge,
  describeDay,
  describeEmployerPacing,
  describeFit,
  describeFullDay,
  describeWhere,
  type ListRowState,
} from "../lists";
import type {
  FindJobsToolbarProps,
  PostingDateChoice,
} from "./find-scope-controls";
import { POSTING_DATES, renderFindScopeControls } from "./find-scope-controls";
import { renderFindSortAndFloor } from "./find-sort-and-floor";

export const FIND_JOBS_FILTER_SELECTOR = "[data-find-jobs-filter]";
export function describeFloor(floor: number): string {
  if (floor >= JOB_FIT_BANDS.strong) return "Strong fit";
  if (floor >= JOB_FIT_BANDS.good) return "Good fit";
  return `Fit ${floor}`;
}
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
  const content = useMemo(() => describeFindRow(row), [row]);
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

function describeFindRow(row: JobRow) {
  const before = row.previousFitScore;
  const scoreChanged = before !== undefined && before !== row.fitScore;
  const { age, ageTitle } = describeRowAge(row);
  const fitLabel =
    row.fitScore !== null && row.fitStale
      ? "Earlier score"
      : describeFit(row.fitScore, row.stage).label;
  const sources = row.matchingSourceLabels?.join(", ");
  const notice = [
    row.eligibilityUnconfirmed && "Eligibility unclear",
    describeEmployerPacing(row),
  ]
    .filter(Boolean)
    .join(" · ");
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
}

/**
 * Filter, the fit floor and the sort, above the rows. The fit floor is the
 * one fit control on Find jobs: it decides which found jobs the list shows,
 * and the next search records it as how picky it was.
 */
export const FindJobsToolbar = memo(function FindJobsToolbar(
  props: FindJobsToolbarProps,
) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      {renderFindScopeControls(props)}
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
          onChange={(event) =>
            props.postingDate?.onChange(event.target.value as PostingDateChoice)
          }
          title="Filter saved jobs by the published date. Undated jobs have no posting date."
          value={props.postingDate.choice}
        >
          {Object.entries(POSTING_DATES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      ) : null}
      {renderFindSortAndFloor({ props })}
    </div>
  );
});

function describeRowAge(row: JobRow) {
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
  return { age, ageTitle };
}
