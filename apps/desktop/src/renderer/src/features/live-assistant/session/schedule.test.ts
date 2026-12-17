import type { LiveInterviewEntry } from "@nestor/contracts";
import { expect, test } from "vitest";
import { dayKey, scheduleFor, resolveRound } from "./schedule";

const job = { id: 1, company: "Northwind", title: "Engineer" };
const today = new Date(2027, 2, 28);
function round(eventId: number, date: Date, title: string): LiveInterviewEntry {
  return { job, eventId, dueAt: date.toISOString(), round: title, place: null };
}
const rows = [
  round(1, new Date(2027, 2, 27, 23, 50), "Intro"),
  round(2, new Date(2027, 2, 28, 0, 5), "Technical"),
  round(3, new Date(2027, 2, 28, 15, 30), "Team"),
  {
    job: { ...job, id: 2 },
    eventId: null,
    dueAt: null,
    round: null,
    place: null,
  },
];

test("groups by local day and offers one sidebar entry per job with the next round", () => {
  const key = dayKey(today);
  const schedule = scheduleFor(rows, "", key);
  expect(schedule.days.get(key)?.map((item) => item.eventId)).toEqual([2, 3]);
  expect(schedule.past).toEqual([dayKey(new Date(2027, 2, 27))]);
  expect(schedule.jobs.map((item) => item.eventId)).toEqual([2, null]);
  expect(schedule.waiting.map((item) => item.job.id)).toEqual([2]);
});
test("search by role, round and company keeps agenda and sidebar in sync", () => {
  const schedule = scheduleFor(rows, "team NORTH engineer", dayKey(today));
  expect(schedule.jobs).toEqual([rows[2]]);
  expect([...schedule.days.values()]).toEqual([[rows[2]]]);
  expect(schedule.waiting).toEqual([]);
});

test("the first scheduled round replaces the undated entry, while a removed event never switches to another round", () => {
  const waiting = { ...rows[3]!, job };
  expect(resolveRound(waiting, rows)).toBe(rows[0]);
  expect(resolveRound(rows[2], rows)).toBe(rows[2]);
  expect(resolveRound(rows[0], rows.slice(1))).toBeUndefined();
});
