import {
  estimateRemainingFitRoom,
  FitText,
  observedElementWidth,
  reasonLines,
} from "@renderer/components/ui/fit-text";
import { cn } from "@renderer/lib/cn";
import { memo, useMemo, type ReactNode } from "react";
import {
  jobFinderListRowBadgeSlotClassName,
  jobFinderListRowLinesClassName,
  jobFinderListRowMetaClassName,
  jobFinderListRowStatusClassName,
  jobFinderListRowTitleClassName,
  jobFinderListRowTitleLineClassName,
} from "./list-row";
import { ListRowMeta } from "./list-row-meta";

/** "Employer · Place · Mode", then without its last parts, down to the employer. */
function metaLines(meta: string, minimum?: string): string[] {
  const lines = [meta];
  const floor = minimum?.length ?? 0;
  let end = meta.lastIndexOf(" · ");
  while (end > 0 && end >= floor) {
    lines.push(meta.slice(0, end));
    end = meta.lastIndexOf(" · ", end - 1);
  }
  return lines;
}

/** The meta's room on a row's second line: at most half of it. */
function halfTheLine(box: HTMLElement): number {
  return observedElementWidth(box.parentElement) / 2;
}
function watchMetaRoom(box: HTMLElement) {
  return [box.parentElement];
}
const LIST_ROW_COMPACT_LINES_CLASS =
  "group-data-[density=compact]/list:gap-0.5";

export const LIST_ROW_LINES_CLASS = cn(
  jobFinderListRowLinesClassName,
  LIST_ROW_COMPACT_LINES_CLASS,
);
const LIST_ROW_META_FLEX_CLASS = cn(jobFinderListRowMetaClassName, "flex-1");
const LIST_ROW_META_MIN_CLASS = cn(
  jobFinderListRowMetaClassName,
  "min-h-[1lh]",
);
const LIST_ROW_STATUS_CLASS = cn(
  jobFinderListRowStatusClassName,
  "flex-1 text-foreground-soft",
);
export const ListRowBody = memo(function ListRowBody(props: {
  title: string;
  badge?: ReactNode;
  titleLead?: ReactNode;
  meta: string;
  metaMinimum?: string | undefined;
  metaReason?: string | undefined;
  metaReasonShort?: string | null | undefined;
  metaTrailing?: ReactNode;
  status?: ReactNode;
  trailing?: ReactNode;
}) {
  const metaCandidates = useMemo(
    () => (props.metaReason ? metaLines(props.meta, props.metaMinimum) : null),
    [props.meta, props.metaMinimum, props.metaReason],
  );
  const reasonCandidates = useMemo(
    () =>
      props.metaReason
        ? reasonLines(props.metaReason, props.metaReasonShort)
        : null,
    [props.metaReason, props.metaReasonShort],
  );
  const initialReasonRoom = useMemo(
    () =>
      metaCandidates
        ? () =>
            estimateRemainingFitRoom(
              halfTheLine,
              metaCandidates,
              jobFinderListRowMetaClassName,
            )
        : undefined,
    [metaCandidates],
  );
  return (
    <div className={LIST_ROW_LINES_CLASS}>
      <div className={jobFinderListRowTitleLineClassName}>
        {props.titleLead ? (
          <span className="flex min-w-0 items-center gap-2">
            {props.titleLead}
            <strong
              className={jobFinderListRowTitleClassName}
              title={props.title}
            >
              {props.title}
            </strong>
          </span>
        ) : (
          <strong
            className={jobFinderListRowTitleClassName}
            title={props.title}
          >
            {props.title}
          </strong>
        )}
        {props.badge ? (
          <div className={jobFinderListRowBadgeSlotClassName}>
            {props.badge}
          </div>
        ) : null}
      </div>
      {props.metaReason ? (
        <div className="flex min-h-[1lh] min-w-0 items-baseline gap-3 text-(length:--text-small)">
          <span
            className="flex min-w-0 flex-1 items-baseline"
            title={`${props.meta} · ${props.metaReason}`}
          >
            {/* Drop the place first. If even the employer needs more
                than half the line, give it priority over the reason.
                Leave space to measure the reason again on resize. */}
            <FitText
              boxClassName="max-w-1/2 shrink-0 data-[fit-overflow]:max-w-[calc(100%-1.5rem)]"
              candidates={metaCandidates!}
              className={jobFinderListRowMetaClassName}
              keepShortest
              room={halfTheLine}
              title={null}
              watch={watchMetaRoom}
            />
            <span
              aria-hidden="true"
              className="shrink-0 px-1 text-foreground-soft [&:has(+[data-fit-none])]:invisible"
            >
              ·
            </span>
            <FitText
              candidates={reasonCandidates!}
              className={jobFinderListRowMetaClassName}
              initialRoom={initialReasonRoom}
              title={null}
            />
          </span>
          {props.metaTrailing}
        </div>
      ) : props.metaTrailing ? (
        <div className="flex min-h-[1lh] min-w-0 items-baseline gap-3 text-(length:--text-small)">
          <ListRowMeta className={LIST_ROW_META_FLEX_CLASS} meta={props.meta} />
          {props.metaTrailing}
        </div>
      ) : props.meta ? (
        <ListRowMeta className={LIST_ROW_META_MIN_CLASS} meta={props.meta} />
      ) : null}
      {props.status !== undefined || props.trailing !== undefined ? (
        <div className="flex min-h-6 min-w-0 items-center gap-3 leading-5">
          <span className={LIST_ROW_STATUS_CLASS}>{props.status}</span>
          {props.trailing ? (
            <span className="inline-flex shrink-0 items-center text-(length:--text-small) text-foreground-soft">
              {props.trailing}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
