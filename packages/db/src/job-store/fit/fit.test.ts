import { afterAll, afterEach, expect, test } from "vitest";
import { filterMergedFitReadyJobIds } from "../job-store";

import { openJobStore } from "../open-job-store";
import { markVerifiedOpen } from "../jobs/found/found-job-refresh";

const store = openJobStore(":memory:");
const { sql } = store;
afterAll(() => store.close());
afterEach(() => {
  store.db.exec("DELETE FROM jobs");
});

function job(
  stage = "found",
  owner: string | null = null,
  score = -1,
  stale = 0,
) {
  const id = Number(
    sql(`INSERT INTO jobs
    (stage,hide_owner,fit_score,fit_stale,stage_at,title,company,location,found_at,seen_at,source_label,url)
    VALUES (?,?,?,?,1,'Title','Company','Remote',1,1,'Source','https://example.org')`).run(
      stage,
      owner,
      score,
      stale,
    ).lastInsertRowid,
  );
  sql("INSERT INTO job_details(job_id,description) VALUES (?,'Role')").run(id);
  return id;
}

function application(
  id: number,
  state: string,
  submittedAt: number | null = null,
) {
  sql(`INSERT INTO applications(job_id,mode,state,queued_at,updated_at,submitted_at)
       VALUES (?,'confirm_before_submit',?,1,1,?)`).run(id, state, submittedAt);
}

test("merged fit matches single reads for every stage, lock, score and stale state", () => {
  const ids = [];
  for (const stage of ["found", "hidden", "shortlisted", "resume", "applied"]) {
    for (const owner of [
      null,
      "closed_listing",
      "person",
      "age_retention",
      "ineligible_listing",
    ]) {
      for (const score of [-1, 0, 85]) {
        for (const stale of [0, 1, 2, 3, 4, 5]) {
          ids.push(job(stage, owner, score, stale));
        }
      }
    }
  }
  for (const state of [
    "queued",
    "running",
    "submitting",
    "needs_you",
    "ready",
    "submitted",
    "uncertain",
    "failed",
    "stopped",
  ]) {
    for (const submittedAt of [null, 123]) {
      const id = job();
      application(id, state, submittedAt);
      ids.push(id);
    }
  }
  const missingDetails = job();
  sql("DELETE FROM job_details WHERE job_id=?").run(missingDetails);
  ids.push(missingDetails, -1);
  const expected = ids.filter((id) => {
    const row = store.getJobForFit(id);
    return row && !row.fitForceRescore;
  });
  expect(expected.length).toBeGreaterThan(0);
  expect(filterMergedFitReadyJobIds(sql, ids)).toEqual(expected);
});

test("one bind covers more than SQLite's variable limit, retaining order and duplicates", () => {
  const first = job();
  const second = job();
  const ids = [
    second,
    ...Array.from({ length: 40000 }, (_, i) => i + 10),
    first,
    second,
  ];
  expect(filterMergedFitReadyJobIds(sql, [])).toEqual([]);
  expect(filterMergedFitReadyJobIds(sql, ids)).toEqual([second, first, second]);
  markVerifiedOpen(sql, ids, 123);
  expect(
    sql("SELECT count(*) AS n FROM jobs WHERE verified_open_at=123").get(),
  ).toEqual({ n: 2 });
});

test("verified open only stamps requested found jobs without closure evidence", () => {
  const open = job();
  const note = job();
  sql("UPDATE jobs SET stage_note='Closed: gone' WHERE id=?").run(note);
  const closed = job();
  application(closed, "failed");
  sql("UPDATE applications SET posting_closed=1 WHERE job_id=?").run(closed);
  const error = job();
  application(error, "failed");
  sql(
    "UPDATE applications SET error='The posting is closed: gone' WHERE job_id=?",
  ).run(error);
  const resume = job();
  sql(`INSERT INTO resumes(job_id,level,state,updated_at,error)
    VALUES (?,'original','failed',1,'Failure: The posting is closed: gone')`).run(
    resume,
  );
  job(); // unrelated open job
  markVerifiedOpen(
    sql,
    [note, closed, error, resume, job("hidden"), job("found", "person"), open],
    456,
  );
  expect(
    sql("SELECT id FROM jobs WHERE verified_open_at IS NOT NULL").all(),
  ).toEqual([{ id: open }]);
});
