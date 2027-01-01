import type { NeedsYouCounts } from "@nestor/contracts";
import { needsYouWorkload } from "@nestor/contracts";
import { countOpenNeedsYouTasks } from "../../shared/notices/use-needs-you-count";
import type { useApplicationNeeds } from "../use-application-needs";

export function needsListHeading({
  counts,
  ready,
  uncertain,
  standalone,
  countsKnown,
}: {
  counts: NeedsYouCounts;
  ready: ReturnType<typeof useApplicationNeeds>;
  uncertain: ReturnType<typeof useApplicationNeeds>;
  standalone: number;
  countsKnown: boolean;
}) {
  const totalTasks = countOpenNeedsYouTasks(counts);
  const applicationCount =
    ready.loading || uncertain.loading || ready.error || uncertain.error
      ? counts.applicationActions
      : ready.rows.length + uncertain.rows.length;
  const allItems = totalTasks + standalone + (applicationCount ?? 0);
  const allItemsKnown = countsKnown && applicationCount !== undefined;
  // The Workbench and the badge count cards: a question one answer covers
  // is one, however many items in this list it links.
  const workload = needsYouWorkload(counts);
  const workbenchCount = workload.cards + standalone + (applicationCount ?? 0);
  const headerDescription =
    allItemsKnown && workbenchCount > 0
      ? [
          `${workbenchCount.toLocaleString()} waiting for you`,
          allItems > workbenchCount
            ? `${allItems.toLocaleString()} individual items`
            : null,
          workload.blocked
            ? `holding up ${workload.blocked.toLocaleString()} ${workload.blocked === 1 ? "application" : "applications"}`
            : null,
          workload.parked
            ? `${workload.parked.toLocaleString()} parked for later`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : workload.parked
        ? `Nothing waiting for you · ${workload.parked.toLocaleString()} parked for later`
        : "Answer questions, finish browser steps and review applications.";
  return {
    workbenchCount,
    workload,
    applicationCount,
    totalTasks,
    allItems,
    allItemsKnown,
    headerDescription,
  };
}
