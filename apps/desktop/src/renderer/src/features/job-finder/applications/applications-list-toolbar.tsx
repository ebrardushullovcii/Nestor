import type { Dispatch, SetStateAction, ReactNode } from "react";
import { type TrackerSort } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import type { FilterState } from "./application-list-filter";

export function ApplicationsListToolbar({
  naming,
  searchInput,
  setFilter,
  filter,
  filterTools,
}: {
  naming: string | null;
  searchInput: ReactNode;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  filter: FilterState;
  filterTools: ReactNode;
}) {
  return (
    <div
      className={cn(
        "@container/apptools flex min-w-0 flex-1 items-center gap-1.5",
        naming === null ? "flex-nowrap" : "flex-wrap",
      )}
    >
      {searchInput}
      <select
        aria-label="Sort"
        className="h-8 shrink-0 rounded-(--radius-field) border border-(--control-border) bg-card px-2 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
        onChange={(event) =>
          setFilter((f) => ({
            ...f,
            sort: event.target.value as TrackerSort,
          }))
        }
        value={filter.sort}
      >
        <option value="recent">Latest change</option>
        <option value="applied">Newest applied</option>
        <option value="next">Next up</option>
      </select>
      {filterTools}
    </div>
  );
}
