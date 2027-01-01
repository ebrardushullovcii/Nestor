import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSameUrlSendLedgerMatches } from "../../applications/application-store";
import { sentPages } from "./sent-postings";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";

const stores: JobStore[] = [];
const folders: string[] = [];

function openFile(file: string): JobStore {
  const store = openJobStore(file);
  stores.push(store);
  return store;
}

function tempFile(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "nestor-send-ledger-"));
  folders.push(folder);
  return path.join(folder, "job-finder.sqlite");
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function listing(index: number): FoundJob {
  return {
    title: `Platform Engineer ${index}`,
    company: `Employer ${index}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.test/jobs/${1000 + index}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "board.test",
    sourceJobId: String(1000 + index),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Build systems for employer ${index}.`,
    facts: { fullListingRead: true },
  };
}

const formUrl = (name: string) => `https://ats.test/acme/jobs/${name}`;
const execution = (url: string) =>
  JSON.stringify({ stepReceipts: [{ kind: "final", url }] });
const outcome = (url: string, result = "submitted") => {
  const address = new URL(url);
  return JSON.stringify({
    outcome: result,
    attemptedAt: "2026-01-02T03:04:05.000Z",
    idempotencyKey: `key-${address.pathname}`,
    evidence: [
      {
        summary: "The site confirmed the application.",
        destination: { origin: address.origin, safePath: address.pathname },
      },
    ],
  });
};

/** Six sent applications, each with its own form address in its records. */
function seed(store: JobStore): number[] {
  const { ids } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 6 }, (_, index) => listing(index)),
  });
  return store.transaction(() =>
    ids.map((jobId, index) => {
      const id = Number(
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
             VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)`,
          )
          .run(jobId, 1_000 + index, 2_000 + index, 3_000 + index)
          .lastInsertRowid,
      );
      store
        .sql(
          `INSERT INTO application_details
            (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
           VALUES (?, 1, '{}', ?, ?, 'test')`,
        )
        .run(
          id,
          execution(formUrl(`${7000 + index}`)),
          JSON.stringify({ pageUrl: formUrl(`${8000 + index}`) }),
        );
      return id;
    }),
  );
}

/** Every address the tests ever write, so a stale entry has nowhere to hide. */
const PROBES = [
  ...Array.from(
    { length: 6 },
    (_, index) => `https://board.test/jobs/${1000 + index}`,
  ),
  ...Array.from({ length: 6 }, (_, index) => formUrl(`${7000 + index}`)),
  ...Array.from({ length: 6 }, (_, index) => formUrl(`${8000 + index}`)),
  ...["7900", "8900", "9100", "9200", "9300", "9400", "9500"].map(formUrl),
];

function answers(store: JobStore) {
  return PROBES.map((url) => ({
    url,
    matches: readSameUrlSendLedgerMatches(store, { urls: [url] }),
  }));
}

function applicationIds(store: JobStore, url: string): (number | null)[] {
  return readSameUrlSendLedgerMatches(store, { urls: [url] }).map(
    (match) => match.applicationId,
  );
}

describe("same-address send ledger", () => {
  it("answers as a first read of the file does after each kind of change to an application's records", () => {
    const file = tempFile();
    const store = openFile(file);
    const [first, second, third, fourth, fifth] = seed(store) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const touch = (id: number) =>
      store
        .sql("UPDATE applications SET updated_at = updated_at + 1 WHERE id = ?")
        .run(id);
    // A connection that has read nothing yet reads every record afresh.
    const expectSameAsFirstRead = () => {
      const fresh = openJobStore(file);
      try {
        expect(answers(store)).toEqual(answers(fresh));
      } finally {
        fresh.close();
      }
    };

    expect(applicationIds(store, formUrl("7000"))).toEqual([first]);
    expect(applicationIds(store, formUrl("8001"))).toEqual([second]);
    expectSameAsFirstRead();

    // The sent form's address changes.
    store.transaction(() => {
      store
        .sql(
          "UPDATE application_details SET execution_json = ? WHERE application_id = ?",
        )
        .run(execution(formUrl("7900")), first);
      touch(first);
    });
    expect(applicationIds(store, formUrl("7900"))).toEqual([first]);
    expect(applicationIds(store, formUrl("7000"))).toEqual([]);
    expectSameAsFirstRead();

    // The reviewed page changes.
    store.transaction(() => {
      store
        .sql(
          "UPDATE application_details SET review_json = ? WHERE application_id = ?",
        )
        .run(JSON.stringify({ pageUrl: formUrl("8900") }), second);
      touch(second);
    });
    expect(applicationIds(store, formUrl("8900"))).toEqual([second]);
    expect(applicationIds(store, formUrl("8001"))).toEqual([]);
    expectSameAsFirstRead();

    // A receipt names where the application landed.
    store
      .sql(
        "UPDATE applications SET submission_outcome_json = ?, updated_at = updated_at + 1 WHERE id = ?",
      )
      .run(outcome(formUrl("9100")), third);
    expect(applicationIds(store, formUrl("9100"))).toEqual([third]);
    expectSameAsFirstRead();

    // The receipt is replaced by one that says it was not sent.
    store
      .sql(
        `UPDATE applications SET submission_outcome_json = ?, state = 'failed',
           submitted_at = NULL, updated_at = updated_at + 1 WHERE id = ?`,
      )
      .run(outcome(formUrl("9100"), "not_submitted"), third);
    expect(applicationIds(store, formUrl("9100"))).toEqual([]);
    expectSameAsFirstRead();

    // The records are written again as a whole row.
    store.transaction(() => {
      store
        .sql(
          `INSERT OR REPLACE INTO application_details
            (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
           VALUES (?, 2, '{}', ?, NULL, 'test')`,
        )
        .run(fourth, execution(formUrl("9200")));
      touch(fourth);
    });
    expect(applicationIds(store, formUrl("9200"))).toEqual([fourth]);
    expect(applicationIds(store, formUrl("7003"))).toEqual([]);
    expect(applicationIds(store, formUrl("8003"))).toEqual([]);
    expectSameAsFirstRead();

    // The records are removed.
    store.transaction(() => {
      store
        .sql("DELETE FROM application_details WHERE application_id = ?")
        .run(fifth);
      touch(fifth);
    });
    expect(applicationIds(store, formUrl("7004"))).toEqual([]);
    expect(applicationIds(store, "https://board.test/jobs/1004")).toEqual([
      fifth,
    ]);
    expectSameAsFirstRead();

    // Cleared caches are filled again from the file.
    store.releaseMemory();
    expectSameAsFirstRead();
  });

  it("forgets what it read inside a write that was rolled back", () => {
    const store = openFile(":memory:");
    const [first] = seed(store) as [number, ...number[]];
    expect(applicationIds(store, formUrl("7000"))).toEqual([first]);

    expect(() =>
      store.transaction(() => {
        store
          .sql(
            `UPDATE application_details SET execution_json = ? WHERE application_id = ?`,
          )
          .run(execution(formUrl("9300")), first);
        store
          .sql(
            "UPDATE applications SET updated_at = updated_at + 1 WHERE id = ?",
          )
          .run(first);
        // Read while the change is still open, then abandon it.
        expect(applicationIds(store, formUrl("9300"))).toEqual([first]);
        throw new Error("abandon");
      }),
    ).toThrow("abandon");

    expect(applicationIds(store, formUrl("9300"))).toEqual([]);
    expect(applicationIds(store, formUrl("7000"))).toEqual([first]);

    // A later change must not be mistaken for the abandoned one.
    store.transaction(() => {
      store
        .sql(
          "UPDATE application_details SET execution_json = ? WHERE application_id = ?",
        )
        .run(execution(formUrl("9400")), first);
      store
        .sql("UPDATE applications SET updated_at = updated_at + 1 WHERE id = ?")
        .run(first);
    });
    expect(applicationIds(store, formUrl("9400"))).toEqual([first]);
    expect(applicationIds(store, formUrl("9300"))).toEqual([]);
    expect(applicationIds(store, formUrl("7000"))).toEqual([]);
  });

  it("discards cached evidence when a single journal trigger is missing", () => {
    const store = openFile(tempFile());
    const [first] = seed(store) as [number, ...number[]];
    expect(applicationIds(store, formUrl("7000"))).toEqual([first]);
    store.db.exec("DROP TRIGGER temp.history_application_details_update");
    store
      .sql(
        "UPDATE application_details SET execution_json=? WHERE application_id=?",
      )
      .run(execution(formUrl("9500")), first);
    expect(applicationIds(store, formUrl("7000"))).toEqual([]);
    expect(applicationIds(store, formUrl("9500"))).toEqual([first]);
    store
      .sql(
        "UPDATE application_details SET execution_json=? WHERE application_id=?",
      )
      .run(execution(formUrl("9400")), first);
    expect(applicationIds(store, formUrl("9400"))).toEqual([first]);
  });

  it.each(["pages", "ledger"])(
    "holds a snapshot across a concurrent deletion during the %s rebuild",
    (reader) => {
      const file = tempFile();
      const store = openFile(file);
      const [first] = seed(store) as [number, ...number[]];
      const other = openFile(file);
      const jobId = Number(
        store.sql("SELECT job_id FROM applications WHERE id=?").get(first)!
          .job_id,
      );
      const read = () =>
        reader === "pages"
          ? sentPages(store.sql, jobId).has("ats.test/acme/jobs/7000")
          : applicationIds(store, formUrl("7000")).includes(first);
      // The cold detail statement is prepared after the ID query has returned.
      const prepare = store.db.prepare.bind(store.db);
      let deleted = false;
      const reads = vi
        .spyOn(store.db, "prepare")
        .mockImplementation((query) => {
          if (
            query.includes("WHERE a.id IN (SELECT value FROM json_each(?))")
          ) {
            other.sql("DELETE FROM applications WHERE id=?").run(first);
            deleted = true;
          }
          return prepare(query);
        });
      try {
        expect(read()).toBe(true);
        expect(deleted).toBe(true);
        expect(store.db.isTransaction).toBe(false);
        expect(read()).toBe(false);
      } finally {
        reads.mockRestore();
      }
    },
  );

  it("reads again after another connection changes an application's records", () => {
    const file = tempFile();
    const store = openFile(file);
    const [first, second] = seed(store) as [number, number, ...number[]];
    expect(applicationIds(store, formUrl("7000"))).toEqual([first]);
    expect(applicationIds(store, formUrl("7001"))).toEqual([second]);

    // This connection's own change tracking never sees the other's write.
    const other = openFile(file);
    other
      .sql(
        "UPDATE application_details SET execution_json = ? WHERE application_id = ?",
      )
      .run(execution(formUrl("9500")), first);

    expect(applicationIds(store, formUrl("9500"))).toEqual([first]);
    expect(applicationIds(store, formUrl("7000"))).toEqual([]);
    expect(applicationIds(store, formUrl("7001"))).toEqual([second]);
    expect(answers(store)).toEqual(answers(other));
  });
});
