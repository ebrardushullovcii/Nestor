import type { LinkedShortlistRow } from "./shortlist-screen-model";
import type { ShortlistedSort } from "./use-shortlist-tab";
import type { Dispatch, SetStateAction } from "react";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

export const FILTER_ID = "shortlisted-filter";

interface ShortlistListSearchProps {
  companyFilter: string | null;
  setCompanyFilter: Dispatch<SetStateAction<string | null>>;
  setText: Dispatch<SetStateAction<string>>;
  text: string;
  setLinkedRow: (value: LinkedShortlistRow | null) => void;
  setSort: (sort: ShortlistedSort) => void;
  sort: ShortlistedSort;
}

export function ShortlistListSearch({
  companyFilter,
  setCompanyFilter,
  setText,
  text,
  setLinkedRow,
  setSort,
  sort,
}: ShortlistListSearchProps) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      {companyFilter ? (
        <div
          className="flex w-full min-w-0 items-center gap-2 text-(length:--text-small)"
          data-company-filter-bar
        >
          <span className="min-w-0 flex-1 truncate">
            Employer:{" "}
            <strong className="font-medium text-foreground">
              {companyFilter}
            </strong>
          </span>
          <Button
            aria-label={`Clear employer filter ${companyFilter}`}
            onClick={() => setCompanyFilter(null)}
            size="xs"
            type="button"
            variant="outline"
          >
            <X aria-hidden="true" />
            All employers
          </Button>
        </div>
      ) : null}
      <Input
        aria-label="Find a shortlisted job"
        className="h-8 min-w-28 flex-1"
        data-list-search
        id={FILTER_ID}
        onChange={(event) => setText(event.target.value)}
        placeholder="Find a job  /"
        type="search"
        value={text}
      />
      <select
        aria-label="Sort shortlisted jobs"
        className="h-8 shrink-0 rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground"
        onChange={(event) => {
          setLinkedRow(null);
          setSort(event.target.value === "recent" ? "recent" : "best_fit");
        }}
        value={sort}
      >
        <option value="best_fit">Best fit</option>
        <option value="recent">Recent</option>
      </select>
    </div>
  );
}
