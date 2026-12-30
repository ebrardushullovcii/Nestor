import type { Dispatch, SetStateAction } from "react";
import { Input } from "@renderer/components/ui/input";
import type { FilterState } from "./application-list-filter";
import { FILTER_ID } from "./application-view-preferences";

export function applicationSearchInput({
  setFilter,
  filter,
}: {
  setFilter: Dispatch<SetStateAction<FilterState>>;
  filter: FilterState;
}) {
  // Compact min-w + short "Filter…" placeholder keeps all 5 controls on a
  // single row without mid-glyph placeholder clipping at 1050×760 or 1280×720.
  const searchInput = (
    <Input
      aria-label="Find an application"
      className="min-w-20 flex-1"
      data-list-search
      id={FILTER_ID}
      onChange={(event) =>
        setFilter((f) => ({ ...f, text: event.target.value }))
      }
      placeholder="Filter…"
      size="toolbar"
      title="Filter by company or role"
      type="search"
      value={filter.text}
    />
  );

  return { searchInput };
}
