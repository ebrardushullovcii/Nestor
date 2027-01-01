import { useEffect, useState } from "react";

import type { JobSite, JobSiteListSort, JobSitePage } from "@nestor/contracts";

import { useStoreList } from "../../lists";

const EMPTY_SITE_COUNTS: JobSitePage["counts"] = {
  all: 0,
  enabled: 0,
  disabled: 0,
  needs_attention: 0,
  unchecked: 0,
};
type SiteListFilter =
  | "all"
  | "enabled"
  | "disabled"
  | "needs_attention"
  | "unchecked";

function parseRequestedSiteFilter(
  value: string | null | undefined,
): SiteListFilter | null {
  if (
    value === "all" ||
    value === "enabled" ||
    value === "disabled" ||
    value === "needs_attention" ||
    value === "unchecked"
  ) {
    return value;
  }
  return null;
}

export function useProfileSiteList(requestedFilter?: string | null) {
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<SiteListFilter>(
    () => parseRequestedSiteFilter(requestedFilter) ?? "all",
  );
  useEffect(() => {
    const requested = parseRequestedSiteFilter(requestedFilter);
    if (requested) {
      setFilter(requested);
    }
  }, [requestedFilter]);
  const [sort, setSort] = useState<JobSiteListSort>("label");
  // One continuous list: more sites load as the person scrolls, and only
  // the rows in view are drawn, so 100+ sites cost what 20 do.
  const requestKey = JSON.stringify([text, filter, sort]);
  const list = useStoreList<
    JobSite,
    JobSitePage["counts"],
    Pick<JobSitePage, "selected" | "enabledTotal">
  >({
    key: requestKey,
    holdKey: "job-sites",
    pageSize: 50,
    emptyCounts: EMPTY_SITE_COUNTS,
    load: async ({ cursor, limit }) => {
      const page = await window.nestor.jobs.run("list_sites", {
        text,
        filter,
        ...(sort !== "label" ? { sort } : {}),
        limit,
        cursor,
      });
      return { ...page, totalCapped: false };
    },
    refreshOn: (change) => change.cause === "sites",
  });
  // Another search, filter or sort is another list, not rows leaving this
  // one. Its rows are new once they arrive; until then the previous rows
  // stay drawn as stale.
  const [shownList, setShownList] = useState({
    rows: list.rows,
    key: requestKey,
  });
  if (shownList.rows !== list.rows)
    setShownList({ rows: list.rows, key: requestKey });
  const shownKey = shownList.rows === list.rows ? shownList.key : requestKey;

  return {
    list,
    requestKey,
    shownKey,
    query: { text, filter, sort },
    setText,
    setFilter,
    setSort,
  };
}
