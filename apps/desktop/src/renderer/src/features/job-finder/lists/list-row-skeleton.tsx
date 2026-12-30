import { cn } from "@renderer/lib/cn";
import {
  jobFinderListRowClassName,
  jobFinderListRowTitleLineClassName,
} from "./list-row";
import { LIST_ROW_LINES_CLASS } from "./list-row-body";
import { LIST_ROW_COMPACT_PAD_CLASS } from "./list-row-frame";

const SKELETON_WIDTHS = [
  ["w-3/5", "w-2/5", "w-3/4"],
  ["w-1/2", "w-1/3", "w-2/3"],
  ["w-2/3", "w-2/5", "w-1/2"],
  ["w-2/5", "w-1/4", "w-3/5"],
] as const;

/**
 * A loading row laid out line for line like `ListRowFrame`: the same box,
 * padding, divider and line heights, so the rows that replace it land
 * exactly where it was.
 */
export function ListRowSkeleton(props: { index: number; lines?: 2 | 3 }) {
  const [title, meta, status] =
    SKELETON_WIDTHS[props.index % SKELETON_WIDTHS.length]!;
  const lines = props.lines ?? 3;
  return (
    <li aria-hidden="true" className="min-w-0" data-list-row-skeleton>
      <div
        className={cn(
          jobFinderListRowClassName,
          LIST_ROW_COMPACT_PAD_CLASS,
          "border-solid group-data-[selecting=true]/list:pl-11",
        )}
      >
        <div className={LIST_ROW_LINES_CLASS}>
          <div className={jobFinderListRowTitleLineClassName}>
            <div className="flex min-h-[1lh] min-w-0 flex-1 items-center text-(length:--text-heading-3)">
              <span className={cn("skeleton block h-[0.75em]", title)} />
            </div>
            <span className="skeleton block h-5 w-16 shrink-0 self-center" />
          </div>
          <div className="flex min-h-[1lh] items-center text-(length:--text-small)">
            <span
              className={cn(
                "skeleton block h-[0.8em]",
                lines === 2 ? status : meta,
              )}
            />
          </div>
          {lines === 3 ? (
            <div className="flex min-h-5 items-center gap-3 leading-5">
              <span className={cn("skeleton block h-3", status)} />
              <span className="skeleton ml-auto block h-3 w-20" />
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}
