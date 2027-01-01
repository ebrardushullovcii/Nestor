import { useState } from "react";

import type { JobSite, JobSiteListSort, JobSitePage } from "@nestor/contracts";

import type { useToast } from "@renderer/components/ui/toast";
import { NO_SELECTION, type ListSelection } from "../../lists";

import {
  type SiteCheckTarget,
  type SiteDebugActions,
} from "../details/site-debug-actions";

import type { useProfileSiteList } from "./use-profile-site-list";
import type { useProfileSiteSelection } from "./use-profile-site-selection";

/**
 * The sites a list selection names, read page by page for the same search
 * and filter: an explicit pick can span pages, and "all" means every match
 * but the ones unticked.
 */
async function readSelectedSites(query: {
  text: string;
  filter: ReturnType<typeof useProfileSiteList>["query"]["filter"];
  sort: JobSiteListSort;
  selection: ListSelection;
}): Promise<SiteCheckTarget[]> {
  const targets: SiteCheckTarget[] = [];
  const picked = (site: JobSite) =>
    query.selection.all
      ? !query.selection.ids.has(site.id)
      : query.selection.ids.has(site.id);
  let cursor: string | null = null;
  for (;;) {
    const page: JobSitePage = await window.nestor.jobs.run("list_sites", {
      text: query.text,
      filter: query.filter,
      ...(query.sort !== "label" ? { sort: query.sort } : {}),
      limit: 100,
      cursor,
    });
    for (const site of page.rows)
      if (picked(site))
        targets.push({ id: String(site.id), label: site.label });
    if (!page.nextCursor || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return targets;
}

export function useProfileSiteBulkActions(
  { query: { text, filter, sort } }: ReturnType<typeof useProfileSiteList>,
  { selection, setSelection }: ReturnType<typeof useProfileSiteSelection>,
  onCheckSites: SiteDebugActions["onCheckSites"],
  showToast: ReturnType<typeof useToast>["showToast"],
) {
  const [changing, setChanging] = useState<boolean | null>(null);
  const setEnabled = async (enabled: boolean) => {
    setChanging(enabled);
    try {
      const result = await window.nestor.jobs.run("set_sites_enabled", {
        text,
        filter,
        enabled,
        selection: selection.all
          ? { all: true, except: [...selection.ids] }
          : { ids: [...selection.ids] },
      });
      setSelection(NO_SELECTION);
      showToast({
        title: `Turned ${enabled ? "on" : "off"} ${result.changed.toLocaleString()} site${result.changed === 1 ? "" : "s"}`,
        tone: "success",
      });
    } catch (reason) {
      showToast({
        title:
          reason instanceof Error ? reason.message : "Could not update sites.",
        tone: "warning",
      });
    } finally {
      setChanging(null);
    }
  };
  const [readingSelection, setReadingSelection] = useState(false);
  const checkSelected = async () => {
    if (!onCheckSites) return;
    setReadingSelection(true);
    try {
      const targets = await readSelectedSites({
        text,
        filter,
        sort,
        selection,
      });
      if (targets.length === 0) return;
      setSelection(NO_SELECTION);
      onCheckSites(targets);
    } catch (reason) {
      showToast({
        title:
          reason instanceof Error
            ? reason.message
            : "Could not read the selected sites.",
        tone: "warning",
      });
    } finally {
      setReadingSelection(false);
    }
  };

  return { changing, readingSelection, checkSelected, setEnabled };
}
