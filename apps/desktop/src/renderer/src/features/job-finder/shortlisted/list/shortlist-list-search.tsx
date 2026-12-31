import type { LinkedShortlistRow } from "../shortlist-screen-model";
import type { ShortlistedSort } from "./use-shortlist-tab";
import { ListSearch, ListSort, ListTools } from "../../lists/list-tools";
import { ShortlistStatusFilter } from "./shortlist-status-filter";
import type { ComponentProps } from "react";

export const FILTER_ID = "shortlisted-filter";

interface ShortlistListSearchProps {
  setText: (value: string) => void;
  text: string;
  setLinkedRow: (value: LinkedShortlistRow | null) => void;
  setSort: (sort: ShortlistedSort) => void;
  sort: ShortlistedSort;
  counts: ComponentProps<typeof ShortlistStatusFilter>["counts"];
  shortlistStatus: ComponentProps<typeof ShortlistStatusFilter>["value"];
  setShortlistStatus: ComponentProps<typeof ShortlistStatusFilter>["onChange"];
}

export function ShortlistListSearch(props: ShortlistListSearchProps) {
  return (
    <ListTools>
      <ListSearch
        label="Find a shortlisted job"
        id={FILTER_ID}
        onChange={props.setText}
        placeholder="Filter jobs"
        value={props.text}
      />
      <ShortlistStatusFilter
        counts={props.counts}
        value={props.shortlistStatus}
        onChange={props.setShortlistStatus}
      />
      <ListSort
        label="Sort shortlisted jobs"
        onChange={(next) => {
          props.setLinkedRow(null);
          props.setSort(next);
        }}
        options={[
          { value: "best_fit", label: "Best fit" },
          { value: "recent", label: "Recent" },
        ]}
        value={props.sort}
      />
    </ListTools>
  );
}
