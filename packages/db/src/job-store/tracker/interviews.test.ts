import { expect, it, onTestFinished } from "vitest";
import { readInterviews } from "./interviews";

import { openJobStore } from "../open-job-store";

type Round = { due: number | null; done?: boolean; status?: string };

/** One job per entry: its status in the tracker and its rounds. */
function interviewsOf(
  jobs: { status: string; archived?: boolean; rounds: Round[] }[],
) {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  jobs.forEach(({ status, archived, rounds }, index) => {
    const id = index + 1;
    store
      .sql(
        `INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
         VALUES (?, 'applied', 0, 'Engineer', 'Acme', 'Remote', 0, 0, 'Board', 'https://board.test/' || ?)`,
      )
      .run(id, id);
    store
      .sql(
        `INSERT INTO tracker (job_id, status, status_at, status_source, applied_at, archived_at)
         VALUES (?, ?, 0, 'apply', 0, ?)`,
      )
      .run(id, status, archived ? 1 : null);
    for (const { due, done, status: outcome } of rounds)
      store
        .sql(
          `INSERT INTO tracker_events (job_id, kind, at, title, due_at, done_at, event_status)
           VALUES (?, 'interview', 0, 'Round', ?, ?, ?)`,
        )
        .run(id, due, done ? 1 : null, outcome ?? null);
  });
  return readInterviews(store).map(({ job, dueAt, done }) => [
    job.id,
    dueAt && Date.parse(dueAt),
    done,
  ]);
}

it("lists finished rounds with the open ones, in order of time", () => {
  expect(
    interviewsOf([
      { status: "interview", rounds: [{ due: 3000 }] },
      { status: "rejected", rounds: [{ due: 1000, done: true }] },
      // Its only round is over, so it still waits for the next date.
      { status: "interview", rounds: [{ due: 2000, done: true }] },
    ]),
  ).toEqual([
    [2, 1000, true],
    [3, 2000, true],
    [1, 3000, false],
    [3, null, false],
  ]);
});

it("leaves out what was cancelled, closed before it was held, or archived", () => {
  expect(
    interviewsOf([
      {
        status: "interview",
        rounds: [{ due: 1000, done: true, status: "cancelled" }, { due: 2000 }],
      },
      { status: "withdrawn", rounds: [{ due: 1000 }] },
      { status: "interview", archived: true, rounds: [{ due: 1, done: true }] },
    ]),
  ).toEqual([[1, 2000, false]]);
});
