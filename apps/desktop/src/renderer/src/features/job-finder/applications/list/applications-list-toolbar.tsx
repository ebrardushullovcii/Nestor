import { ListSearch, ListSort, ListTools } from "../../lists";
import type { ReactNode } from "react";
import {
  FILTER_ID,
  type useApplicationsView,
} from "./application-view-preferences";

export function ApplicationsListToolbar({
  view,
  filters,
}: {
  view: ReturnType<typeof useApplicationsView>;
  filters: ReactNode;
}) {
  const { filter, setFilter } = view;
  return (
    <ListTools>
      <ListSearch
        id={FILTER_ID}
        label="Find an application"
        placeholder="Filter applications"
        title="Filter by company or role"
        onChange={(text) => setFilter((current) => ({ ...current, text }))}
        value={filter.text}
      />
      {filters}
      <ListSort
        label="Sort"
        onChange={(sort) => setFilter((current) => ({ ...current, sort }))}
        options={[
          { value: "recent", label: "Latest change" },
          { value: "applied", label: "Newest applied" },
          { value: "next", label: "Next up" },
        ]}
        value={filter.sort}
      />
    </ListTools>
  );
}
