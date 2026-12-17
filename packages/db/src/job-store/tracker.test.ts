import {
  AI_ACCESS_MESSAGES,
  JobFilterSchema,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
} from "@nestor/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  createResumeStore,
  createSendGuards,
  openJobStore,
  seedTrackerDemo,
  readInterviews,
  type JobStore,
} from "./job-store";
import { createTrackerStore, trackerPageSql } from "./tracker";

const stores: JobStore[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});

function job(n: number): FoundJob {
  return {
    title: `Data Engineer ${n}`,
    company: `Northfield ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

/** Approved jobs Apply has queued and then sent. */
function sent(count: number) {
  const store = openJobStore(":memory:");
  stores.push(store);
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: count }, (_, i) => job(i + 1)),
  });
  approveOriginalResumesForTests(store, added);
  createApplicationStore(store).applyJobs({ selection: { ids: added } });
  const tracker = createTrackerStore(store);
  const send = (ids: readonly number[]) =>
    store
      .sql(
        `UPDATE applications SET state = 'submitted', submitted_at = updated_at
       WHERE job_id IN (SELECT value FROM json_each(?))`,
      )
      .run(JSON.stringify(ids));
  return { store, tracker, ids: added, send };
}

describe("applications tracker", () => {
  it("lets one application in a reply batch be undone independently, preserving later edits", () => {
    const { store, tracker, ids, send } = sent(3);
    send(ids);
    const first = ids[0]!;
    const second = ids[1]!;
    const journal = tracker.setStatus([first, second], "rejected").undoId!;
    for (const id of [first, second]) {
      store.sql(
        `INSERT INTO tracker_reply_changes
           (undo_id, job_id, status_before, status_after, outcome, automatic)
         VALUES (?, ?, 'applied', 'rejected', 'rejected', 1)`,
      ).run(journal, id);
    }
    expect(tracker.replyChanges()).toHaveLength(2);
    expect(tracker.undoChange(journal, ids[2])).toEqual({ changed: 0, skipped: 0 });
    expect(tracker.replyChanges()).toHaveLength(2);
    expect(tracker.undoChange(journal, first).changed).toBeGreaterThan(0);
    expect(tracker.getRow(first)?.status).toBe("applied");
    expect(tracker.getRow(second)?.status).toBe("rejected");
    expect(tracker.replyChanges()).toEqual([expect.objectContaining({
      undoId: journal, jobId: second, automatic: true, source: "mailbox",
      statusBefore: "applied", statusAfter: "rejected",
    })]);
    expect(tracker.undoChange(journal, first).changed).toBe(0);
    tracker.setStatus([second], "interview");
    expect(tracker.undoChange(journal).skipped).toBeGreaterThan(0);
    expect(tracker.getRow(second)?.status).toBe("interview");
    expect(tracker.replyChanges()).toEqual([]);
  });

  it("projects historical presses once per application and respects operator decisions, Undo and archive", async () => {
    const { store, tracker, ids } = sent(5);
    const apps = createApplicationStore(store);
    const rows = ids.map((jobId) => apps.forJobs([jobId])[0]!);
    const at = "2026-12-01T10:00:00.000Z";
    const record = (
      index: number,
      key: string,
      revision: string,
      uncertain = true,
    ) => {
      const row = rows[index]!;
      const receipt = SubmissionOutcomeRecordSchema.parse({
        id: `out_${key}_${revision}`,
        idempotencyKey: key,
        preflightId: `pre_${key}`,
        authorityEnvelopeId: "env_test",
        authorityRevision: 1,
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_1`,
        outcome: uncertain ? "outcome_uncertain" : "not_submitted",
        attemptedAt: at,
        verifiedAt: uncertain ? null : at,
        evidence: [
          {
            id: `ev_${key}_${revision}`,
            kind: "operator_confirmation",
            observedAt: at,
            destination: { origin: "https://example.test", safePath: "/apply" },
            artifactRefId: null,
            summary: `Evidence ${key} ${revision}`,
          },
        ],
        retry: {
          eligible: false,
          blockReason: uncertain ? "outcome_uncertain" : "policy_decision",
        },
      });
      store
        .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
        .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
      const {
        idempotencyKey,
        preflightId,
        authorityEnvelopeId,
        authorityRevision,
        jobId,
        applicationRecordId,
        runId,
        resultId,
        outcome,
      } = receipt;
      store
        .sql(
          `INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET value=excluded.value`,
        )
        .run(
          `sk_${key}`,
          key,
          receipt.preflightId,
          JSON.stringify({
            id: `sk_${key}`,
            idempotencyKey,
            preflightId,
            authorityEnvelopeId,
            authorityRevision,
            jobId,
            applicationRecordId,
            runId,
            resultId,
            outcome,
            outcomeId: receipt.id,
            status: uncertain ? "outcome_uncertain" : "resolved",
            revision: 1,
            createdAt: at,
            updatedAt: at,
            armedAt: at,
            revokedAt: null,
          }),
        );
      return receipt;
    };
    const save = (index: number, receipt: ReturnType<typeof record>) =>
      store
        .sql(
          `UPDATE applications SET attempt=?, state=?, posting_closed=?, disposition=?,
        submission_outcome_id=?, submission_outcome_json=? WHERE id=?`,
        )
        .run(
          index === 2 ? 2 : 1,
          index === 4 ? "uncertain" : "stopped",
          Number(index === 2),
          index === 3 ? "blocked" : null,
          receipt.id,
          JSON.stringify(receipt),
          rows[index]!.id,
        );
    save(0, record(0, "first", "press"));
    save(1, record(1, "second", "press"));
    save(2, record(2, "fourth", "failed", false));
    const siblings = ["one", "two", "three"];
    for (const key of siblings) {
      record(2, key, "press");
      record(2, key, "checked", false);
    }
    save(3, record(3, "stale", "press"));
    save(4, record(4, "current", "press"));
    // Only the application still waiting on its send's outcome is open
    // work, as Home and Applications' Unconfirmed filter count it. The
    // stopped, closed and blocked ones were settled as work: their uncertain
    // presses stay in their send history, not in Needs you.
    expect(tracker.counts()).toMatchObject({ needs_you: 1, not_sent: 4 });
    const checked = record(3, "stale", "checked", false);
    expect(tracker.counts()).toMatchObject({ needs_you: 1, not_sent: 4 });
    for (const key of siblings) record(2, key, "undo");

    const filters = { statuses: ["needs_you" as const] };
    const active = tracker.list(filters);
    expect(active).toMatchObject({
      total: 1,
      counts: { needs_you: 1, not_sent: 4, applying: 0 },
    });
    expect(active.rows).toMatchObject([
      { id: ids[4], work: "uncertain", status: "applying", attemptedAt: at },
    ]);
    expect(tracker.selectedIds({ filter: filters, except: [] })).toEqual([
      ids[4],
    ]);
    expect(tracker.list({ ...filters, text: "Northfield" }).total).toBe(1);
    expect(
      tracker
        .list({ statuses: ["not_sent"] })
        .rows.map((row) => row.id)
        .sort(),
    ).toEqual(ids.slice(0, 4).sort());
    expect(apps.getSubmissionReceipt(rows[3]!.id)).toEqual(checked);
    expect(apps.needsYou.counts().applicationActions).toBe(1);
    expect(
      apps
        .listApplications({ state: "uncertain" })
        .rows.map((row) => [row.id, row.uncertainSendCount]),
    ).toEqual([[rows[4]!.id, 1]]);
    // History intact: the stopped ones still carry their unconfirmed presses.
    expect(apps.getSendReview(rows[0]!.id)?.uncertainCount).toBe(1);
    expect(apps.getSendReview(rows[1]!.id)?.uncertainCount).toBe(1);
    const closed = rows[2]!;
    expect(apps.getApplication(closed.id)).toMatchObject({
      state: "closed",
      attempt: 2,
    });
    const review = apps.getSendReview(closed.id)!;
    expect(review.uncertainCount).toBe(3);
    expect([review.receipt!, ...review.others].map((r) => r.id).sort()).toEqual(
      ["out_fourth_failed", "out_one_undo", "out_three_undo", "out_two_undo"],
    );
    expect(apps.canResolveUncertainSend(closed.id, review.receipt!)).toBe(true);
    tracker.setArchived([closed.jobId], true);
    expect(tracker.counts().needs_you).toBe(1);
    expect(apps.needsYou.counts().applicationActions).toBe(1);
    expect(apps.listApplications({ state: "uncertain" }).rows).toHaveLength(1);
    expect(tracker.list({ archived: true }).rows).toMatchObject([
      { id: closed.jobId },
    ]);
    const guards = createSendGuards(store);
    for (const key of siblings) {
      const prior = [review.receipt!, ...review.others].find(
        (r) => r.idempotencyKey === key,
      )!;
      const outcome = SubmissionOutcomeRecordSchema.parse({
        ...prior,
        id: `out_${key}_rechecked`,
        outcome: "not_submitted",
        verifiedAt: at,
        retry: { eligible: false, blockReason: "policy_decision" },
      });
      const result = await guards.resolveSubmissionOutcome({
        expectedOutcomeId: prior.id,
        expectedIdempotencyRevision: 1,
        outcome,
      });
      expect(result.status).toBe("recorded");
      expect(apps.resolveUncertainSend(closed.id, outcome)).toBe(true);
    }
    expect(apps.getSendReview(closed.id)?.uncertainCount).toBe(0);
    const closedRow = tracker.getRow(closed.jobId);
    expect(closedRow?.work).toBe("closed");
    expect(closedRow?.archivedAt).toEqual(expect.any(String));
    expect(
      store
        .sql(
          "SELECT state, posting_closed, submission_outcome_id FROM applications WHERE id=?",
        )
        .get(closed.id),
    ).toEqual({
      state: "stopped",
      posting_closed: 1,
      submission_outcome_id: "out_fourth_failed",
    });
    expect(store.sql("SELECT COUNT(*) AS n FROM send_outcomes").get()).toEqual({
      n: 18,
    });
    const stopped = rows[0]!;
    tracker.setArchived([stopped.jobId], true);
    const prior = apps.getSubmissionReceipt(stopped.id)!;
    const confirmed = SubmissionOutcomeRecordSchema.parse({
      ...prior,
      id: "out_first_verified",
      outcome: "submitted",
      verifiedAt: at,
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    expect(
      (
        await guards.resolveSubmissionOutcome({
          expectedOutcomeId: prior.id,
          expectedIdempotencyRevision: 1,
          outcome: confirmed,
        })
      ).status,
    ).toBe("recorded");
    const stoppedRow = tracker.getRow(stopped.jobId);
    expect(stoppedRow?.status).toBe("applied");
    expect(stoppedRow?.archivedAt).toEqual(expect.any(String));
    expect(apps.getSubmissionReceipt(stopped.id)).toEqual(confirmed);
  });

  it("counts the full bulk selection beyond 1,000 across pages and searches", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 1030 }, (_, i) => job(i + 1)),
    });
    seedTrackerDemo(store, added);
    const tracker = createTrackerStore(store);
    tracker.setStatus(added.slice(0, 5), "interview");
    const filter = { statuses: ["applied" as const], text: "Northfield" };
    const first = tracker.list({ ...filter, limit: 50 });
    expect(first).toMatchObject({ total: 1025, totalCapped: false });
    expect(first.rows).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    expect(tracker.list({ ...filter, cursor: first.nextCursor }).total).toBe(
      tracker.selectedIds({ filter, except: [] }).length,
    );
    expect(tracker.list().total).toBe(1030);
    expect(tracker.list({ statuses: ["applied", "applied"] }).total).toBe(1025);
  });

  it("tracks an application from Apply's queue to sent, and the job leaves Shortlisted", () => {
    const { store, tracker, ids, send } = sent(2);
    expect(tracker.counts().applying).toBe(2);
    expect(tracker.list().rows.map((row) => row.work)).toEqual([
      "queued",
      "queued",
    ]);

    send([ids[0]!]);
    const row = tracker.getRow(ids[0]!)!;
    expect(row.status).toBe("applied");
    expect(row.appliedAt).not.toBeNull();
    expect(row.work).toBeNull();
    expect(store.getJob(ids[0]!)?.stage).toBe("applied");
    expect(tracker.counts()).toMatchObject({ applying: 1, applied: 1 });
  });

  it("schedules only the exact recorded application and positive attempt identity", () => {
    const { store } = sent(1);
    const apps = createApplicationStore(store);
    const { id, attempt } = apps.claimNext()!;
    expect(apps.beginSubmission(id, attempt)).toBe(true);
    apps.submissionUnknown(id, attempt);
    const app = `application_${id}`;
    const check = (resultId: string) => {
      const receipt = { applicationRecordId: app, outcome: "outcome_uncertain", resultId };
      store.sql("UPDATE applications SET submission_outcome_json=? WHERE id=?").run(JSON.stringify(receipt), id);
      return apps.scheduleReceiptCheck(id, attempt);
    };
    expect(check(`${app}_attempt_0`)).toBe(false);
    expect(check(`${app}_attempt_01`)).toBe(false);
    expect(check(`${app}Xattempt_1`)).toBe(false);
    expect(check(`${app}_attempt_${attempt + 1}`)).toBe(false);
    expect(check(`${app}_attempt_${attempt}`)).toBe(true);
  });

  it("counts a pending receipt check as work and keeps the send uncertain until the check ends", () => {
    const { store, tracker, send } = sent(2);
    const apps = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const shortlist = JobFilterSchema.parse({ stage: "resume" });
    const scheduled = apps.claimNext()!;
    const other = apps.claimNext()!;
    const { id, attempt, jobId } = scheduled;
    expect(apps.scheduleReceiptCheck(id, attempt + 1)).toBe(false);
    expect(apps.beginSubmission(id, attempt)).toBe(true);
    expect(apps.scheduleReceiptCheck(id, attempt)).toBe(true);
    expect(apps.scheduleReceiptCheck(id, attempt)).toBe(false);
    expect(apps.hasPendingReceiptCheck()).toBe(false);
    apps.submissionUnknown(id, attempt);
    expect(apps.beginSubmission(other.id, other.attempt)).toBe(true);
    apps.submissionUnknown(other.id, other.attempt);

    expect(apps.pendingReceiptChecks().map((row) => row.id)).toEqual([id]);
    expect(apps.getSendReview(id)?.uncertainCount).toBe(1);
    expect(apps.getApplication(id)).toMatchObject({
      receiptCheckPending: true,
      state: "uncertain",
    });
    expect(tracker.counts()).toMatchObject({ applying: 1, needs_you: 1 });
    expect(tracker.list({ statuses: ["applying"] }).rows).toMatchObject([
      { id: jobId, receiptCheckPending: true, work: "uncertain" },
    ]);
    expect(tracker.list({ statuses: ["needs_you"] }).rows).toMatchObject([
      { id: other.jobId },
    ]);
    expect(apps.listApplications({ state: "uncertain" }).rows).toMatchObject([
      { id: other.id },
    ]);
    expect(apps.needsYou.counts().applicationActions).toBe(1);
    expect(resumes.statusCounts(shortlist)).toMatchObject({
      checking_receipt: 1,
      uncertain: 1,
    });
    expect(
      store.listJobs({ ...shortlist, shortlistStatus: "checking_receipt" }).rows,
    ).toMatchObject([{ id: jobId }]);

    expect(apps.finishReceiptCheck(id, attempt + 1)).toBe(false);
    expect(apps.hasPendingReceiptCheck()).toBe(true);
    expect(apps.finishReceiptCheck(id, attempt)).toBe(true);
    expect(apps.hasPendingReceiptCheck()).toBe(false);
    expect(apps.needsYou.counts().applicationActions).toBe(2);
    expect(tracker.counts()).toMatchObject({ applying: 0, needs_you: 2 });
    const afterCheck = resumes.statusCounts(shortlist);
    expect(afterCheck.checking_receipt ?? 0).toBe(0);
    expect(afterCheck.uncertain).toBe(2);

    expect(apps.scheduleReceiptCheck(id, attempt)).toBe(true);
    send([jobId]);
    expect(apps.scheduleReceiptCheck(id, attempt)).toBe(false);
    // Reopening the same receipt later must not revive the interrupted check.
    store.sql(
      "UPDATE applications SET state='uncertain', submitted_at=NULL WHERE id=?",
    ).run(id);
    expect(apps.hasPendingReceiptCheck()).toBe(false);
    expect(apps.needsYou.counts().applicationActions).toBe(2);
  });

  it("tracks delayed check_at timing across due queries, tracker rows, and explicit stop", () => {
    const { store, tracker } = sent(2);
    const apps = createApplicationStore(store);
    const delayed = apps.claimNext()!;
    const immediate = apps.claimNext()!;
    const t0 = Date.parse("2026-12-14T12:00:00.000Z");
    const checkAt = t0 + 300_000;
    const deliveryUpdates: Array<number[] | null> = [];
    store.onChange((change) => {
      if (change.deliveryChanged) deliveryUpdates.push(change.ids);
    });

    expect(apps.beginSubmission(delayed.id, delayed.attempt)).toBe(true);
    expect(
      apps.scheduleReceiptCheck(delayed.id, delayed.attempt, { checkAt }),
    ).toBe(true);
    // Re-scheduling with the same timestamp is a no-op; omitting checkAt keeps the scheduled time.
    expect(
      apps.scheduleReceiptCheck(delayed.id, delayed.attempt, { checkAt }),
    ).toBe(false);
    expect(apps.scheduleReceiptCheck(delayed.id, delayed.attempt)).toBe(false);
    apps.submissionUnknown(delayed.id, delayed.attempt);
    expect(deliveryUpdates).toEqual([[delayed.jobId], [delayed.jobId]]);

    expect(apps.hasPendingReceiptCheck()).toBe(true);
    expect(apps.hasDueReceiptCheck(t0)).toBe(false);
    expect(apps.pendingReceiptChecks({ dueAt: t0 })).toEqual([]);
    expect(apps.nextPendingReceiptCheckAt(t0)).toBe(checkAt);
    expect(apps.getApplication(delayed.id)).toMatchObject({
      state: "uncertain",
      receiptCheckPending: true,
      receiptCheckAt: new Date(checkAt).toISOString(),
    });
    expect(
      tracker
        .list({ statuses: ["applying"] })
        .rows.find((row) => row.id === delayed.jobId),
    ).toMatchObject({
      id: delayed.jobId,
      work: "uncertain",
      receiptCheckPending: true,
      receiptCheckAt: new Date(checkAt).toISOString(),
    });

    // Once due, it enters due queries and nextPendingReceiptCheckAt clears.
    expect(apps.hasDueReceiptCheck(checkAt)).toBe(true);
    expect(apps.pendingReceiptChecks({ dueAt: checkAt }).map((r) => r.id)).toEqual([
      delayed.id,
    ]);
    expect(apps.nextPendingReceiptCheckAt(checkAt)).toBeNull();

    // Immediate (NULL check_at) checks are due right away without disturbing delayed ones.
    expect(apps.beginSubmission(immediate.id, immediate.attempt)).toBe(true);
    expect(apps.scheduleReceiptCheck(immediate.id, immediate.attempt)).toBe(true);
    apps.submissionUnknown(immediate.id, immediate.attempt);
    expect(apps.hasDueReceiptCheck(t0)).toBe(true);
    expect(apps.pendingReceiptChecks({ dueAt: t0 }).map((r) => r.id)).toEqual([
      immediate.id,
    ]);
    expect(apps.nextPendingReceiptCheckAt(t0)).toBe(checkAt);

    // Explicit stop cancels the delayed check and ordinary scheduleReceiptCheck does not override it.
    expect(apps.finishReceiptCheck(delayed.id, delayed.attempt, "stopped")).toBe(
      true,
    );
    expect(deliveryUpdates.at(-1)).toEqual([delayed.jobId]);
    expect(apps.nextPendingReceiptCheckAt(t0)).toBeNull();
    expect(
      apps.scheduleReceiptCheck(delayed.id, delayed.attempt, {
        checkAt: checkAt + 60_000,
      }),
    ).toBe(false);
    // An explicit fresh check reschedule can re-arm it.
    expect(
      apps.scheduleReceiptCheck(delayed.id, delayed.attempt, {
        checkAt: checkAt + 60_000,
        reschedule: true,
      }),
    ).toBe(true);
    expect(apps.nextPendingReceiptCheckAt(t0)).toBe(checkAt + 60_000);
  });

  it("keeps a recoverable account pause active in the tracker and Shortlisted until Stop", () => {
    const { store, tracker, ids } = sent(3);
    const [waiting, ordinary, active] = ids as [number, number, number];
    const apps = createApplicationStore(store);
    const pause = store.sql(
      "UPDATE applications SET state = 'failed', error = ? WHERE job_id = ?",
    );
    const message = `Apply: ${AI_ACCESS_MESSAGES.funding}`;
    pause.run(message, waiting);
    pause.run("Site could not open.", ordinary);
    const shortlist = JobFilterSchema.parse({ stage: "resume" });
    const resumes = createResumeStore(store);
    expect(tracker.counts()).toMatchObject({ applying: 2, not_sent: 1 });
    expect(tracker.list({ statuses: ["not_sent"] }).rows).toMatchObject([
      { id: ordinary, work: "failed" },
    ]);
    expect(tracker.getRow(waiting)).toMatchObject({
      status: "applying",
      work: "failed",
      workError: message,
    });
    expect(
      tracker.selectedIds({ filter: { statuses: ["applying"] }, except: [] }).sort(),
    ).toEqual([waiting, active]);
    expect(resumes.statusCounts(shortlist)).toMatchObject({
      apply_paused: 1,
      apply_failed: 1,
      applying: 1,
      can_apply: 1,
    });
    expect(store.listJobs({ ...shortlist, shortlistStatus: "apply_paused" }).rows)
      .toMatchObject([{ id: waiting }]);
    expect(tracker.setArchived([waiting], true).changed).toBe(0);
    const row = apps.forJobs([waiting])[0]!;
    expect(apps.stopByCause(row.id, "person")).toBe(true);
    expect(tracker.counts()).toMatchObject({ applying: 1, not_sent: 2 });
    expect(tracker.setArchived([waiting], true).changed).toBe(1);
    expect(tracker.getRow(waiting)?.work).toBe("stopped");
  });

  it("counts and lists failed, stopped, closed, and skipped applications apart from Applying", () => {
    const { store, tracker, ids } = sent(5);
    store
      .sql(
        "UPDATE applications SET state = 'failed', error = 'Page did not load' WHERE job_id = ?",
      )
      .run(ids[0]!);
    store
      .sql("UPDATE applications SET state = 'stopped' WHERE job_id = ?")
      .run(ids[1]!);
    store
      .sql(
        "UPDATE applications SET state = 'stopped', posting_closed = 1 WHERE job_id = ?",
      )
      .run(ids[2]!);
    store
      .sql(
        "UPDATE applications SET state = 'stopped', disposition = 'skipped' WHERE job_id = ?",
      )
      .run(ids[3]!);
    expect(tracker.counts()).toMatchObject({ applying: 1, not_sent: 4 });
    expect(
      tracker.list({ statuses: ["applying"] }).rows.map((row) => row.id),
    ).toEqual([ids[4]!]);
    const notSent = tracker.list({ statuses: ["not_sent"] });
    expect(notSent.total).toBe(4);
    expect(notSent.rows.map((row) => row.id).sort()).toEqual(
      [ids[0]!, ids[1]!, ids[2]!, ids[3]!].sort(),
    );
    expect(
      notSent.rows.find((row) => row.id === ids[0]!),
    ).toMatchObject({
      status: "not_sent",
      work: "failed",
      workError: "Page did not load",
    });
    expect(notSent.rows.find((row) => row.id === ids[2]!)?.work).toBe("closed");
    expect(tracker.list().total).toBe(5);
    expect(
      tracker
        .selectedIds({ filter: { statuses: ["not_sent"] }, except: [] })
        .sort(),
    ).toEqual([ids[0]!, ids[1]!, ids[2]!, ids[3]!].sort());
    expect(
      tracker
        .list({ statuses: ["applying", "not_sent"] })
        .rows.map((row) => row.id)
        .sort(),
    ).toEqual([...ids].sort());

    // Resuming a failed/stopped application moves tracker.status back from 'not_sent' to 'applying'.
    store
      .sql("UPDATE applications SET state = 'queued', error = NULL WHERE job_id = ?")
      .run(ids[0]!);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applying");
    expect(tracker.counts()).toMatchObject({ applying: 2, not_sent: 3 });

    // setStatus ignores unsent 'not_sent' rows just like 'applying' rows.
    expect(tracker.setStatus([ids[1]!], "withdrawn").changed).toBe(0);
    expect(tracker.getRow(ids[1]!)?.status).toBe("not_sent");
  });

  it("moves applications on with Undo and keeps the history", () => {
    const { tracker, ids, send } = sent(3);
    send(ids);
    const { changed, undoId } = tracker.setStatus(ids.slice(0, 2), "rejected");
    expect(changed).toBe(2);
    expect(tracker.counts()).toMatchObject({ applied: 1, rejected: 2 });
    expect(tracker.events(ids[0]!)[0]?.title).toBe("Rejected");

    tracker.undoChange(undoId!);
    expect(tracker.counts()).toMatchObject({ applied: 3, rejected: 0 });
    expect(tracker.events(ids[0]!).some((e) => e.title === "Rejected")).toBe(
      false,
    );
  });

  it("logs replies and interviews, moving the status with them, and keeps the next one in front", () => {
    const { tracker, ids, send } = sent(1);
    send(ids);
    const id = ids[0]!;
    tracker.addEvent({
      jobId: id,
      kind: "reply",
      title: "Recruiter wrote back",
    });
    expect(tracker.getRow(id)?.status).toBe("replied");

    const soon = new Date(Date.now() + 86_400_000).toISOString();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const second = tracker.addEvent({
      jobId: id,
      kind: "interview",
      title: "Panel interview",
      dueAt: later,
    });
    tracker.addEvent({
      jobId: id,
      kind: "reminder",
      title: "Send portfolio",
      dueAt: soon,
    });
    const row = tracker.getRow(id)!;
    expect(row.status).toBe("interview");
    expect(row.nextTitle).toBe("Send portfolio");

    const reminder = tracker
      .events(id)
      .find((event) => event.title === "Send portfolio")!;
    tracker.updateEvent({ id: reminder.id, done: true });
    expect(tracker.getRow(id)?.nextTitle).toBe(second.title);
  });

  it("filters by status, tag, text, due follow-ups and quiet applications, a page at a time", () => {
    const { store, tracker, ids, send } = sent(5);
    send(ids);
    tracker.setStatus([ids[0]!], "interview");
    tracker.setTags([ids[1]!, ids[2]!], ["dream"], []);
    tracker.addEvent({
      jobId: ids[3]!,
      kind: "reminder",
      title: "Follow up",
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    store
      .sql("UPDATE tracker SET status_at = ? WHERE job_id = ?")
      .run(Date.now() - 20 * 86_400_000, ids[4]!);

    expect(
      tracker.list({ statuses: ["interview"] }).rows.map((r) => r.id),
    ).toEqual([ids[0]]);
    expect(tracker.list({ tag: "dream" }).total).toBe(2);
    expect(tracker.list({ text: "Northfield 3" }).rows[0]?.id).toBe(ids[2]);
    expect(tracker.list({ due: true }).rows.map((r) => r.id)).toEqual([ids[3]]);
    expect(tracker.list({ quietForDays: 14 }).rows.map((r) => r.id)).toEqual([
      ids[4],
    ]);

    const first = tracker.list({ limit: 2 });
    const second = tracker.list({ limit: 2, cursor: first.nextCursor });
    const third = tracker.list({ limit: 2, cursor: second.nextCursor });
    const seen = [...first.rows, ...second.rows, ...third.rows].map(
      (r) => r.id,
    );
    expect(new Set(seen).size).toBe(5);
    expect(third.nextCursor).toBeNull();
  });
  it("undoes each status and note independently, preserving a later status and edited note", () => {
    const { tracker, ids, send } = sent(1);
    send(ids);
    const id = ids[0]!;
    const first = tracker.setStatus([id], "rejected");
    const note = tracker.addEvent({
      jobId: id,
      kind: "note",
      title: "Recruiter asked for samples",
    });
    tracker.setStatus([id], "offer");
    const oldStatus = tracker.undoChange(first.undoId!);
    expect(oldStatus.skipped).toBe(1);
    expect(tracker.getRow(id)?.status).toBe("offer");
    tracker.updateEvent({ id: note.id, title: "Samples sent" });
    expect(tracker.undoChange(note.undoId!).changed).toBe(0);
    expect(tracker.events(id).find((e) => e.id === note.id)?.title).toBe(
      "Samples sent",
    );
    const second = tracker.addEvent({
      jobId: id,
      kind: "note",
      title: "Asked about start date",
    });
    tracker.undoChange(second.undoId!);
    expect(tracker.events(id).map((e) => e.id)).not.toContain(second.id);
  });

  it("restores a deleted interview, next date and agenda, and undoes its automatic status", () => {
    const { tracker, ids, send } = sent(1);
    send(ids);
    const id = ids[0]!;
    const interview = tracker.addEvent({
      jobId: id,
      kind: "interview",
      title: "Phone interview",
      dueAt: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(tracker.getRow(id)?.status).toBe("interview");
    const deleted = tracker.deleteEvent(interview.id);
    expect(tracker.agenda(14, 40)).toEqual([]);
    tracker.undoChange(deleted.undoId!);
    expect(tracker.getRow(id)?.nextTitle).toBe(interview.title);
    expect(tracker.agenda(14, 40)[0]?.event.id).toBe(interview.id);
    tracker.undoChange(interview.undoId!);
    expect(tracker.getRow(id)).toMatchObject({
      status: "applied",
      nextAt: null,
    });
  });

  it("undoes tags and saved views without removing later tags or overwriting a reused view name", () => {
    const { tracker, ids, send } = sent(1);
    send(ids);
    const tags = tracker.setTags(ids, ["priority"], []);
    tracker.setTags(ids, ["remote"], []);
    tracker.undoChange(tags.undoId!);
    expect(tracker.getRow(ids[0]!)?.tags).toEqual(["remote"]);
    const view = tracker.saveView(
      "Interviews",
      {
        statuses: ["interview"],
        tag: null,
        text: "",
        due: false,
        quietForDays: null,
      },
      "next",
    );
    const deleted = tracker.deleteView(view.id);
    const replacement = tracker.saveView(
      "Interviews",
      { ...view.filter, statuses: ["offer"] },
      "recent",
    );
    expect(tracker.undoChange(deleted.undoId!)).toMatchObject({
      changed: 0,
      skipped: 1,
    });
    expect(tracker.views().views[0]?.id).toBe(replacement.id);
  });
  it("moves the whole filtered selection beyond one page, except unticked applications", () => {
    const { tracker, ids, send } = sent(205);
    send(ids);
    const selected = tracker.selectedIds({
      filter: { statuses: ["applied"] },
      except: [ids[0]!],
    });
    const result = tracker.setStatus(selected, "replied");
    expect(result.changed).toBe(204);
    expect(tracker.counts()).toMatchObject({ applied: 1, replied: 204 });
    tracker.undoChange(result.undoId!);
    expect(tracker.counts().applied).toBe(205);
  });

  it("invalidates normalized employer fits when tracker status or events change", () => {
    const { store, tracker, ids, send } = sent(3);
    const [tracked, sibling, unrelated] = ids as [number, number, number];
    store.sql("UPDATE jobs SET company=? WHERE id=?").run("Proxify AB", tracked);
    store.sql("UPDATE jobs SET company=? WHERE id=?").run("Proxify", sibling);
    store.sql("UPDATE jobs SET company=? WHERE id=?").run("OtherCo", unrelated);
    send([tracked]);
    store.setStage([sibling, unrelated], "found");
    const markFresh = () =>
      store.setFit(
        [sibling, unrelated].map((id) => ({
          id,
          score: 75,
          summary: "Earlier fit",
          reasons: [],
          gaps: [],
        })),
      );
    const fitEvents: { cause: string; ids: number[] | null }[] = [];
    store.onChange((change) => {
      if (change.cause === "application_fit") {
        fitEvents.push({ cause: change.cause, ids: change.ids });
      }
    });

    // 1. Tracker status update invalidates normalized employer sibling and emits application_fit.
    markFresh();
    tracker.setStatus([tracked], "rejected");
    expect(store.getJob(sibling)?.fitStale).toBe(true);
    expect(store.getJob(unrelated)?.fitStale).toBe(false);
    expect(fitEvents.at(-1)?.ids).toEqual([sibling]);

    // 2. Adding, updating, and deleting tracker events invalidate normalized employer sibling.
    markFresh();
    const added = tracker.addEvent({
      jobId: tracked,
      kind: "note",
      title: "Cooldown",
      body: "Reapply in 6 months",
    });
    expect(store.getJob(sibling)?.fitStale).toBe(true);
    expect(store.getJob(unrelated)?.fitStale).toBe(false);

    markFresh();
    tracker.updateEvent({ id: added.id, body: "Reapply in 3 months" });
    expect(store.getJob(sibling)?.fitStale).toBe(true);
    expect(store.getJob(unrelated)?.fitStale).toBe(false);

    markFresh();
    const deleted = tracker.deleteEvent(added.id);
    expect(deleted.deleted).toBe(true);
    expect(store.getJob(sibling)?.fitStale).toBe(true);
    expect(store.getJob(unrelated)?.fitStale).toBe(false);

    // 3. Undoing a tracker event change also invalidates sibling fit.
    markFresh();
    tracker.undoChange(deleted.undoId!);
    expect(store.getJob(sibling)?.fitStale).toBe(true);
    expect(store.getJob(unrelated)?.fitStale).toBe(false);
  });

  it("reads every sort's page in index order, without sorting the rows", () => {
    const { store } = sent(1);
    const plan = (sql: string, ...params: (string | number)[]) =>
      (
        store.sql(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as {
          detail: string;
        }[]
      )
        .map((row) => row.detail)
        .join("\n");
    for (const sort of ["recent", "applied", "next"] as const) {
      const all = plan(trackerPageSql(sort, "1"), 51);
      const one = plan(trackerPageSql(sort, "t.status IN (?)"), "applied", 51);
      expect(all, sort).toMatch(/SCAN t USING (COVERING )?INDEX tracker_by_/);
      expect(one, sort).toMatch(/SEARCH t USING (COVERING )?INDEX tracker_by_/);
      for (const detail of [all, one])
        expect(detail, sort).not.toContain("TEMP B-TREE");
    }
  });

  it("splits active Applying from Ready to send, Needs you, and Could not apply accurately", () => {
    const { store, tracker, ids } = sent(8);
    // ids[0]: queued (Applying), ids[1]: running (Applying), ids[2]: submitting (Applying)
    store
      .sql("UPDATE applications SET state = 'running' WHERE job_id = ?")
      .run(ids[1]!);
    store
      .sql("UPDATE applications SET state = 'submitting' WHERE job_id = ?")
      .run(ids[2]!);
    // ids[3]: ready (Ready to send)
    store
      .sql("UPDATE applications SET state = 'ready' WHERE job_id = ?")
      .run(ids[3]!);
    // ids[4]: needs_you, ids[5]: blocked, ids[6]: uncertain (all in Needs you)
    store
      .sql("UPDATE applications SET state = 'needs_you' WHERE job_id = ?")
      .run(ids[4]!);
    store
      .sql(
        "UPDATE applications SET state = 'failed', disposition = 'blocked' WHERE job_id = ?",
      )
      .run(ids[5]!);
    store
      .sql("UPDATE applications SET state = 'uncertain' WHERE job_id = ?")
      .run(ids[6]!);
    // ids[7]: failed (Could not apply)
    store
      .sql("UPDATE applications SET state = 'failed' WHERE job_id = ?")
      .run(ids[7]!);

    expect(tracker.counts()).toMatchObject({
      applying: 3,
      ready: 1,
      needs_you: 3,
      not_sent: 1,
      applied: 0,
    });
    expect(
      tracker.list({ statuses: ["applying"] }).rows.map((r) => r.id).sort(),
    ).toEqual([ids[0]!, ids[1]!, ids[2]!].sort());
    expect(
      tracker.list({ statuses: ["ready"] }).rows.map((r) => r.id),
    ).toEqual([ids[3]!]);
    expect(
      tracker.list({ statuses: ["needs_you"] }).rows.map((r) => r.id).sort(),
    ).toEqual([ids[4]!, ids[5]!, ids[6]!].sort());
    expect(
      tracker.list({ statuses: ["not_sent"] }).rows.map((r) => r.id),
    ).toEqual([ids[7]!]);
  });

  it("archives and restores Could not apply and Closed rows with Undo while strictly preserving receipts, events, and artifacts", () => {
    const { store, tracker, ids, send } = sent(4);
    // ids[0]: failed (not_sent)
    store
      .sql(
        "UPDATE applications SET state = 'failed', error = 'Network error' WHERE job_id = ?",
      )
      .run(ids[0]!);
    // ids[1]: submitted -> no_reply (closed) with timeline event
    send([ids[1]!]);
    tracker.setStatus([ids[1]!], "no_reply");
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "note",
      title: "Preserved note",
      body: "Must stay intact after archiving",
    });
    // ids[2]: submitted -> applied (active, MUST NOT be archived)
    send([ids[2]!]);
    // ids[3]: queued (applying, MUST NOT be archived)

    const archived = tracker.setArchived(ids, true);
    expect(archived.changed).toBe(2);
    expect(archived.undoId).not.toBeNull();

    // Active view hides archived rows and updates counts + archivedCount.
    const activePage = tracker.list();
    expect(activePage.total).toBe(2);
    expect(activePage.archivedCount).toBe(2);
    expect(activePage.rows.map((r) => r.id).sort()).toEqual(
      [ids[2]!, ids[3]!].sort(),
    );
    expect(activePage.counts).toMatchObject({
      applying: 1,
      applied: 1,
      not_sent: 0,
      no_reply: 0,
    });

    // Archived view surfaces both archived rows with receipts & timeline intact.
    const archivedPage = tracker.list({ archived: true });
    expect(archivedPage.total).toBe(2);
    expect(archivedPage.rows.every((r) => r.archivedAt !== null)).toBe(true);
    expect(tracker.events(ids[1]!).some((e) => e.title === "Preserved note")).toBe(
      true,
    );
    expect(createApplicationStore(store).forJobs([ids[0]!, ids[1]!])).toHaveLength(
      2,
    );

    // Undo restores both back to active list cleanly.
    const undone = tracker.undoChange(archived.undoId!);
    expect(undone.changed).toBe(2);
    expect(tracker.list().total).toBe(4);
    expect(tracker.list().archivedCount).toBe(0);

    // Re-archive and explicitly restore one row; re-queueing an archived not_sent row clears archived_at.
    tracker.setArchived([ids[0]!, ids[1]!], true);
    expect(tracker.list({ archived: true }).total).toBe(2);
    const restored = tracker.setArchived([ids[1]!], false);
    expect(restored.changed).toBe(1);
    expect(tracker.getRow(ids[1]!)?.archivedAt).toBeNull();
    expect(tracker.getRow(ids[1]!)?.status).toBe("no_reply");

    createApplicationStore(store).applyJobs({ selection: { ids: [ids[0]!] } });
    expect(tracker.getRow(ids[0]!)?.archivedAt).toBeNull();
    expect(tracker.getRow(ids[0]!)?.status).toBe("applying");
  });

  it("keeps archived tracker rows excluded from active counts after startup same-posting merges", () => {
    const { store, tracker, ids, send } = sent(2);
    send([ids[0]!]);
    tracker.setStatus([ids[0]!], "no_reply");
    tracker.setArchived([ids[0]!], true);
    expect(tracker.counts().no_reply).toBe(0);

    // Insert two duplicate found postings saved separately (before role matching) so mergeSamePostings merges them.
    const dupA = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...job(90),
          title: "Staff Software Engineer",
          company: "Zenrows",
          location: "EMEA",
          url: "https://remotive.test/remote/jobs/staff-software-engineer-1",
          applyUrl: "https://job-boards.greenhouse.test/zenrows/jobs/5028295101",
          sourceId: "remotive",
          sourceLabel: "Remotive",
          sourceJobId: null,
        },
      ],
    }).added[0]!;
    store
      .sql("DELETE FROM job_keys WHERE key >= 'role:' AND key < 'role;'")
      .run();
    const dupB = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...job(91),
          title: "Staff Software Engineer",
          company: "ZenRows",
          location: "Europe (EMEA)",
          url: "https://himalayas.test/companies/zenrows/jobs/staff-software-engineer",
          applyUrl: null,
          sourceId: "himalayas",
          sourceLabel: "Himalayas",
          sourceJobId: null,
        },
      ],
    }).added[0]!;
    expect(dupA).toBeTruthy();
    expect(dupB).toBeTruthy();

    const report = store.mergeSamePostings();
    expect(report.merged.length).toBeGreaterThanOrEqual(1);
    expect(tracker.counts().no_reply).toBe(0);
    expect(tracker.list({ statuses: ["no_reply"] }).rows).toHaveLength(0);

    // Restoring the archived row brings no_reply back to exactly 1 (never 2).
    tracker.setArchived([ids[0]!], false);
    expect(tracker.counts().no_reply).toBe(1);
  });

  it("undoes pre-upgrade tracker_undo snapshots lacking archived_at without skipping untouched rows", () => {
    const { store, tracker, ids, send } = sent(2);
    send(ids);
    const first = tracker.setStatus([ids[0]!], "no_reply");
    const second = tracker.setStatus([ids[1]!], "no_reply");

    // Strip archived_at from both journal entries to simulate pre-upgrade snapshots.
    for (const undoId of [first.undoId!, second.undoId!]) {
      const saved = store
        .sql("SELECT items_json FROM tracker_undo WHERE id = ?")
        .get(undoId) as { items_json: string };
      const items = JSON.parse(saved.items_json) as Array<{
        target: { table: string };
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>;
      for (const item of items) {
        if (item.target.table === "tracker") {
          if (item.before) delete item.before.archived_at;
          if (item.after) delete item.after.archived_at;
        }
      }
      store
        .sql("UPDATE tracker_undo SET items_json = ? WHERE id = ?")
        .run(JSON.stringify(items), undoId);
    }

    // Untouched legacy row undoes cleanly (both tracker row and event reverted).
    const undoneFirst = tracker.undoChange(first.undoId!);
    expect(undoneFirst.skipped).toBe(0);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");

    // A row archived AFTER the pre-upgrade change must NOT have its tracker row silently overwritten.
    tracker.setArchived([ids[1]!], true);
    const undoneSecond = tracker.undoChange(second.undoId!);
    expect(undoneSecond.skipped).toBeGreaterThanOrEqual(1);
    expect(tracker.getRow(ids[1]!)?.archivedAt).not.toBeNull();
    expect(tracker.getRow(ids[1]!)?.status).toBe("no_reply");
  });

  it("excludes archived interviews and reminders from agenda, restores on unarchive, and ignores non-due event kinds for next_at", () => {
    const { tracker, ids, send } = sent(2);
    send(ids);
    const [activeId, archivedId] = ids as [number, number];
    const now = Date.now();

    const activeReminder = tracker.addEvent({
      jobId: activeId,
      kind: "reminder",
      title: "Active follow-up",
      dueAt: new Date(now + 3_600_000).toISOString(),
    });
    const archivedInterview = tracker.addEvent({
      jobId: archivedId,
      kind: "interview",
      title: "Archived screen",
      dueAt: new Date(now - 3_600_000).toISOString(),
    });
    // Notes with a dueAt must not pollute next_at or due counts.
    tracker.addEvent({
      jobId: activeId,
      kind: "note",
      title: "Acknowledgement receipt",
      dueAt: new Date(now - 2 * 3_600_000).toISOString(),
    });
    expect(tracker.getRow(activeId)?.nextTitle).toBe("Active follow-up");
    expect(tracker.list({ due: true }).rows.map((r) => r.id)).toEqual([
      archivedId,
    ]);

    tracker.setStatus([archivedId], "no_reply");
    const archived = tracker.setArchived([archivedId], true);
    expect(tracker.list({ due: true }).total).toBe(0);
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      activeReminder.id,
    ]);

    const restored = tracker.setArchived([archivedId], false);
    expect(tracker.list({ due: true }).total).toBe(1);
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      archivedInterview.id,
      activeReminder.id,
    ]);

    // Undoing restore re-archives and re-hides from both due list and agenda.
    expect(tracker.undoChange(restored.undoId!).changed).toBe(1);
    expect(tracker.list({ due: true }).total).toBe(0);
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      activeReminder.id,
    ]);

    // Undoing original archive is skipped because row was touched by later archive cycle? No, back to archived state -> wait: undo restores original unarchived row!
    expect(tracker.undoChange(archived.undoId!).changed).toBe(1);
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      archivedInterview.id,
      activeReminder.id,
    ]);
  });

  it("matches exact punctuated titles and literal symbols consistently across list, total, each, and selectedIds", () => {
    const { store, tracker, ids, send } = sent(5);
    const [exactId, plainId, parensId, cppId, cloudId] = ids as [
      number,
      number,
      number,
      number,
      number,
    ];
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run("Web Engineer - JS/TS/Flutter", exactId);
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run("Web Engineer JS TS Flutter", plainId);
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run("Web Engineer (JS/TS/Flutter)", parensId);
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run("C++ / .NET Systems Engineer", cppId);
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run("Cloud Network Engineer", cloudId);
    send(ids);

    for (const [text, expected] of [
      ["Web Engineer - JS/TS/Flutter", [exactId]],
      ["-", [exactId]],
      ["JS/TS/Flutter", [parensId, exactId]],
      ["C++", [cppId]],
      [".NET", [cppId]],
    ] as const) {
      const page = tracker.list({ text });
      expect(page.rows.map((row) => row.id), `list(${text})`).toEqual(expected);
      expect(page.total, `total(${text})`).toBe(expected.length);
      expect(
        [...tracker.each({ text })].map((row) => row.id),
        `each(${text})`,
      ).toEqual(expected);
      expect(
        tracker.selectedIds({
          filter: { text },
          except: [],
        }),
        `selectedIds(${text})`,
      ).toEqual([...expected].sort((a, b) => a - b));
    }
  });

  it("reverts heard_back (replied) and interview status when deleteEvent removes the last supporting event, preserves remaining replies and manual status, and restores on undo", () => {
    let now = Date.parse("2026-12-10T10:00:00.000Z");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { store, tracker, ids, send } = sent(5);
    const [
      singleReplyId,
      priorNoReplyId,
      twoRepliesId,
      manualAfterId,
      replyThenInterviewId,
    ] = ids as [number, number, number, number, number];
    send(ids);
    const statusMeta = (jobId: number) =>
      store
        .sql(
          "SELECT status_source, manual_status_at FROM tracker WHERE job_id = ?",
        )
        .get(jobId) as {
        status_source: string;
        manual_status_at: number | null;
      };

    // 1. Deleting the sole employer reply reverts status from replied back to applied,
    //    and undoing the delete restores both the reply event and replied status.
    const appliedAtSingle = tracker.getRow(singleReplyId)!.appliedAt;
    now += 1_000;
    const onlyReply = tracker.addEvent({
      jobId: singleReplyId,
      kind: "reply",
      title: "Recruiter reply",
    });
    expect(tracker.getRow(singleReplyId)?.status).toBe("replied");
    const deletedOnly = tracker.deleteEvent(onlyReply.id);
    expect(deletedOnly.deleted).toBe(true);
    expect(tracker.getRow(singleReplyId)).toMatchObject({
      status: "applied",
      statusAt: appliedAtSingle,
    });
    expect(statusMeta(singleReplyId)).toEqual({
      status_source: "apply",
      manual_status_at: null,
    });
    expect(tracker.events(singleReplyId)).toEqual([]);
    expect(tracker.undoChange(deletedOnly.undoId!).changed).toBeGreaterThan(0);
    expect(tracker.getRow(singleReplyId)?.status).toBe("replied");
    expect(
      tracker.events(singleReplyId).some((event) => event.id === onlyReply.id),
    ).toBe(true);

    // 2. When status before the reply was manually set to no_reply, deleting the
    //    reply reverts to no_reply rather than applied.
    now += 1_000;
    tracker.setStatus([priorNoReplyId], "no_reply");
    const noReplyAt = tracker.getRow(priorNoReplyId)!.statusAt;
    const noReplyAtMs = Date.parse(noReplyAt);
    now += 1_000;
    const replyAfterNoReply = tracker.addEvent({
      jobId: priorNoReplyId,
      kind: "reply",
      title: "Late follow-up",
    });
    expect(tracker.getRow(priorNoReplyId)?.status).toBe("replied");
    tracker.deleteEvent(replyAfterNoReply.id);
    expect(tracker.getRow(priorNoReplyId)).toMatchObject({
      status: "no_reply",
      statusAt: noReplyAt,
    });
    expect(statusMeta(priorNoReplyId)).toEqual({
      status_source: "manual",
      manual_status_at: noReplyAtMs,
    });

    // 3. With two logged replies, deleting the first hands replied to the second;
    //    deleting the second (last) reverts replied back to applied.
    now += 1_000;
    const firstReply = tracker.addEvent({
      jobId: twoRepliesId,
      kind: "reply",
      title: "Initial screen note",
    });
    now += 1_000;
    const secondReply = tracker.addEvent({
      jobId: twoRepliesId,
      kind: "reply",
      title: "Hiring manager reply",
    });
    expect(tracker.getRow(twoRepliesId)?.status).toBe("replied");
    tracker.deleteEvent(firstReply.id);
    expect(tracker.getRow(twoRepliesId)).toMatchObject({
      status: "replied",
      statusAt: secondReply.at,
    });
    expect(statusMeta(twoRepliesId)).toEqual({
      status_source: "manual",
      manual_status_at: Date.parse(secondReply.at),
    });
    tracker.deleteEvent(secondReply.id);
    expect(tracker.getRow(twoRepliesId)).toMatchObject({
      status: "applied",
    });
    expect(statusMeta(twoRepliesId)).toEqual({
      status_source: "apply",
      manual_status_at: null,
    });

    // 4. Deleting a reply never overwrites a status the user manually changed later.
    now += 1_000;
    const replyBeforeManual = tracker.addEvent({
      jobId: manualAfterId,
      kind: "reply",
      title: "Offer discussion",
    });
    now += 1_000;
    tracker.setStatus([manualAfterId], "offer");
    const offerAt = tracker.getRow(manualAfterId)!.statusAt;
    tracker.deleteEvent(replyBeforeManual.id);
    expect(tracker.getRow(manualAfterId)).toMatchObject({
      status: "offer",
      statusAt: offerAt,
    });
    expect(statusMeta(manualAfterId)).toEqual({
      status_source: "manual",
      manual_status_at: Date.parse(offerAt),
    });

    // 5. Deleting an interview logged after a reply reverts interview -> replied,
    //    and deleting the remaining reply reverts replied -> applied.
    now += 1_000;
    const baseReply = tracker.addEvent({
      jobId: replyThenInterviewId,
      kind: "reply",
      title: "Intro email",
    });
    now += 1_000;
    const scheduledInterview = tracker.addEvent({
      jobId: replyThenInterviewId,
      kind: "interview",
      title: "Technical round",
      dueAt: new Date(now + 86_400_000).toISOString(),
    });
    expect(tracker.getRow(replyThenInterviewId)?.status).toBe("interview");
    tracker.deleteEvent(scheduledInterview.id);
    expect(tracker.getRow(replyThenInterviewId)).toMatchObject({
      status: "replied",
      statusAt: baseReply.at,
    });
    tracker.deleteEvent(baseReply.id);
    expect(tracker.getRow(replyThenInterviewId)).toMatchObject({
      status: "applied",
    });
    expect(statusMeta(replyThenInterviewId)).toEqual({
      status_source: "apply",
      manual_status_at: null,
    });
  });
});

it("lists open interview rounds and undated interview jobs independently of reminders", () => {
  const { store, tracker, ids, send } = sent(4);
  send(ids);
  const jobId = ids[0]!;
  const dueAt = "2027-03-11T08:30:00.000Z";
  const later = "2027-03-12T09:30:00.000Z";
  tracker.setStatus([ids[1]!], "interview");
  tracker.addEvent({
    jobId: ids[1]!,
    kind: "reminder",
    title: "Check email",
    dueAt,
  });
  tracker.addEvent({
    jobId: ids[2]!,
    kind: "reminder",
    title: "Follow up",
    dueAt,
  });
  const panel = tracker.addEvent({
    jobId,
    kind: "interview",
    title: "Panel",
    dueAt: later,
    place: "Room 1",
  });
  const first = tracker.addEvent({
    jobId,
    kind: "interview",
    title: "Intro",
    dueAt,
  });
  tracker.setStatus([jobId], "assessment");
  expect(readInterviews(store)).toMatchObject([
    { job: { id: jobId }, eventId: first.id, round: "Intro", dueAt },
    {
      job: { id: jobId },
      eventId: panel.id,
      round: "Panel",
      dueAt: later,
      place: "Room 1",
    },
    { job: { id: ids[1] }, eventId: null, dueAt: null },
  ]);
  tracker.updateEvent({ id: first.id, done: true });
  tracker.updateEvent({ id: panel.id, dueAt });
  expect(readInterviews(store).map((row) => row.dueAt)).toEqual([dueAt, null]);
  tracker.setStatus([jobId], "withdrawn");
  tracker.setStatus([ids[1]!], "applied");
  expect(readInterviews(store)).toEqual([]);
});
