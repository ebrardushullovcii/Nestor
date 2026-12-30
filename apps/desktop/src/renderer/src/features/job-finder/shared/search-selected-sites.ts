import { sourceReviewHref } from "./job-finder-route-hrefs";

export interface SiteSearchActions {
  /** Saved site ID to enabled state. Missing IDs were removed. */
  onReadSites?: (
    siteIds: readonly number[],
  ) => Promise<ReadonlyMap<number, boolean>>;
  onOpenRoute: (route: string) => void;
}

/** A saved card may be months old. Use only the selected, still-enabled IDs.
 * Passing an empty filter to start_search would search the whole profile. */
export async function searchSelectedSites(
  selected: readonly { id: number; label: string }[],
  actions: SiteSearchActions,
): Promise<string | null> {
  if (!actions.onReadSites || !selected.length)
    return "No enabled sites selected.";
  const enabled = await actions.onReadSites(selected.map((item) => item.id));
  const sites = selected.filter(({ id }) => enabled.get(id));
  const ids = sites.map(({ id }) => id);
  if (!ids.length) return "None of these sites are still enabled.";
  const { search } = await window.nestor.jobs.run("search_status", {});
  if (search?.state === "running")
    return "A search is in progress. Finish or stop it in Find jobs first.";
  const started = await window.nestor.jobs.run("start_search", {
    ...search?.settings,
    note: "",
    sites: { ids },
  });
  const selection = started.search?.settings.sites;
  if (
    !selection ||
    !("ids" in selection) ||
    selection.ids.length !== ids.length ||
    !ids.every((id) => selection.ids.includes(id))
  )
    return "Another search started first. Check Find jobs.";
  const browser =
    typeof window !== "undefined" ? window.nestor?.browser : undefined;
  const sheet = await browser?.getState().catch(() => null);
  if (sheet && sheet.phase !== "closed" && sheet.presentation !== "minimized") {
    await browser?.command({ type: "minimize" }).catch(() => undefined);
  }
  actions.onOpenRoute(sourceReviewHref(sites));
  return null;
}
