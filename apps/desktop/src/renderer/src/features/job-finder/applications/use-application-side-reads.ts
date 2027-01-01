import { useCallback, useEffect, useRef, useState } from "react";
import { type TrackerView } from "@nestor/contracts";

import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";
import type { useApplicationsList } from "./list/use-applications-list";
import { QUIET_DAYS } from "./list/application-list-filter";

interface ApplicationActivityCounts {
  unconfirmed: number;
  recentReplies: number;
  quiet: number;
}

export function useApplicationsSideReads(
  list: ReturnType<typeof useApplicationsList>["list"],
) {
  const [views, setViews] = useState<TrackerView[]>([]);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  // Null until the first read: its notice sits above the rows.
  const [dueCount, setDueCount] = useState<number | null>(null);
  // The quick filters show their own totals, read with the follow-ups count.
  const [activityCounts, setActivityCounts] =
    useState<ApplicationActivityCounts | null>(null);
  const sideLoadedRef = useRef(false);
  const sideDirtyRef = useRef(false);
  const onShownSideChangeRef = useRef<(() => void) | null>(null);
  const sideSeqRef = useRef(0);
  const dueSeqRef = useRef(0);
  const loadDue = useCallback(() => {
    const seq = ++dueSeqRef.current;
    void window.nestor.tracker
      .run("list_applications", { due: true, limit: 1 })
      .then(
        (due) => {
          if (seq === dueSeqRef.current) setDueCount(due.total);
        },
        () => {
          // Keep the last count; a first read that failed shows no notice.
          if (seq === dueSeqRef.current) setDueCount((count) => count ?? 0);
        },
      );
  }, []);
  const loadSide = useCallback(() => {
    sideLoadedRef.current = true;
    sideDirtyRef.current = false;
    const seq = ++sideSeqRef.current;
    void Promise.allSettled([
      window.nestor.tracker.run("list_views", {}),
      window.nestor.tracker.run("list_tags", {}),
      window.nestor.tracker.run("list_applications", {
        activity: "unconfirmed",
        limit: 1,
      }),
      window.nestor.tracker.run("list_applications", {
        activity: "recent_replies",
        limit: 1,
      }),
      window.nestor.tracker.run("list_applications", {
        quietForDays: QUIET_DAYS,
        limit: 1,
      }),
    ]).then(
      ([
        viewsResult,
        tagsResult,
        unconfirmedResult,
        repliesResult,
        quietResult,
      ]) => {
        if (seq !== sideSeqRef.current) return;
        if (viewsResult.status === "fulfilled") {
          const nextViews = viewsResult.value.views;
          setViews((prev) =>
            prev.length === nextViews.length &&
            (prev.length === 0 ||
              JSON.stringify(prev) === JSON.stringify(nextViews))
              ? prev
              : nextViews,
          );
        }
        if (tagsResult.status === "fulfilled") {
          const nextTags = tagsResult.value.tags;
          setTags((prev) =>
            prev.length === nextTags.length &&
            prev.every(
              (item, index) =>
                item.tag === nextTags[index]?.tag &&
                item.count === nextTags[index]?.count,
            )
              ? prev
              : nextTags,
          );
        }
        if (
          unconfirmedResult.status === "fulfilled" &&
          repliesResult.status === "fulfilled" &&
          quietResult.status === "fulfilled"
        ) {
          const next = {
            unconfirmed: unconfirmedResult.value.total,
            recentReplies: repliesResult.value.total,
            quiet: quietResult.value.total,
          };
          setActivityCounts((prev) =>
            prev &&
            prev.unconfirmed === next.unconfirmed &&
            prev.recentReplies === next.recentReplies &&
            prev.quiet === next.quiet
              ? prev
              : next,
          );
        }
      },
    );
  }, []);
  useEffect(() => {
    return window.nestor.jobs.onChange((change) => {
      // Apply's queue and sends move the counts and follow-ups too.
      if (change.cause !== "tracker" && change.cause !== "application") return;
      if (onShownSideChangeRef.current) onShownSideChangeRef.current();
      else sideDirtyRef.current = true;
    });
  }, []);
  // Wait for the primary list read before starting secondary chrome queries
  // (saved views, tags, due count) so the cold visit prioritizes list + detail
  // IPCs and finishes in a single batched side-data commit.
  const primarySettled = !list.loading;
  // The follow-up notice sits above the rows, so its count is read beside
  // them and both are drawn together.
  useEffect(loadDue, [loadDue]);
  useEffectWhileKeptRouteShown(() => {
    onShownSideChangeRef.current = () => {
      loadDue();
      loadSide();
    };
    if (primarySettled && (!sideLoadedRef.current || sideDirtyRef.current)) {
      if (sideDirtyRef.current) loadDue();
      loadSide();
    }
    return () => {
      onShownSideChangeRef.current = null;
    };
  }, [loadDue, loadSide, primarySettled]);

  return { loadSide, views, tags, dueCount, activityCounts };
}
