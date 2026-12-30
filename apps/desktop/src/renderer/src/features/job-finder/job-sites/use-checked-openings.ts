import { useMemo, useState } from "react";

import { useStableOpeningsPager } from "./source-openings";

import type {
  CheckedOpeningsProps as Props,
  OpeningFilter as Filter,
  CheckedOpening as Opening,
} from "./checked-opening-types";
import {
  collectOpenings,
  groupTitles,
  matchingOpenings,
  openingRow,
} from "./checked-opening-model";

const PAGE = 5;

export function useCheckedOpenings({
  sites,
  results,
  opening,
}: Pick<Props, "sites" | "results" | "opening">) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [period, setPeriod] = useState("any");
  const [focus, setFocus] = useState<{
    key: string;
    name: string;
    page: number;
  } | null>(null);
  const [progressMessage, setProgress] = useState("");
  const { picks } = opening;
  const preview = useMemo(
    () => collectOpenings(sites, results),
    [sites, results],
  );
  const { notes, siteStatus, empty } = preview;
  const rows = useMemo(() => {
    // Keep picked rows visible across failed checks or a changed board,
    // without sorting the whole inventory again for each checkbox click.
    const previous: Opening[] = [];
    for (const [key, pick] of picks) {
      const site = preview.boards.get(pick.board);
      if (site && !preview.seen.has(key))
        previous.push({
          ...openingRow(
            site,
            { ...pick.row, unverified: true },
            key,
            pick.checked,
          ),
          previous: true,
        });
    }
    return previous.length ? preview.rows.concat(previous) : preview.rows;
  }, [picks, preview]);
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const { matches, boards, selected, retry } = matchingOpenings(rows, opening, {
    filter,
    terms,
    period,
  });

  const list = groupTitles(
    focus ? matches.filter((m) => m.row.titleGroup === focus.key) : matches,
    !focus && (filter === "all" || filter === "unsaved"),
  );
  const grouped = !focus && list.length < matches.length;
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(list.length / PAGE) - 1),
  );
  const start = current * PAGE;
  const end = Math.min(start + PAGE, list.length);
  const pager = useStableOpeningsPager(
    current,
    list.length > PAGE,
    [filter, period, query, focus?.key ?? ""].join("\u0000"),
  );
  function show(value: Filter) {
    setFilter(value);
    setFocus(null);
    setPage(0);
    if (value === "selected") {
      setQuery("");
      setPeriod("any");
    }
  }

  return {
    inventory: {
      notes,
      siteStatus,
      empty,
      repeated: preview.repeated,
      hasRows: rows.length > 0,
    },
    filters: {
      query,
      setQuery,
      filter,
      period,
      setPeriod,
      focus,
      setFocus,
      show,
      terms,
    },
    page: {
      list,
      start,
      end,
      grouped,
      matches: matches.length,
      current,
      setPage,
      pager,
      hasMore: list.length > PAGE,
    },
    selection: { boards, selected, retry },
    saving: { progressMessage, setProgress },
  };
}
