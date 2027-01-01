import type { useShortlistTab } from "../../list/use-shortlist-tab";
import type { RefObject } from "react";
import { useEffect } from "react";

interface ShortlistBlockerEffectsInput {
  list: ReturnType<typeof useShortlistTab>["list"];
  bulkReadyTotal: number;
  setDismissedBlockerKey: (next: string | null) => void;
  setBlockersExpanded: (value: boolean) => void;
  pendingBlockerFocusRef: RefObject<"show" | "dismiss" | null>;
  dismissedBlockerKey: string | null;
  showBlockersButtonRef: RefObject<HTMLButtonElement | null>;
  dismissBlockersButtonRef: RefObject<HTMLButtonElement | null>;
}

export function useShortlistBlockerEffects({
  list,
  bulkReadyTotal,
  setDismissedBlockerKey,
  setBlockersExpanded,
  pendingBlockerFocusRef,
  dismissedBlockerKey,
  showBlockersButtonRef,
  dismissBlockersButtonRef,
}: ShortlistBlockerEffectsInput) {
  const employerBlockers = list.employerNeedsYouBlockers ?? [];
  const unblockedBulkTotal =
    list.bulkApplyReadyWithoutEmployerBlockersCount ?? bulkReadyTotal;
  const blockedBulkCount = Math.max(0, bulkReadyTotal - unblockedBulkTotal);
  // The dismissal follows the blocked employers and their open Needs-you
  // tasks only. Bulk totals and waiting counts move whenever background
  // Search, Daily Run or resume writing finishes another job, and must not
  // reopen a banner the person closed.
  const employerBlockerKey =
    employerBlockers.length > 0 && blockedBulkCount > 0
      ? employerBlockers
          .map((b) => {
            const taskIds = [...(b.taskIds ?? [])]
              .sort((left, right) => left - right)
              .join(",");
            const prompts = [...(b.samplePrompts ?? [])].sort().join("\u001f");
            return `${b.employerKey}:${b.openTaskCount}:${taskIds}:${prompts}`;
          })
          .sort()
          .join("|")
      : null;
  useEffect(() => {
    if (
      list.countsKnown &&
      !list.loading &&
      (employerBlockers.length === 0 || employerBlockerKey === null)
    ) {
      setDismissedBlockerKey(null);
      setBlockersExpanded(false);
    }
  }, [
    list.countsKnown,
    list.loading,
    employerBlockers.length,
    employerBlockerKey,
    setDismissedBlockerKey,
  ]);
  useEffect(() => {
    const next = pendingBlockerFocusRef.current;
    if (!next) return;
    if (
      next === "show" &&
      employerBlockerKey !== null &&
      dismissedBlockerKey === employerBlockerKey
    ) {
      pendingBlockerFocusRef.current = null;
      showBlockersButtonRef.current?.focus();
    } else if (
      next === "dismiss" &&
      employerBlockerKey !== null &&
      dismissedBlockerKey !== employerBlockerKey
    ) {
      pendingBlockerFocusRef.current = null;
      dismissBlockersButtonRef.current?.focus();
    }
  }, [dismissedBlockerKey, employerBlockerKey]);

  return {
    employerBlockers,
    unblockedBulkTotal,
    blockedBulkCount,
    employerBlockerKey,
  };
}
