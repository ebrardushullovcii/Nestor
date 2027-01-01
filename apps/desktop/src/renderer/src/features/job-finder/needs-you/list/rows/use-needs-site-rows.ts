import type { NeedsYouCounts, NeedsYouTask } from "@nestor/contracts";
import { changesApplicationStatus } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";
import { useStoreList } from "../../../lists";
import type { Item } from "./needs-list-items";
import { EMPTY_COUNTS, mergeSites } from "./needs-list-items";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export function useNeedsSiteRows({
  tab,
  text,
  kind,
  employer,
  editing,
  list,
}: {
  tab: "tasks" | "saved";
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  employer: string;
  editing: boolean;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
}) {
  // Sign-ins for job sites search could not read, after the items holding
  // up applications; sites on one host merge into one row.
  const sites = useStoreList<NeedsYouTask, NeedsYouCounts>({
    key: JSON.stringify([tab, text, kind, employer, "sites"]),
    emptyCounts: EMPTY_COUNTS,
    pauseUpdates: editing,
    refreshOn: changesApplicationStatus,
    load: async ({ cursor, limit }) => {
      if (tab !== "tasks" || employer)
        return {
          rows: [],
          nextCursor: null,
          total: 0,
          totalCapped: false,
          counts: EMPTY_COUNTS,
        };
      const page = await window.nestor.needsYou.run("list_needs_you", {
        after: cursor ? Number(cursor) : 0,
        limit,
        text,
        kind,
        group: "sites",
      });
      return {
        ...page,
        nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
      };
    },
  });
  const siteRows = useMemo(
    () => (tab === "tasks" ? mergeSites(sites.rows) : []),
    [tab, sites.rows],
  );
  const [sitesExpanded, setSitesExpanded] = useState<boolean | null>(null);
  const appsLoaded = !list.loading && list.nextCursor === null;
  const sitesOpen = sitesExpanded ?? (appsLoaded && list.rows.length === 0);
  const showSites = tab === "tasks" && appsLoaded && sitesOpen;
  const rows: readonly Item[] = useMemo(
    () => (showSites ? [...list.rows, ...siteRows] : list.rows),
    [showSites, list.rows, siteRows],
  );
  // Site sign-ins are counted as the list shows them and Work through takes
  // them, one row per site, so every site page is read even while the group
  // is folded (one page holds 50 sign-ins; a site with 51 would otherwise
  // count as two rows, or the raw 51). Until then the count is the raw one
  // and a selection that covers it says "Counting…".
  const sitesPending =
    tab === "tasks" && sites.nextCursor !== null && sites.error === null;
  // A later site page that failed leaves the count unknown, not raw: the
  // reading stops (it would fail again by itself), a selection covering the
  // sites says it couldn't count, and Work through waits for Try again.
  const sitesFailed =
    tab === "tasks" && sites.nextCursor !== null && sites.error !== null;
  const sitesUnresolved = sitesPending || sitesFailed;
  const { loadMore: loadMoreSites } = sites;
  useEffect(() => {
    if (sitesPending && !sites.loading) void loadMoreSites();
  }, [sitesPending, sites.loading, sites.rows, loadMoreSites]);
  const siteCount = sites.nextCursor === null ? siteRows.length : sites.total;
  return {
    sites,
    siteRows,
    setSitesExpanded,
    appsLoaded,
    sitesOpen,
    showSites,
    rows,
    sitesPending,
    sitesFailed,
    sitesUnresolved,
    siteCount,
  };
}
