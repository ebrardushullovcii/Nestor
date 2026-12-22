import { LiveInterviewKey, type LiveInterviewEntry } from "@nestor/contracts";

export function dayKey(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

export type RoundEntry = LiveInterviewEntry & { localKey?: string };
export const entryKey = (entry: RoundEntry) =>
  entry.localKey ?? LiveInterviewKey(entry);

export function resolveRound(
  choice: LiveInterviewEntry | undefined,
  entries: LiveInterviewEntry[],
) {
  if (!choice) return undefined;
  const sameJob = entries.filter((row) => row.job.id === choice.job.id);
  return (
    sameJob.find((row) => row.eventId === choice.eventId) ??
    (choice.eventId === null ? sameJob[0] : undefined)
  );
}

export function dateLabel(iso: string | null) {
  return iso
    ? new Date(iso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })
    : "No date";
}

/** The time for something today, the day for anything else. */
export function rowTime(iso: string | null, today: number) {
  const date = iso ? new Date(iso) : null;
  return date && dayKey(date) === today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : dateLabel(iso);
}

export function scheduleFor(
  entries: LiveInterviewEntry[],
  text: string,
  today: number,
) {
  const words = text.toLowerCase().trim().split(/\s+/);
  const days = new Map<number, LiveInterviewEntry[]>();
  const waiting: LiveInterviewEntry[] = [];
  const jobs = new Map<number, LiveInterviewEntry>();
  const matched = entries.filter(({ job, round }) => {
    const label = [job.company, job.title, round].join(" ").toLowerCase();
    return words.every((word) => label.includes(word));
  });
  // The repository returns rounds in chronological order, followed by undated entries.
  for (const entry of matched) {
    if (!entry.dueAt) {
      waiting.push(entry);
      continue;
    }
    const day = dayKey(new Date(entry.dueAt));
    const list = days.get(day) ?? [];
    list.push(entry);
    days.set(day, list);
  }
  const upcoming = [...days.keys()].filter((day) => day >= today);
  const past = [...days.keys()].filter((day) => day < today).reverse();
  const add = (entry: LiveInterviewEntry) => {
    if (!jobs.has(entry.job.id)) jobs.set(entry.job.id, entry);
  };
  for (const day of upcoming) days.get(day)?.forEach(add);
  waiting.forEach(add);
  for (const day of past) days.get(day)?.slice().reverse().forEach(add);
  return {
    matched,
    days,
    waiting,
    upcoming,
    past,
    jobs: [...jobs.values()],
    today,
  };
}
