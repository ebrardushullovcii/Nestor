import type { Dispatch, SetStateAction, ReactNode } from "react";
import { ListEmpty } from "../../lists/status/list-empty";
import { type FilterState, NO_FILTER } from "./application-list-filter";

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
