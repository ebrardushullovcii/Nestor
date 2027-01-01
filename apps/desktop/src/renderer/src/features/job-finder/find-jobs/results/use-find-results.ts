import { type JobFilterInput } from "@nestor/contracts";
import { useEffect, useMemo } from "react";
import { prefetchJobDetails, useJobList, useSelectAllCount } from "../../lists";
import { linkedJobOrder } from "../../lists/linked-job-order";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindRoute } from "../use-find-route";
import type { useFindSelection } from "./use-find-selection";
import type { useFindViewport } from "./use-find-viewport";

export function useFindResults(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
}) {
  const { status } = input.route;
  const { sortByStage, latestOnly, companyFilter } = input.preferences;
  const { sourceIds, stage, review, posted, searchId, text } = input.scope;
  const { floorTouched, floor } = input.fit;
  const { selection, firstJobId } = input.selection;

  const sort = sortByStage[stage];
  const filter = useMemo<JobFilterInput>(
    () => ({
      stage,
      text,
      ...(companyFilter ? { company: companyFilter } : {}),
      ...(posted ? { posted } : {}),
      ...(searchId ? { searchId } : {}),
      ...(review ? { review } : {}),
      ...(sourceIds ? { sourceIds } : {}),
      minFit: stage === "found" ? floor : null,
    }),
    [stage, text, companyFilter, posted, searchId, review, sourceIds, floor],
  );
  const filterKey = useMemo(() => JSON.stringify(filter), [filter]);
  const listFilter = useMemo(
    () => ({ ...filter, sort, ...(firstJobId ? { firstJobId } : {}) }),
    [filter, sort, firstJobId],
  );
  // The saved search supplies the initial fit filter. Querying with a guess
  // first can show the wrong jobs, then clear the whole list for a second read.
  const storeList = useJobList(listFilter, {
    waitingForFilter:
      stage === "found" &&
      (latestOnly || (!review && !floorTouched)) &&
      !status.loaded &&
      !status.readFailed,
  });
  const { rows, pinned: pinnedLink } = useMemo(
    () =>
      linkedJobOrder(
        storeList.rows,
        firstJobId,
        sort,
        storeList.nextCursor !== null,
      ),
    [storeList.rows, firstJobId, sort, storeList.nextCursor],
  );
  const list = rows === storeList.rows ? storeList : { ...storeList, rows };
  const {
    selectedCount,
    counting,
    total: matching,
    totalCapped,
  } = useSelectAllCount({
    // A running search moves the count; read it again as the tab grows.
    key: `${filterKey}:${list.counts[stage]}`,
    selection,
    total: list.total,
    totalCapped: list.totalCapped,
    count: () =>
      window.nestor.jobs
        .run("count_jobs", filter)
        .then((result) => result.total),
  });
  return {
    sort,
    filter,
    filterKey,
    pinnedLink,
    list,
    selectedCount,
    counting,
    matching,
    totalCapped,
  };
}

export function usePrefetchAdjacentJobs(input: {
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
}) {
  const { activeId } = input.selection;
  const { list } = input.results;
  const { visibility } = input.viewport;

  // Prefetch adjacent job details after the active frame paints so keyboard
  // triage (`j`/`k` and next-after-hide/shortlist) hits the cache on frame 0
  // without prefetch IPCs competing with the current keystroke's paint.
  useEffect(() => {
    if (list.loading || activeId === null || list.rows.length === 0) return;
    if (visibility.isHidden()) return;
    const index = list.rows.findIndex((row) => row.id === activeId);
    if (index < 0) return;
    const targets = [
      list.rows[index + 1]?.id,
      list.rows[index + 2]?.id,
      list.rows[index + 3]?.id,
      list.rows[index - 1]?.id,
      list.rows[index - 2]?.id,
    ];
    let timer: number | undefined;
    const run = () => {
      if (!visibility.isHidden()) prefetchJobDetails(targets);
    };
    if (typeof window.requestAnimationFrame === "function") {
      const frame = window.requestAnimationFrame(() => {
        timer = window.setTimeout(run, 0);
      });
      return () => {
        window.cancelAnimationFrame(frame);
        if (timer !== undefined) window.clearTimeout(timer);
      };
    }
    timer = window.setTimeout(run, 0);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeId, list.loading, list.rows, visibility]);
}
