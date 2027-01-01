import type { ShortlistQueue } from "./list/use-shortlist-queue";
import { useRef } from "react";
import { NO_SELECTION } from "../lists";
import { useListContinuity } from "../lists/windowing/use-list-continuity";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

export function useShortlistContinuity(queue: ShortlistQueue) {
  const { navigationKey, saved, requestedTab, requestedStatus } = queue.route;
  const {
    text,
    setText,
    setCompanyFilter,
    shortlistStatus,
    setShortlistStatus,
    sort,
  } = queue.filters;
  const { list, activeId, setActiveId } = queue.rows;
  const { sheet, getScroller, setSheetOpen } = queue.layout;
  const { tab, tabs, setTab } = queue.stages;

  const hasTargetedRoute =
    requestedTab === "approved" ||
    requestedTab === "shortlisted" ||
    requestedStatus !== undefined;
  const handledRouteKey = useRef<string | null>(null);
  useEffectWhileKeptRouteShown(() => {
    if (!hasTargetedRoute) return;
    if (handledRouteKey.current === navigationKey) return;
    handledRouteKey.current = navigationKey;
    const destination = requestedTab === "approved" ? "resume" : "shortlisted";
    setTab(destination);
    setShortlistStatus(requestedStatus);
    setCompanyFilter(null);
    setText("");
    tabs[destination].setSelection(NO_SELECTION);
    setSheetOpen(false);
  }, [
    hasTargetedRoute,
    requestedTab,
    requestedStatus,
    navigationKey,
    setSheetOpen,
  ]);
  useListContinuity({
    name: "reviewQueue",
    initial: saved,
    view: { tab, text, sort, shortlistStatus },
    sheet: sheet.open,
    openSheet: () => setSheetOpen(true),
    getScroller,
    activeId,
    activate: setActiveId,
    list,
  });

  return { hasTargetedRoute };
}
