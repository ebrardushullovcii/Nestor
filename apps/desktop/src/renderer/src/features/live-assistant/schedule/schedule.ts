import { LiveInterviewKey, type LiveInterviewEntry } from "@nestor/contracts";
import { formatDate, formatTime } from "@renderer/lib/format-date";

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

const HOUR = 3_600_000;
const CLOSE = 15 * 60_000;

/**
 * What belongs at the top: an interview that started within the hour and has
 * no call yet, because its person may be late for it, or else the next one.
 * One that starts within 15 minutes joins it. Entries come in order of time.
 */
export function atTheTop(entries: LiveInterviewEntry[], now: number) {
  const dated = entries.filter(({ dueAt }) => dueAt);
  const time = ({ dueAt }: LiveInterviewEntry) => Date.parse(dueAt ?? "");
  const upcoming = dated.filter((entry) => time(entry) > now);
  const started = dated.filter(
    (entry) => time(entry) <= now && time(entry) > now - HOUR,
  );
  const [next] = upcoming;
  const top = started.length
    ? [...started, ...upcoming.filter((entry) => time(entry) <= now + CLOSE)]
    : next
      ? [next]
      : [];
  return { top, later: upcoming.filter((entry) => !top.includes(entry)) };
}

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

export const isOpen = ({ done }: LiveInterviewEntry) => !done;

/** What the calendar marks in the month of `day`, whatever is searched for. */
export function countInMonth(entries: LiveInterviewEntry[], day: number) {
  const month = (at: Date) => at.getFullYear() * 12 + at.getMonth();
  const shown = month(new Date(day));
  return entries.filter(
    ({ dueAt }) => dueAt && month(new Date(dueAt)) === shown,
  ).length;
}

/** The time for something today, the day for anything else. */
export function rowTime(iso: string | null, today: number) {
  if (!iso) return "No date";
  return dayKey(new Date(iso)) === today ? formatTime(iso) : formatDate(iso);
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
      if (!entry.done) waiting.push(entry);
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
    if (!entry.done && !jobs.has(entry.job.id)) jobs.set(entry.job.id, entry);
  };
  for (const day of upcoming) days.get(day)?.forEach(add);
  waiting.forEach(add);
  for (const day of past) days.get(day)?.slice().reverse().forEach(add);
  return {
    /** Rounds still to be held. */
    matched: matched.filter(isOpen),
    /** Every round with a date, held or not. */
    days,
    waiting,
    upcoming,
    past,
    jobs: [...jobs.values()],
    today,
  };
}
