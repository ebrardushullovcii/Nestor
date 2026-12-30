import type { JobRow, JobSort, ShortlistedRow } from "@nestor/contracts";

type LinkedJob = JobRow & Partial<Pick<ShortlistedRow, "resume">>;

// Mirror job-list.ts, including its tie breakers. The store supplies UTC ISO
// timestamps and puts superseded posting scores after current To review rows.
function comesBefore(a: LinkedJob, b: LinkedJob, sort: JobSort) {
  if (sort === "recent")
    return a.stageChangedAt !== b.stageChangedAt
      ? a.stageChangedAt > b.stageChangedAt
      : a.id > b.id;
  if (sort === "best_fit") {
    const earlier = (row: LinkedJob) =>
      row.stage === "shortlisted" &&
      row.resume?.state === "failed" &&
      Boolean(row.resume.postingResult);
    if (earlier(a) !== earlier(b)) return earlier(b);
    if (a.fitScore !== b.fitScore)
      return (a.fitScore ?? -1) > (b.fitScore ?? -1);
    const freshA = a.postedAt ?? a.foundAt;
    const freshB = b.postedAt ?? b.foundAt;
    if (freshA !== freshB) return freshA > freshB;
  }
  if (sort === "posted" && a.postedAt !== b.postedAt)
    return (a.postedAt ?? "") > (b.postedAt ?? "");
  return a.foundAt !== b.foundAt ? a.foundAt > b.foundAt : a.id > b.id;
}

/** The store prepends a matching link and excludes it from every cursor.
 * Move only that job. If its position is still beyond the loaded prefix,
 * keep it visible and labelled until paging reaches its place. */
export function linkedJobOrder<Row extends LinkedJob>(
  rows: Row[],
  linkedId: number | null,
  sort: JobSort,
  hasMore: boolean,
) {
  const linked = rows[0];
  if (!linked || linked.id !== linkedId || rows.length === 1)
    return { rows, pinned: false };
  const at = rows.findIndex(
    (row, i) => i > 0 && comesBefore(linked, row, sort),
  );
  if (at === 1) return { rows, pinned: false };
  if (at === -1 && hasMore) return { rows, pinned: true };
  const ordered = rows.slice(1);
  ordered.splice(at === -1 ? ordered.length : at - 1, 0, linked);
  return { rows: ordered, pinned: false };
}
