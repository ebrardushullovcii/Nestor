// The same links global search uses, so a row opens the record in the app.
export const JOB_ROUTE = (jobId: string) =>
  `/job-finder/discovery?jobId=${encodeURIComponent(jobId)}`;
export const SHORTLIST_ROUTE = (jobId: string) =>
  `/job-finder/review-queue?jobId=${encodeURIComponent(jobId)}`;

export function plural(count: number, noun: string, pluralNoun = `${noun}s`) {
  return `${count} ${count === 1 ? noun : pluralNoun}`;
}

/** A UTC instant displayed in its saved zone; invalid zones never relabel UTC. */
export function localDateTime(at: string, timeZone: string | null) {
  const instant = new Date(at);
  if (!Number.isFinite(instant.getTime())) return "Invalid saved date";
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(instant);
  try {
    return format(timeZone ?? "UTC");
  } catch {
    return `${format("UTC")} (saved time zone unavailable)`;
  }
}
