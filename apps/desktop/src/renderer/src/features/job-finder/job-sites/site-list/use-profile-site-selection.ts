import { useContext, useEffect, useRef, useState } from "react";
import type { ContextType } from "react";
import { UNSAFE_LocationContext as LocationContext } from "react-router-dom";
import type { JobSiteYieldMetrics, JobSite } from "@nestor/contracts";

import {
  NO_SELECTION,
  clearSelected,
  countSelected,
  stepSelectAll,
  toggleSelection,
  useListKeys,
  type ListSelection,
} from "../../lists";

import { getJobFinderScrollBehavior } from "../../shared/navigation/job-finder-scroll-behavior";

import { createCoalescedRead } from "../../shared/coalesced-read";
import type { useProfileSiteList } from "./use-profile-site-list";

const SITE_YIELD_GAP_MS = 1000;

/**
 * `site=` in the route: the site whose card a link (a Needs you step) asked
 * to open, with the visit's key so the same link opened again still counts.
 * Read without throwing where no router is mounted.
 */
function useRequestedSite(): { id: number; visit: string } | null {
  const context = useContext(LocationContext) as ContextType<
    typeof LocationContext
  > | null;
  const location = context?.location;
  if (!location) return null;
  const id = Number(new URLSearchParams(location.search).get("site"));
  return Number.isInteger(id) && id > 0
    ? { id, visit: `${location.key}:${id}` }
    : null;
}

export function useProfileSiteSelection({
  list,
  requestKey,
}: ReturnType<typeof useProfileSiteList>) {
  const [yieldBySiteId, setYieldBySiteId] = useState<
    Record<string, JobSiteYieldMetrics>
  >({});
  const requestedSite = useRequestedSite();
  // A linked site opens straight away, on any page and whatever the filter.
  const [activeId, setActiveId] = useState<number | null>(
    requestedSite?.id ?? null,
  );
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const { site, error: detailError } = useSiteDetail(activeId);
  const revealSite = useRef<number | null>(null);
  const requestedVisit = requestedSite?.visit ?? null;
  const requestedId = requestedSite?.id ?? null;
  useEffect(() => {
    if (requestedId === null) return;
    setActiveId(requestedId);
    revealSite.current = requestedId;
  }, [requestedVisit, requestedId]);
  // Once its details show, bring the site's account card into view.
  useEffect(() => {
    const id = revealSite.current;
    if (id === null || site?.id !== id) return;
    // Cleared once shown, so a reload of the site before the frame retries.
    const frame = window.requestAnimationFrame(() => {
      revealSite.current = null;
      const card = document.getElementById(`site-${id}-account`);
      card?.scrollIntoView?.({
        behavior: getJobFinderScrollBehavior(window),
        block: "start",
      });
      card?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [site, requestedVisit]);
  useEffect(() => {
    const aiBridge = window.nestor?.ai;
    if (!aiBridge) return;
    let live = true;
    // Every read counts the jobs of all sites, and a search finds and scores
    // jobs many times a second.
    const counting = createCoalescedRead(async () => {
      try {
        const response = await aiBridge.getSiteYieldMetrics({ windowDays: 30 });
        if (live) setYieldBySiteId(response.bySiteId);
      } catch {
        // Keep the last known figures until the next change.
      }
    }, SITE_YIELD_GAP_MS);
    counting.now();
    const stop = window.nestor.jobs.onChange((change) => {
      if (
        change.cause === "sites" ||
        change.cause === "found" ||
        change.cause === "fit" ||
        change.cause === "application"
      )
        counting.soon();
    });
    return () => {
      live = false;
      counting.stop();
      stop();
    };
  }, []);
  // A new search, filter or sort starts from its own first row; the first
  // render keeps a linked site.
  const query = requestKey;
  const shownQuery = useRef(query);
  useEffect(() => {
    if (shownQuery.current === query) return;
    shownQuery.current = query;
    setSelection(clearSelected);
    setActiveId(null);
  }, [query]);
  useEffect(() => {
    if (activeId === null && !list.loading)
      setActiveId(list.rows[0]?.id ?? null);
  }, [activeId, list.loading, list.rows]);
  const selectedCount = countSelected(selection, list.total);
  // The summary bar's outage rule (10+ enabled sites, 80%+ needing
  // attention), read from the list's counts.
  const widespreadOutage =
    list.counts.enabled >= 10 &&
    list.counts.needs_attention / list.counts.enabled >= 0.8;
  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle: (id, shift) =>
      setSelection((current) => toggleSelection(current, id, shift, list.rows)),
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          list.rows,
          list.nextCursor === null && list.rows.length >= list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () => void list.loadMore(),
  });

  return {
    site,
    detailError,
    activeId,
    setActiveId,
    selection,
    setSelection,
    selectedCount,
    widespreadOutage,
    yieldBySiteId,
  };
}

function useSiteDetail(id: number | null) {
  const [site, setSite] = useState<JobSite | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) {
      setSite(null);
      return;
    }
    let live = true;
    const load = () => {
      void window.nestor.jobs
        .run("get_site", { id })
        .then((next) => {
          if (live) {
            setSite(next);
            setError(null);
          }
        })
        .catch((reason: unknown) => {
          if (live)
            setError(
              reason instanceof Error
                ? reason.message
                : "Could not load this site.",
            );
        });
    };
    load();
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (change.cause === "sites") load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [id]);
  return { site: site?.id === id ? site : null, error };
}
