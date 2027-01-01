import { ShortlistStatusSchema, type ShortlistStatus } from "@nestor/contracts";
import { useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { type ShortlistedSort, type Tab } from "./use-shortlist-tab";
import { readListView } from "../../lists/windowing/use-list-continuity";

function parseShortlistStatusParam(
  value: string | null,
): ShortlistStatus | undefined {
  if (!value) return undefined;
  const parsed = ShortlistStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function useShortlistFilters() {
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  const [saved] = useState(() =>
    searchParams.size ? null : readListView("reviewQueue"),
  );
  const stored = saved?.view;
  const requestedTab = searchParams.get("tab");
  const requestedStatus = parseShortlistStatusParam(searchParams.get("status"));
  // `?tab=approved` opens the Approved list (Home's "Apply to approved jobs");
  // `?status=<ShortlistStatus>` targets a specific status filter from Home.
  const [tab, chooseTab] = useState<Tab>(() =>
    requestedTab === "approved" || stored?.tab === "resume"
      ? "resume"
      : "shortlisted",
  );
  const [text, setText] = useState(
    typeof stored?.text === "string" ? stored.text.slice(0, 200) : "",
  );
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);
  const [shortlistStatus, setShortlistStatus] = useState<
    ShortlistStatus | undefined
  >(
    () =>
      requestedStatus ??
      ShortlistStatusSchema.safeParse(stored?.shortlistStatus).data,
  );
  const filtered = Boolean(text || companyFilter || shortlistStatus);
  const [sort, setSort] = useState<ShortlistedSort>(
    stored?.sort === "recent" ? "recent" : "best_fit",
  );
  return {
    route: {
      searchParams,
      navigationKey,
      saved,
      requestedTab,
      requestedStatus,
    },
    filters: {
      text,
      setText,
      companyFilter,
      setCompanyFilter,
      shortlistStatus,
      setShortlistStatus,
      filtered,
      sort,
      setSort,
    },
    tab,
    chooseTab,
  };
}
