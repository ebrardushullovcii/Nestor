import {
  trackerFilterStatusValues,
  trackerStatusValues,
  type TrackerRow,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import { useStoreList } from "../../lists";
import {
  affectsTracker,
  STAGE_GROUPS,
} from "../../application-detail/timeline/tracker-format";
import type { FilterState } from "./application-list-filter";

const EMPTY_COUNTS = Object.fromEntries(
  trackerFilterStatusValues.map((status) => [status, 0]),
) as TrackerStatusCounts;

export function useApplicationsList({ filter }: { filter: FilterState }) {
  const query = filter;
  const groupId =
    STAGE_GROUPS.find(
      (group) =>
        group.statuses.length === filter.statuses.length &&
        group.statuses.every((status) => filter.statuses.includes(status)),
    )?.id ?? null;

  const list = useStoreList<
    TrackerRow,
    TrackerStatusCounts,
    {
      filter: FilterState;
      archivedCount?: number;
      matchingCounts?: TrackerStatusCounts;
    }
  >({
    key: JSON.stringify(query),
    refreshOn: affectsTracker,
    load: async ({ cursor, limit }) => ({
      ...(await window.nestor.tracker.run("list_applications", {
        ...query,
        cursor,
        limit,
      })),
      filter: query,
    }),
    emptyCounts: EMPTY_COUNTS,
  });

  return { list, query, groupId };
}

export function applicationCounts({
  list,
  archivedCount,
}: {
  list: ReturnType<typeof useApplicationsList>["list"];
  archivedCount: number;
}) {
  const counts = list.counts;
  // A stage chip keeps the search, the company and the tag, so its number is
  // counted within them: it opens exactly the rows it counted.
  const stageCounts = list.matchingCounts ?? counts;
  // Every application once: the tracker's statuses (Applying counts only
  // those in flight) plus the ones Apply could not finish.
  const total = trackerFilterStatusValues.reduce(
    (sum, s) => sum + (counts[s] ?? 0),
    0,
  );
  // Sent applications, by hiring stage: every status that is not a lane's.
  const sentTrackedCount = trackerStatusValues.reduce(
    (sum, status) =>
      status === "applying" || status === "not_sent"
        ? sum
        : sum + (counts[status] ?? 0),
    0,
  );
  const hasSentApplications = sentTrackedCount > 0 || archivedCount > 0;

  return { hasSentApplications, total, stageCounts, counts, sentTrackedCount };
}
