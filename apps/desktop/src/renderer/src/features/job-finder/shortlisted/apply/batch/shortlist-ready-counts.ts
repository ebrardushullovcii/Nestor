import type { useShortlistTab } from "../../list/use-shortlist-tab";
export function shortlistReadyCounts({
  list,
}: {
  list: ReturnType<typeof useShortlistTab>["list"];
}) {
  const readyRows = list.rows.filter(
    (row) => row.resume?.state === "ready" && row.resume.level !== "aggressive",
  );
  const readyAggressiveRows = list.rows.filter(
    (row) => row.resume?.state === "ready" && row.resume.level === "aggressive",
  );
  const readyAggressiveTotal =
    list.readyAggressiveResumeCount ?? list.statusCounts?.needs_approval ?? 0;
  const readyTotal = Math.max(
    0,
    (list.readyResumeCount ?? 0) - readyAggressiveTotal,
  );
  const bulkReadyRows = list.rows.filter((row) => row.canApplyInBulk);
  const bulkReadyTotal = list.bulkApplyReadyCount ?? 0;

  return {
    readyRows,
    readyAggressiveRows,
    readyAggressiveTotal,
    readyTotal,
    bulkReadyRows,
    bulkReadyTotal,
  };
}
