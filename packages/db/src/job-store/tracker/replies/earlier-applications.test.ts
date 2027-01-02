import { expect, it, onTestFinished } from "vitest";
import { getJob } from "../../jobs/list/job-detail";
import { openJobStore } from "../../open-job-store";
import { createTrackerStore } from "../tracker";

function openStore() {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  return { store, tracker: createTrackerStore(store) };
}

it("keeps an application sent elsewhere once and shows it on that employer's jobs", () => {
  const { store, tracker } = openStore();
  const sent = {
    company: "Acme GmbH",
    title: "Engineer",
    appliedOn: "2026-12-01",
  };
  const unnamed = { company: "Acme", title: null, appliedOn: "2026-12-05" };
  const other = {
    company: "Umbrella",
    title: "Analyst",
    appliedOn: "2026-12-02",
  };
  expect(tracker.recordEarlierApplications([sent, unnamed, other], [], 1)).toBe(
    3,
  );
  expect(
    tracker.recordEarlierApplications(
      [
        { company: "ACME", title: "engineer", appliedOn: "2026-11-30" },
        unnamed,
      ],
      [],
      2,
    ),
  ).toBe(0);
  store
    .sql(
      `INSERT INTO jobs
         (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
       VALUES (1, 'found', 0, 'Engineer', 'Acme', 'Remote', 0, 0, 'Board', 'https://board.test/1')`,
    )
    .run();
  store
    .sql(
      "INSERT OR IGNORE INTO job_details (job_id, description, facts_json) VALUES (1, '', '{}')",
    )
    .run();
  expect(getJob(store.sql, 1)?.earlierApplications).toEqual([
    unnamed,
    { ...sent, appliedOn: "2026-11-30" },
  ]);
});

it("remembers the days whose mail was read, through a check's own state", () => {
  const { tracker } = openStore();
  const days = [{ from: "2026-06-01", to: "2026-12-01" }];
  expect(tracker.earlierApplications()).toEqual({ known: [], mailRead: [] });
  tracker.recordEarlierApplications([], days, 1);
  tracker.saveReplyCheckMemory({ mailboxUrl: null, fullCheckStartedAt: null });
  tracker.saveReplyCheckStatus(tracker.replyCheckStatus());
  expect(tracker.earlierApplications().mailRead).toEqual(days);
});
