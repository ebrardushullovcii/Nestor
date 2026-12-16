import { ReplyCheckFindingSchema, TrackerRowSchema } from "@nestor/contracts";
import { expect, it, onTestFinished } from "vitest";

import { openJobStore } from "./job-store";
import { createTrackerStore, trackerPageSql } from "./tracker";

const checkedAt = "2026-12-15T14:00:00.000Z";
const now = Date.parse(checkedAt);

function setup() {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  const { sql } = store;
  sql(`INSERT INTO jobs
       (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
       VALUES (1, 'applied', 0, 'Engineer', 'Acme', 'Remote', 0, 0, 'Board', 'https://board.test/1')`).run();
  sql(`INSERT INTO tracker (job_id, status, status_at, status_source, applied_at)
       VALUES (1, 'applied', 0, 'apply', 0)`).run();
  return { sql, tracker: createTrackerStore(store) };
}

// Simulate a receipt and the corresponding Undo as written before precision
// and board provenance existed. Both events have the same fingerprint.
function legacyReceipt(at: number) {
  const { sql, tracker } = setup();
  const snapshot = () => sql(`SELECT job_id, status, status_at, status_change_id,
    status_source, manual_status_at, archived_at FROM tracker WHERE job_id = 1`).get();
  const before = snapshot();
  sql(`UPDATE tracker SET status = 'interview', status_source = 'mailbox',
       status_at = ?, status_change_id = 'legacy' WHERE job_id = 1`).run(at);
  sql(`INSERT INTO tracker_events (job_id, kind, at, title, source, message_fingerprint, due_at)
       VALUES (1, 'interview', ?, 'Screen', 'mailbox', 'receipt', ?),
              (1, 'status', ?, 'Interview', 'mailbox', 'receipt', NULL)`).run(at, now + 1000, at);
  sql(`INSERT INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at)
       VALUES ('receipt', 1, 1, 'interview', ?)`).run(now);
  const events = sql(`SELECT id, job_id, kind, at, title, body, due_at, done_at, place,
    source, edited_at, message_fingerprint FROM tracker_events`).all();
  const items = [
    { target: { table: "tracker", job_id: 1 }, before, after: snapshot() },
    ...events.map((after) => ({
      target: { table: "tracker_events", id: after.id }, before: null, after,
    })),
  ];
  sql("INSERT INTO tracker_undo (at, items_json) VALUES (?, ?)").run(now, JSON.stringify(items));
  return { sql, tracker };
}

it("reads a legacy check time as recorded for both events and the stage without changing old Undo", () => {
  const { tracker, sql } = legacyReceipt(now);
  const stored = () => ["tracker", "tracker_events", "tracker_undo", "tracker_reply_dedupe"]
    .map((table) => sql(`SELECT * FROM ${table}`).all());
  const before = stored();
  const status = { statusAt: checkedAt, statusAtPrecision: "unknown", statusSource: "mailbox" };
  const event = { at: checkedAt, atPrecision: "unknown", source: "mailbox" };
  expect(TrackerRowSchema.parse(tracker.getRow(1))).toMatchObject(status);
  expect(tracker.list().rows).toMatchObject([status]);
  expect(tracker.events(1)).toMatchObject([
    { ...event, kind: "status" }, { ...event, kind: "interview" },
  ]);
  expect(tracker.agenda(1, 10, now)).toMatchObject([{ event }]);
  expect(tracker.eligibleApplicationsForReplyCheck()).toMatchObject([{ ...status, events: [event] }]);
  expect(stored()).toEqual(before);
  expect(tracker.undoChange(1, 1)).toMatchObject({ changed: 3, skipped: 0 });
  expect(tracker.getRow(1)?.status).toBe("applied");
  expect(tracker.getRow(1)).not.toHaveProperty("statusAtPrecision");
  expect(tracker.events(1)).toEqual([]);
  expect(sql("SELECT fingerprint FROM tracker_reply_dedupe").all()).toEqual([{ fingerprint: "receipt" }]);
});

it("keeps a known legacy arrival distinct from its receipt time", () => {
  const { tracker } = legacyReceipt(now - 1000);
  expect(tracker.getRow(1)).not.toHaveProperty("statusAtPrecision");
  expect(tracker.eligibleApplicationsForReplyCheck([1])[0]).not.toHaveProperty("statusAtPrecision");
  for (const event of tracker.events(1)) {
    expect(event.at).toBe("2026-12-15T13:59:59.000Z");
    expect(event).not.toHaveProperty("atPrecision");
  }
});

it("does not infer precision from a coincident time on a manual status or unrelated event", () => {
  const { tracker, sql } = legacyReceipt(now);
  sql(`UPDATE tracker SET status_source = 'manual' WHERE job_id = 1`).run();
  sql(`INSERT INTO tracker_events (job_id, kind, at, title, source, message_fingerprint)
       VALUES (1, 'status', ?, 'Interview', 'manual', 'receipt'),
              (1, 'reply', ?, 'Other', 'mailbox', 'other')`).run(now, now);
  expect(tracker.getRow(1)).not.toHaveProperty("statusAtPrecision");
  for (const event of tracker.events(1).slice(0, 2)) expect(event).not.toHaveProperty("atPrecision");
});

it.each([
  ["board", "unknown", "unknown"],
  ["board", "2026-12-14", "day"],
  ["mailbox", checkedAt, undefined],
] as const)("reads current %s precision for %s, even at the check instant", (source, messageDate, precision) => {
  const { tracker } = setup();
  tracker.applyReplyFindings({
    now, source, timeZone: "UTC",
    findings: [ReplyCheckFindingSchema.parse({
      jobId: 1, title: "Declined", outcome: "rejected",
      messageRef: { messageDate, subjectKey: "Update" },
    })],
  });
  const row = tracker.list().rows[0]!;
  expect(row.statusSource).toBe(source);
  expect(row.statusAtPrecision).toBe(precision);
  const application = tracker.eligibleApplicationsForReplyCheck([1])[0]!;
  expect(application.statusAtPrecision).toBe(precision);
  expect(application.events[0]?.atPrecision).toBe(precision);
  expect(tracker.events(1).map((event) => event.atPrecision)).toEqual([precision, precision]);
});

it("takes precision from the last stage change when two mail updates share a timestamp", () => {
  const { tracker } = setup();
  tracker.applyReplyFindings({
    now, timeZone: "UTC",
    findings: [
      ReplyCheckFindingSchema.parse({
        jobId: 1, title: "Screen", outcome: "interview",
        messageRef: { messageDate: "unknown", subjectKey: "Screen" },
      }),
      ReplyCheckFindingSchema.parse({
        jobId: 1, title: "Declined", outcome: "rejected",
        messageRef: { messageDate: checkedAt, subjectKey: "Declined" },
      }),
    ],
  });
  expect(tracker.getRow(1)).toMatchObject({ status: "rejected", statusAt: checkedAt });
  expect(tracker.getRow(1)).not.toHaveProperty("statusAtPrecision");
  expect(tracker.events(1).filter((event) => event.kind === "status")
    .map((event) => event.atPrecision)).toEqual([undefined, "unknown"]);
});

it("uses indexed status and fingerprint lookups for tracker pages", () => {
  const { sql } = setup();
  const plan = sql(`EXPLAIN QUERY PLAN ${trackerPageSql("recent", "1")}`).all(51)
    .map((row) => row.detail).join("\n");
  expect(plan).toContain("SEARCH e USING INDEX tracker_events_by_job (job_id=? AND at=?)");
  expect(plan).toMatch(/SEARCH d USING INDEX \S+ \(fingerprint=\?\)/);
});
