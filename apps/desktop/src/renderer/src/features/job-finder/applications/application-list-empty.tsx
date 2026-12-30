import type { Dispatch, SetStateAction, ReactNode } from "react";
import { ListEmpty } from "../lists/list-empty";
import { type FilterState, NO_FILTER } from "./application-list-filter";

import type { useApplicationsList } from "./use-applications-list";

export function ApplicationListEmpty({
  filter,
  setFilter,
  total,
  emptyApplications,
}: {
  filter: FilterState;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  total: number;
  emptyApplications: ReactNode;
}) {
  return filter.archived ? (
    <ListEmpty
      action={{
        label: "Show active applications",
        onClick: () =>
          setFilter((current) => ({
            ...NO_FILTER,
            sort: current.sort,
          })),
      }}
      detail="Archived applications keep their receipts, answers, and timeline."
      title="No archived applications"
    />
  ) : total === 0 ? (
    emptyApplications
  ) : (
    <ListEmpty
      action={{
        label: "Clear filters",
        onClick: () =>
          setFilter((current) => ({
            ...NO_FILTER,
            sort: current.sort,
          })),
      }}
      title="No application matches these filters."
    />
  );
}

export function renderApplicationListSummary({
  filter,
  list,
  sentTrackedCount,
}: {
  filter: FilterState;
  list: ReturnType<typeof useApplicationsList>["list"];
  sentTrackedCount: number;
}) {
  return !filter.archived &&
    filter.statuses.length === 0 &&
    !filter.activity &&
    !filter.due &&
    filter.quietForDays === null &&
    !filter.tag &&
    !filter.company &&
    !filter.text.trim() &&
    list.countsKnown &&
    sentTrackedCount > 0 &&
    sentTrackedCount !== list.total ? (
    <span className="tabular-nums">
      {list.total.toLocaleString()}
      {list.totalCapped ? "+" : ""}{" "}
      {list.total === 1 ? "application" : "applications"} ·{" "}
      {sentTrackedCount.toLocaleString()} sent
    </span>
  ) : undefined;
}
