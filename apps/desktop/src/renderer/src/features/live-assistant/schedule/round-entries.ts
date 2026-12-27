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

/** Started more than an hour ago: nobody is still coming late for it. */
const isOver = ({ dueAt }: LiveInterviewEntry, now: number) =>
  !!dueAt && Date.parse(dueAt) <= now - HOUR;

/** Over, but still under today's date, where nothing else tells it from the next one. */
export const isPastToday = (entry: LiveInterviewEntry, now: number) =>
  isOver(entry, now) &&
  dayKey(new Date(entry.dueAt ?? "")) === dayKey(new Date(now));

/**
 * What belongs at the top: an interview that started within the hour and has
 * no call yet, because its person may be late for it, or else the next one.
 * One that starts within 15 minutes joins it. Entries come in order of time.
 */
export function atTheTop(entries: LiveInterviewEntry[], now: number) {
  const dated = entries.filter((entry) => entry.dueAt && !isOver(entry, now));
  const time = ({ dueAt }: LiveInterviewEntry) => Date.parse(dueAt ?? "");
  const upcoming = dated.filter((entry) => time(entry) > now);
  const started = dated.filter((entry) => time(entry) <= now);
  const [next] = upcoming;
  const top = started.length
    ? [...started, ...upcoming.filter((entry) => time(entry) <= now + CLOSE)]
    : next
      ? [next]
      : [];
  return { top, later: upcoming.filter((entry) => !top.includes(entry)) };
}

const NEAR = 45 * 60_000;

/** The round closest to a call that starts or started at `at`, if any is within 45 minutes. */
export function nearRound(entries: readonly LiveInterviewEntry[], at: number) {
  const away = ({ dueAt }: LiveInterviewEntry) =>
    dueAt ? Math.abs(Date.parse(dueAt) - at) : Infinity;
  const near = entries.filter((entry) => away(entry) <= NEAR);
  return near.sort((a, b) => away(a) - away(b)).at(0);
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
export function rowTime(entry: LiveInterviewEntry, now: number) {
  const { dueAt } = entry;
  if (!dueAt) return "No date";
  if (isPastToday(entry, now)) return "Past · " + formatTime(dueAt);
  return dayKey(new Date(dueAt)) === dayKey(new Date(now))
    ? formatTime(dueAt)
    : formatDate(dueAt);
}

export function scheduleFor(
  entries: LiveInterviewEntry[],
  text: string,
  now: number,
) {
  const today = dayKey(new Date(now));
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
  // What is still to come first, also within today.
  const settled = (entry: LiveInterviewEntry) =>
    entry.done || isOver(entry, now);
  const todays = days.get(today);
  todays?.sort((a, b) => Number(settled(a)) - Number(settled(b)));
  const upcoming = [...days.keys()].filter((day) => day >= today);
  const past = [...days.keys()].filter((day) => day < today).reverse();
  const open = matched.filter(isOpen);
  const dated = open.filter(({ dueAt }) => dueAt);
  for (const entry of [
    ...dated.filter((row) => !settled(row)),
    ...waiting,
    ...dated.filter(settled).reverse(),
  ])
    if (!jobs.has(entry.job.id)) jobs.set(entry.job.id, entry);
  return {
    /** Rounds still to be held. */
    matched: open,
    /** Every round with a date, held or not. */
    days,
    waiting,
    upcoming,
    past,
    jobs: [...jobs.values()],
    now,
    today,
  };
}
