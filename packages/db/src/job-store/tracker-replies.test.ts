import type { FoundJob, ReplyCheckAmbiguous, ReplyCheckFinding } from "@nestor/contracts";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApplicationStore } from "./applications";
import { createHomeStore } from "./home";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { createTrackerStore } from "./tracker";
import {
  computeBoardFingerprint,
  computeReplyFingerprint,
  mailboxRootUrl,
  normalizeReplySubject,
  replyEventTime,
  replyMessageDay,
} from "./tracker-replies";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const stores: JobStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeJob(n: number, overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: `Software Engineer ${n}`,
    company: `Northwind ${n}`,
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
    description: `Role ${n}`,
    ...overrides,
  };
}

function seedTrackedApps(
  jobs: FoundJob[],
  options: { filePath?: string; sentCount?: number; now?: number } = {},
) {
  const now = options.now ?? Date.UTC(2026, 11, 14, 12, 0, 0);
  const store = openJobStore(options.filePath ?? ":memory:");
  stores.push(store);
  const { added } = store.saveFoundJobs({ searchId: null, jobs });
  approveOriginalResumesForTests(store, added);
  const apps = createApplicationStore(store);
  apps.applyJobs({ selection: { ids: added } });
  const sentCount = options.sentCount ?? added.length;
  for (let i = 0; i < sentCount; i += 1) {
    const jobId = added[i]!;
    const sentAt = now - (sentCount - i) * DAY;
    store
      .sql(
        `UPDATE applications
         SET state = 'submitted', submitted_at = ?, updated_at = ?,
             submission_outcome_id = ?, submission_outcome_json = ?
         WHERE job_id = ?`,
      )
      .run(
        sentAt,
        sentAt,
        `receipt-${jobId}`,
        JSON.stringify({
          id: `receipt-${jobId}`,
          outcome: "submitted",
          attemptedAt: iso(sentAt),
          verifiedAt: iso(sentAt),
          evidence: [],
        }),
        jobId,
      );
  }
  return {
    store,
    ids: added,
    tracker: createTrackerStore(store),
    home: createHomeStore(store),
    now,
  };
}

function finding(
  overrides: Partial<ReplyCheckFinding> & {
    jobId: number;
    outcome: ReplyCheckFinding["outcome"];
    title: string;
  },
): ReplyCheckFinding {
  return {
    summary: null,
    receivedAt: null,
    dueAt: null,
    place: null,
    rescheduleEventId: null,
    cancelEventIds: [],
    messageRef: {
      messageDate: "2026-12-14",
      senderHint: "recruiting.example.test",
      subjectKey: `Update for job ${overrides.jobId}`,
    },
    ...overrides,
  };
}

const privateRef = {
  messageDate: "2026-12-14T11:00:00Z",
  senderHint: "recruiting.example.test",
  subjectKey: "Private subject about your application",
};

function ambiguous(
  candidateJobIds: number[],
  outcome: ReplyCheckFinding["outcome"] = "rejected",
): ReplyCheckAmbiguous {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  return {
    candidateJobIds,
    company: "Northwind 1",
    reason: "Private reason naming the subject",
    outcome,
    title: "Application update",
    summary: "A short paraphrase.",
    receivedAt: iso(now - HOUR),
    dueAt: outcome === "interview" ? iso(now + 2 * DAY) : null,
    place: outcome === "interview" ? "Zoom" : null,
    messageRef: privateRef,
  };
}

describe("tracker reply updates", () => {
  it("keeps possible matches through sign-out, restart and later quiet checks until the person settles them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "reply-candidates-"));
    dirs.push(dir);
    const filePath = path.join(dir, "jobs.sqlite");
    const { tracker, ids, store, now } = seedTrackedApps(
      [makeJob(1), makeJob(2, { company: "Northwind 1" })],
      { filePath },
    );
    const empty = tracker.replyCheckStatus();
    const kept = tracker.recordAmbiguousReplies({ items: [ambiguous(ids)], now });
    expect(kept).toHaveLength(1);
    const possibleMatches = [{
      id: expect.any(Number) as number,
      outcome: "rejected",
      title: "Application update",
      summary: "A short paraphrase.",
      occurredAt: iso(now - HOUR),
      dueAt: null,
      place: null,
      foundAt: iso(now),
      roles: ids.map((jobId, i) => ({
        jobId, company: "Northwind 1", title: `Software Engineer ${i + 1}`,
      })),
    }];
    tracker.saveReplyCheckStatus({
      ...empty, status: "completed", availability: "available", ambiguousCount: 1,
    });
    const running = tracker.saveReplyCheckStatus({ ...empty, status: "running" });
    expect(running.ambiguousCount).toBe(0);
    expect(running.possibleMatches).toEqual(possibleMatches);
    tracker.saveReplyCheckStatus({ ...empty, status: "unavailable", availability: "signed_out" });
    stores.splice(stores.indexOf(store), 1);
    store.close();
    const reopened = openJobStore(filePath);
    stores.push(reopened);
    const again = createTrackerStore(reopened);
    expect(again.replyCheckStatus()).toMatchObject({
      availability: "signed_out", ambiguousCount: 0, possibleMatches,
    });
    expect(again.saveReplyCheckStatus({ ...empty, status: "failed" }).possibleMatches).toEqual(possibleMatches);
    // A later check that finds nothing keeps the reply the person has not settled.
    const quiet = again.saveReplyCheckStatus({ ...empty, status: "completed", availability: "available" });
    expect(quiet.possibleMatches).toEqual(possibleMatches);
    // The same message reported again is listed once.
    expect(again.recordAmbiguousReplies({ items: [ambiguous(ids)], now: now + DAY })).toHaveLength(1);
    expect(again.replyCheckStatus().possibleMatches).toEqual(possibleMatches);
    const stored = JSON.stringify(reopened.sql(
      "SELECT * FROM tracker_reply_ambiguous a JOIN tracker_reply_candidates c ON c.message_index = a.id",
    ).all());
    expect(stored).not.toContain("Private subject");
    expect(stored).not.toContain("recruiting.example.test");
    expect(stored).not.toContain("Private reason");
  });

  it("assigns an unattributed reply to the chosen role only, with Undo, and never lists it again", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "reply-assign-"));
    dirs.push(dir);
    const filePath = path.join(dir, "jobs.sqlite");
    const { tracker, ids, store, now } = seedTrackedApps(
      [makeJob(1, { company: "G2i" }), makeJob(2, { company: "G2i" }), makeJob(3, { company: "G2i" })],
      { filePath },
    );
    const [first, second, third] = ids as [number, number, number];
    tracker.recordAmbiguousReplies({ items: [ambiguous(ids, "interview")], now });
    const [match] = tracker.replyCheckStatus().possibleMatches!;
    expect(match!.roles.map((role) => role.jobId)).toEqual(ids);

    expect(() => tracker.resolvePossibleMatch(match!.id, 999_999)).toThrow(/possible matches/);
    const assigned = tracker.resolvePossibleMatch(match!.id, second, now);
    expect(assigned).toMatchObject({
      resolved: true,
      update: { jobId: second, statusBefore: "applied", statusAfter: "interview" },
    });
    expect(assigned.undoId).not.toBeNull();
    expect(tracker.getRow(first)?.status).toBe("applied");
    expect(tracker.getRow(second)?.status).toBe("interview");
    expect(tracker.getRow(third)?.status).toBe("applied");
    expect(tracker.events(second).find((event) => event.kind === "interview")).toMatchObject({
      title: "Application update",
      body: "A short paraphrase.",
      dueAt: iso(now + 2 * DAY),
      place: "Zoom",
      at: iso(now - HOUR),
    });
    expect(tracker.events(first).filter((event) => event.kind !== "status")).toEqual([]);
    expect(tracker.replyChanges()).toMatchObject([{
      undoId: assigned.undoId, jobId: second, automatic: false, assigned: true, source: "mailbox",
    }]);
    const assignedUndoStored = JSON.stringify(
      store.sql("SELECT * FROM tracker_reply_assigned_undo").all(),
    );
    expect(assignedUndoStored).not.toContain("Private subject");
    expect(assignedUndoStored).not.toContain("recruiting.example.test");
    expect(assignedUndoStored).not.toContain("Private reason");
    expect(tracker.replyCheckStatus().possibleMatches).toBeUndefined();
    expect(tracker.replyCheckStatus().changesToReview).toEqual({ count: 1, through: assigned.undoId });
    // Settling twice changes nothing.
    expect(tracker.resolvePossibleMatch(match!.id, second)).toMatchObject({ resolved: false });

    stores.splice(stores.indexOf(store), 1);
    store.close();
    const reopened = openJobStore(filePath);
    stores.push(reopened);
    const again = createTrackerStore(reopened);
    expect(again.getRow(second)?.status).toBe("interview");
    expect(again.replyCheckStatus().possibleMatches).toBeUndefined();
    // A later check reporting the same message, for any role, adds nothing.
    expect(again.recordAmbiguousReplies({ items: [ambiguous(ids, "interview")], now: now + DAY })).toEqual([]);
    expect(again.replyCheckStatus().possibleMatches).toBeUndefined();
    for (const jobId of ids) {
      expect(again.isReplyMessageProcessed({
        jobId, outcome: "interview", receivedAt: iso(now - HOUR), dueAt: iso(now + 2 * DAY),
        messageRef: privateRef,
      })).toBe(true);
    }
    const repeat = again.applyReplyFindings({
      now: now + DAY,
      findings: [finding({
        jobId: first, outcome: "interview", title: "Interview", receivedAt: iso(now - HOUR),
        dueAt: iso(now + 2 * DAY), messageRef: privateRef,
      })],
    });
    expect(repeat.updatedApplications).toBe(0);

    // Undo reverts the mis-assigned role, restores the ambiguous reply, and clears
    // candidate dedupe so the person can immediately assign it to the right sibling role.
    expect(again.undoChange(assigned.undoId!, second)).toMatchObject({ changed: expect.any(Number) as number, skipped: 0 });
    expect(again.getRow(second)?.status).toBe("applied");
    expect(again.events(second)).toEqual([]);
    expect(again.replyChanges()).toEqual([]);
    expect(again.replyCheckStatus().changesToReview).toBeUndefined();
    expect(reopened.sql("SELECT * FROM tracker_reply_assigned_undo").all()).toEqual([]);
    const restoredMatches = again.replyCheckStatus().possibleMatches!;
    expect(restoredMatches).toHaveLength(1);
    expect(restoredMatches[0]).toMatchObject({
      outcome: "interview",
      title: "Application update",
      summary: "A short paraphrase.",
      occurredAt: iso(now - HOUR),
      dueAt: iso(now + 2 * DAY),
      place: "Zoom",
      roles: ids.map((jobId, i) => ({
        jobId, company: "G2i", title: `Software Engineer ${i + 1}`,
      })),
    });
    for (const jobId of ids) {
      expect(again.isReplyMessageProcessed({
        jobId, outcome: "interview", receivedAt: iso(now - HOUR), dueAt: iso(now + 2 * DAY),
        messageRef: privateRef,
      })).toBe(false);
    }
    // A repeat check while restored does not duplicate the waiting ambiguous card.
    expect(again.recordAmbiguousReplies({ items: [ambiguous(ids, "interview")], now: now + 2 * DAY })).toHaveLength(1);
    expect(again.replyCheckStatus().possibleMatches).toHaveLength(1);
    // Re-assigning the restored card to sibling role `first` succeeds cleanly.
    const reassigned = again.resolvePossibleMatch(restoredMatches[0]!.id, first, now + 2 * DAY);
    expect(reassigned).toMatchObject({
      resolved: true,
      update: { jobId: first, statusBefore: "applied", statusAfter: "interview" },
    });
    expect(again.getRow(first)?.status).toBe("interview");
    expect(again.getRow(second)?.status).toBe("applied");
    expect(again.replyCheckStatus().possibleMatches).toBeUndefined();
    expect(again.replyChanges()).toMatchObject([{
      undoId: reassigned.undoId, jobId: first, automatic: false, assigned: true, source: "mailbox",
    }]);
  });

  it("restores a mis-assigned reply without ID collision even after a newer reply took its old ID, and permanent Dismiss still dedupes", () => {
    const { tracker, ids, now, store } = seedTrackedApps([
      makeJob(1, { company: "Datafold" }),
      makeJob(2, { company: "Datafold" }),
    ]);
    const [first, second] = ids as [number, number];
    tracker.recordAmbiguousReplies({ items: [ambiguous(ids, "rejected")], now });
    const [original] = tracker.replyCheckStatus().possibleMatches!;
    const assigned = tracker.resolvePossibleMatch(original!.id, first, now);
    expect(assigned.undoId).not.toBeNull();
    // Table is now empty; inserting another ambiguous reply can reuse original.id.
    const secondReply: ReplyCheckAmbiguous = {
      ...ambiguous(ids, "interview"),
      title: "Panel invite",
      messageRef: { ...privateRef, subjectKey: "Different private subject" },
    };
    tracker.recordAmbiguousReplies({ items: [secondReply], now: now + HOUR });
    const [newer] = tracker.replyCheckStatus().possibleMatches!;
    expect(newer!.id).toBe(original!.id);

    // Undoing the first assignment restores it under a fresh ID without colliding with `newer`.
    expect(tracker.undoChange(assigned.undoId!)).toMatchObject({ skipped: 0 });
    expect(tracker.getRow(first)?.status).toBe("applied");
    const waiting = tracker.replyCheckStatus().possibleMatches!;
    expect(waiting).toHaveLength(2);
    const restored = waiting.find((entry) => entry.outcome === "rejected")!;
    expect(restored.id).not.toBe(newer!.id);
    expect(restored.roles.map((r) => r.jobId)).toEqual([first, second]);

    // Dismissing the restored reply permanently suppresses it across later checks.
    expect(tracker.resolvePossibleMatch(restored.id, null, now + 2 * HOUR)).toEqual({
      resolved: true, update: null, undoId: null, undoCount: 0,
    });
    expect(tracker.replyCheckStatus().possibleMatches?.map((m) => m.id)).toEqual([newer!.id]);
    expect(tracker.recordAmbiguousReplies({ items: [ambiguous(ids, "rejected")], now: now + DAY })).toEqual([]);
    const stored = JSON.stringify({
      ambiguous: store.sql("SELECT * FROM tracker_reply_ambiguous").all(),
      assignedUndo: store.sql("SELECT * FROM tracker_reply_assigned_undo").all(),
      dedupe: store.sql("SELECT * FROM tracker_reply_dedupe").all(),
    });
    expect(stored).not.toContain("Private subject");
    expect(stored).not.toContain("Different private subject");
    expect(stored).not.toContain("recruiting.example.test");
    expect(stored).not.toContain("Private reason");
  });

  it("exposes day-only precision and omits unknown arrival timestamps on possibleMatches", () => {
    const { tracker, ids, now } = seedTrackedApps([
      makeJob(1, { company: "OrderYOYO" }),
      makeJob(2, { company: "OrderYOYO" }),
    ]);
    tracker.recordAmbiguousReplies({
      now,
      timeZone: "UTC",
      items: [
        {
          ...ambiguous(ids, "assessment"),
          receivedAt: null,
          dueAt: iso(now + 3 * DAY),
          place: "HackerRank",
          messageRef: {
            messageDate: "2026-12-13",
            senderHint: "orderyoyo.example",
            subjectKey: "Coding test",
          },
        },
        {
          ...ambiguous(ids, "replied"),
          receivedAt: null,
          dueAt: null,
          place: null,
          messageRef: {
            messageDate: "recently",
            senderHint: "orderyoyo.example",
            subjectKey: "Follow up",
          },
        },
      ],
    });
    const [dayOnlyMatch, unknownMatch] = tracker.replyCheckStatus().possibleMatches!;
    expect(dayOnlyMatch).toMatchObject({
      outcome: "assessment",
      occurredAt: "2026-12-13T12:00:00.000Z",
      occurredAtPrecision: "day",
      dueAt: iso(now + 3 * DAY),
      place: "HackerRank",
    });
    expect(unknownMatch).toMatchObject({
      outcome: "replied",
      occurredAt: null,
    });
    expect(unknownMatch).not.toHaveProperty("occurredAtPrecision");
  });

  it("upgrades a 9c8715f38 database cleanly with integrity_check ok and supports assigned attribution + undo restore", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "reply-council-upgrade-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const seeded = seedTrackedApps(
      [makeJob(1, { company: "tem" }), makeJob(2, { company: "tem" })],
      { filePath: dbPath },
    );
    const { now, ids } = seeded;
    const [first, second] = ids as [number, number];
    seeded.tracker.applyReplyFindings({
      now,
      automatic: false,
      findings: [finding({ jobId: first, outcome: "replied", title: "Recruiter reply", receivedAt: iso(now - HOUR) })],
    });
    seeded.store.close();
    stores.splice(stores.indexOf(seeded.store), 1);

    // Shape DB exactly as commit 9c8715f38 left it.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      DROP TABLE tracker_reply_assigned_undo;
      ALTER TABLE tracker_reply_changes DROP COLUMN assigned;
    `);
    legacy.close();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    expect(reopened.sql("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(reopened.sql("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });

    const tracker = createTrackerStore(reopened);
    // Pre-existing manual check stays non-assigned.
    expect(tracker.replyChanges()).toHaveLength(1);
    expect(tracker.replyChanges()[0]).not.toHaveProperty("assigned");

    // New ambiguous reply assign -> Undo -> reassign works cleanly on the upgraded file.
    tracker.recordAmbiguousReplies({ items: [ambiguous(ids, "interview")], now });
    const [match] = tracker.replyCheckStatus().possibleMatches!;
    const assigned = tracker.resolvePossibleMatch(match!.id, second, now);
    expect(tracker.replyChanges()[0]).toMatchObject({
      undoId: assigned.undoId, jobId: second, automatic: false, assigned: true,
    });
    expect(tracker.undoChange(assigned.undoId!, second).changed).toBeGreaterThan(0);
    const [restored] = tracker.replyCheckStatus().possibleMatches!;
    expect(restored).toMatchObject({ outcome: "interview", title: "Application update" });
    expect(reopened.sql("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  it("dismisses an unattributed reply so later checks never list it again", () => {
    const { tracker, ids, now, store } = seedTrackedApps([
      makeJob(1, { company: "Enode" }),
      makeJob(2, { company: "Enode" }),
    ]);
    tracker.recordAmbiguousReplies({ items: [ambiguous(ids)], now });
    const other = { ...ambiguous(ids), messageRef: { ...privateRef, subjectKey: "Another subject" } };
    tracker.recordAmbiguousReplies({ items: [other], now });
    const [first, second] = tracker.replyCheckStatus().possibleMatches!;
    const dismissed = tracker.resolvePossibleMatch(first!.id, null, now);
    expect(dismissed).toEqual({ resolved: true, update: null, undoId: null, undoCount: 0 });
    expect(tracker.replyCheckStatus().possibleMatches?.map((match) => match.id)).toEqual([second!.id]);
    for (const jobId of ids) {
      expect(tracker.getRow(jobId)?.status).toBe("applied");
      expect(tracker.events(jobId)).toEqual([]);
    }
    expect(tracker.replyChanges()).toEqual([]);
    expect(tracker.recordAmbiguousReplies({ items: [ambiguous(ids)], now: now + DAY })).toEqual([]);
    expect(tracker.replyCheckStatus().possibleMatches?.map((match) => match.id)).toEqual([second!.id]);
    // A later finding for one of its roles is not applied either.
    expect(tracker.applyReplyFindings({
      now: now + DAY,
      findings: [finding({
        jobId: ids[0]!, outcome: "rejected", title: "Rejected", receivedAt: iso(now - HOUR), messageRef: privateRef,
      })],
    }).updatedApplications).toBe(0);
    // A check that records the other message for a role settles it too.
    tracker.applyReplyFindings({
      now: now + DAY,
      findings: [finding({
        jobId: ids[1]!, outcome: "rejected", title: "Rejected", receivedAt: iso(now - HOUR),
        messageRef: { ...privateRef, subjectKey: "Another subject" },
      })],
    });
    expect(tracker.replyCheckStatus().possibleMatches).toBeUndefined();
    expect(store.sql("SELECT * FROM tracker_reply_ambiguous").all()).toEqual([]);
  });

  it("replaces a reply kept without its content once a check reports it, and offers it only for dismissal", () => {
    const { tracker, ids, now, store } = seedTrackedApps([
      makeJob(1, { company: "Enode" }),
      makeJob(2, { company: "Enode" }),
    ]);
    // A group a previous version kept: job IDs only.
    store.sql("INSERT INTO tracker_reply_candidates (message_index, job_id) VALUES (0, ?), (0, ?)")
      .run(ids[0]!, ids[1]!);
    store.sql("INSERT OR IGNORE INTO tracker_reply_ambiguous (id, recorded_at) VALUES (0, ?)").run(now);
    const [legacy] = tracker.replyCheckStatus().possibleMatches!;
    expect(legacy).toMatchObject({ id: 0, outcome: null, title: null });
    expect(() => tracker.resolvePossibleMatch(0, ids[0]!)).toThrow(/Dismiss it/);
    tracker.recordAmbiguousReplies({ items: [ambiguous(ids)], now });
    const [known] = tracker.replyCheckStatus().possibleMatches!;
    expect(known).toMatchObject({ outcome: "rejected", roles: [{ jobId: ids[0] }, { jobId: ids[1] }] });
    expect(known!.id).not.toBe(0);
    expect(tracker.resolvePossibleMatch(known!.id, null).resolved).toBe(true);
    expect(tracker.replyCheckStatus().possibleMatches).toBeUndefined();
  });

  it("upgrades a file: keeps waiting replies and offers only the latest check's changes for review", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "reply-upgrade-"));
    dirs.push(dir);
    const filePath = path.join(dir, "jobs.sqlite");
    const { tracker, ids, store, now } = seedTrackedApps([makeJob(1), makeJob(2)], { filePath });
    const older = tracker.applyReplyFindings({
      now,
      findings: [finding({ jobId: ids[0]!, outcome: "replied", title: "Reply", receivedAt: iso(now) })],
    });
    const latest = tracker.applyReplyFindings({
      now,
      findings: [finding({ jobId: ids[1]!, outcome: "rejected", title: "Rejected", receivedAt: iso(now) })],
    });
    tracker.saveReplyCheckStatus({
      ...tracker.replyCheckStatus(), status: "completed", updatedApplications: 1, undoId: latest.undoId,
    });
    stores.splice(stores.indexOf(store), 1);
    store.close();
    // The layout before this change: job IDs grouped by message index only.
    const db = new DatabaseSync(filePath);
    db.exec(`DROP TABLE tracker_reply_ambiguous;
      ALTER TABLE tracker_reply_candidates DROP COLUMN fingerprint;
      ALTER TABLE tracker_reply_checks DROP COLUMN reviewed_through;`);
    db.prepare("INSERT INTO tracker_reply_candidates (message_index, job_id) VALUES (0, ?), (0, ?), (1, ?)")
      .run(ids[0]!, ids[1]!, ids[1]!);
    db.close();
    const reopened = openJobStore(filePath);
    stores.push(reopened);
    const again = createTrackerStore(reopened);
    const state = again.replyCheckStatus();
    expect(state.changesToReview).toEqual({ count: 1, through: latest.undoId });
    expect(older.undoId).toBeLessThan(latest.undoId!);
    expect(state.possibleMatches?.map(({ id, outcome, roles }) => [id, outcome, roles.map((r) => r.jobId)]))
      .toEqual([[0, null, ids], [1, null, [ids[1]]]]);
    // New replies never join an old group.
    again.recordAmbiguousReplies({ items: [ambiguous([ids[0]!])], now });
    expect(again.replyCheckStatus().possibleMatches?.map((match) => match.roles.length)).toEqual([2, 1, 1]);
  });

  it("offers each mailbox change for review until the person marks it reviewed, across quiet checks", () => {
    const { ids, now, tracker } = seedTrackedApps([makeJob(1), makeJob(2)]);
    const empty = tracker.replyCheckStatus();
    const batch = tracker.applyReplyFindings({
      now,
      findings: [finding({ jobId: ids[0]!, outcome: "rejected", title: "Rejected", receivedAt: iso(now) })],
    });
    tracker.saveReplyCheckStatus({ ...empty, status: "completed", updatedApplications: 1, undoId: batch.undoId });
    expect(tracker.replyCheckStatus().changesToReview).toEqual({ count: 1, through: batch.undoId });
    const quiet = tracker.saveReplyCheckStatus({ ...empty, status: "completed", availability: "available" });
    expect(quiet.undoId).toBeNull();
    expect(quiet.changesToReview).toEqual({ count: 1, through: batch.undoId });
    expect(tracker.reviewReplyChanges(batch.undoId!).changesToReview).toBeUndefined();
    expect(tracker.replyChanges()).toHaveLength(1);
    const next = tracker.applyReplyFindings({
      now,
      findings: [finding({ jobId: ids[1]!, outcome: "replied", title: "Reply", receivedAt: iso(now) })],
    });
    expect(tracker.replyCheckStatus().changesToReview).toEqual({ count: 1, through: next.undoId });
    // An older acknowledgement never hides newer changes.
    expect(tracker.reviewReplyChanges(batch.undoId!).changesToReview).toEqual({ count: 1, through: next.undoId });
  });

  it("includes older applications, undoes each separately, and remembers undone messages", () => {
    const { ids, now, tracker } = seedTrackedApps(
      Array.from({ length: 328 }, (_, index) => makeJob(index + 1)),
    );
    expect(tracker.eligibleApplicationsForReplyCheck()).toHaveLength(328);
    const findings = [ids[0]!, ids[327]!].map((jobId) =>
      finding({ jobId, outcome: "replied", title: "An update", receivedAt: iso(now) }),
    );
    const batch = tracker.applyReplyFindings({ now, automatic: true, findings });
    expect(tracker.replyChanges()).toHaveLength(2);
    tracker.undoChange(batch.undoId!, ids[0]);
    expect(tracker.replyChanges()).toMatchObject([{ jobId: ids[327], automatic: true }]);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
    expect(tracker.getRow(ids[327]!)?.status).toBe("replied");
    expect(tracker.applyReplyFindings({ now, findings }).updatedApplications).toBe(0);
    const repeated = findings.map((item) => ({
      ...item,
      messageRef: { ...item.messageRef, senderHint: "Recruiting Team" },
    }));
    expect(tracker.applyReplyFindings({ now, findings: repeated }).updatedApplications).toBe(0);
    tracker.undoChange(batch.undoId!);
    expect(tracker.replyChanges()).toHaveLength(0);
    expect(tracker.getRow(ids[327]!)?.status).toBe("applied");
  });

  it("records distinct same-day messages in one thread and follows explicit stage and calendar decisions", () => {
    const { ids, now, tracker } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const save = (item: ReplyCheckFinding) =>
      tracker.applyReplyFindings({ now, findings: [item] });
    const invite = finding({
      jobId, title: "Panel", outcome: "interview", receivedAt: iso(now), dueAt: iso(now + DAY),
    });
    save(invite);
    save({ ...invite, outcome: "rejected", title: "Earlier decision", receivedAt: iso(now - HOUR),
      dueAt: null, keepCurrentStatus: true });
    expect(tracker.getRow(jobId)).toMatchObject({ status: "interview", nextAt: invite.dueAt });
    save({ ...invite, outcome: "assessment", title: "Take-home test", receivedAt: iso(now + HOUR),
      dueAt: null });
    expect(tracker.getRow(jobId)?.status).toBe("assessment");
    expect(tracker.events(jobId).filter((e) => e.kind !== "status")).toHaveLength(3);
  });

  it("applies interview invites, replies, assessments and rejections, updates Home, and preserves receipts", () => {
    const { store, ids, tracker, home, now } = seedTrackedApps(
      [
        makeJob(1, { company: "Acme Corp", title: "Staff Backend Engineer" }),
        makeJob(2, { company: "Acme Corp", title: "Frontend Engineer" }),
        makeJob(3, { company: "Beacon Labs", title: "Platform Engineer" }),
        makeJob(4, { company: "Cedar Cloud", title: "Unsent Role" }),
      ],
      { sentCount: 3 },
    );

    const eligible = tracker.eligibleApplicationsForReplyCheck();
    expect(eligible.map((item) => item.jobId).sort()).toEqual(
      [ids[0]!, ids[1]!, ids[2]!].sort(),
    );
    // Unsent ("applying") row must never be included or mutated.
    expect(eligible.some((item) => item.jobId === ids[3]!)).toBe(false);

    const interviewTime = iso(now + 2 * DAY);
    const assessmentDue = iso(now + 3 * DAY);
    const result = tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId: ids[0]!,
          outcome: "interview",
          title: "Technical interview with Acme Backend team",
          summary: "Invited to a 45-minute architecture discussion.",
          receivedAt: iso(now - HOUR),
          dueAt: interviewTime,
          place: "https://meet.google.com/abc-defg-hij",
          messageRef: {
            messageDate: "2026-12-14T11:00:00Z",
            senderHint: "acme.example",
            subjectKey: "Interview: Staff Backend Engineer",
          },
        }),
        finding({
          jobId: ids[1]!,
          outcome: "rejected",
          title: "Acme Frontend application declined",
          summary: "The team moved forward with other candidates.",
          receivedAt: iso(now - 2 * HOUR),
          messageRef: {
            messageDate: "2026-12-14T10:00:00Z",
            senderHint: "acme.example",
            subjectKey: "Update on Frontend Engineer application",
          },
        }),
        finding({
          jobId: ids[2]!,
          outcome: "assessment",
          title: "Beacon coding exercise",
          summary: "Complete the distributed queue task.",
          receivedAt: iso(now - 3 * HOUR),
          dueAt: assessmentDue,
          messageRef: {
            messageDate: "2026-12-14T09:00:00Z",
            senderHint: "beacon.example",
            subjectKey: "Take-home assessment",
          },
        }),
        // Attempting to update an unsent row is ignored.
        finding({
          jobId: ids[3]!,
          outcome: "replied",
          title: "Should not apply to unsent row",
        }),
      ],
    });

    expect(result.updatedApplications).toBe(3);
    expect(result.undoId).not.toBeNull();

    const backendRow = tracker.getRow(ids[0]!)!;
    const frontendRow = tracker.getRow(ids[1]!)!;
    const beaconRow = tracker.getRow(ids[2]!)!;
    const unsentRow = tracker.getRow(ids[3]!)!;

    expect(backendRow.status).toBe("interview");
    expect(backendRow.statusSource).toBe("mailbox");
    expect(backendRow.nextAt).toBe(interviewTime);
    expect(frontendRow.status).toBe("rejected");
    expect(frontendRow.statusSource).toBe("mailbox");
    expect(beaconRow.status).toBe("assessment");
    expect(beaconRow.nextAt).toBe(assessmentDue);
    expect(unsentRow.status).toBe("applying");

    // Honest attribution on timeline events
    const backendEvents = tracker.events(ids[0]!);
    expect(
      backendEvents.find((event) => event.kind === "interview"),
    ).toMatchObject({
      source: "mailbox",
      dueAt: interviewTime,
      place: "https://meet.google.com/abc-defg-hij",
    });

    // Submission receipts remain completely untouched (ADR 0011)
    for (const id of [ids[0]!, ids[1]!, ids[2]!]) {
      const appRow = store
        .sql("SELECT state, submission_outcome_id FROM applications WHERE job_id = ?")
        .get(id) as { state: string; submission_outcome_id: string };
      expect(appRow).toEqual({
        state: "submitted",
        submission_outcome_id: `receipt-${id}`,
      });
    }

    // Home dashboard immediately reflects replies, upcoming interviews/reminders, and counts
    const summary = home.summary({ utcOffsetMinutes: 0 }, now);
    expect(summary.interviewsThisWeek).toBe(1);
    expect(summary.tracker.interview).toBe(1);
    expect(summary.tracker.rejected).toBe(1);
    expect(summary.tracker.assessment).toBe(1);
    expect(summary.upcoming.map((item) => item.jobId)).toEqual([
      ids[0]!,
      ids[2]!,
    ]);
    const todayActivity = summary.days.at(-1)!;
    expect(todayActivity.replies).toBe(3);

    // Raw email subject must never be stored in dedupe table
    const dedupeRows = store
      .sql("SELECT fingerprint FROM tracker_reply_dedupe")
      .all() as { fingerprint: string }[];
    expect(dedupeRows).toHaveLength(3);
    for (const row of dedupeRows) {
      expect(row.fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    }
  });

  it("dedupes on repeat check and after SQLite restart, and never resurrects deleted mailbox events", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-replies-restart-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const now = Date.UTC(2026, 11, 14, 12, 0, 0);

    const first = seedTrackedApps([makeJob(1, { company: "Acme Corp" })], {
      filePath: dbPath,
      now,
    });
    const jobId = first.ids[0]!;
    const item = finding({
      jobId,
      outcome: "interview",
      title: "Phone screen with Acme",
      receivedAt: iso(now - HOUR),
      dueAt: iso(now + DAY),
      messageRef: {
        messageDate: "2026-12-14T11:00:00Z",
        senderHint: "acme.example",
        subjectKey: "Re: Phone screen",
      },
    });

    const run1 = first.tracker.applyReplyFindings({ now, findings: [item] });
    expect(run1.updatedApplications).toBe(1);
    expect(run1.addedEvents).toBe(1);

    // Repeat with equivalent full timestamps and sender -> deduped cleanly
    const run2 = first.tracker.applyReplyFindings({
      now: now + HOUR,
      findings: [
        {
          ...item,
          messageRef: {
            messageDate: "Dec 14, 2026",
            senderHint: "ACME.EXAMPLE",
            subjectKey: "Re: Phone screen",
          },
        },
      ],
    });
    expect(run2.updatedApplications).toBe(0);
    expect(run2.addedEvents).toBe(0);
    expect(run2.undoId).toBeNull();

    // Restart (close and reopen database) -> still deduped
    first.store.close();
    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const trackerAfterRestart = createTrackerStore(reopened);
    const run3 = trackerAfterRestart.applyReplyFindings({
      now: now + 2 * HOUR,
      findings: [item],
    });
    expect(run3.updatedApplications).toBe(0);

    // User deletes the mailbox event -> repeat check must NOT resurrect it
    const interviewEvent = trackerAfterRestart
      .events(jobId)
      .find((event) => event.kind === "interview")!;
    trackerAfterRestart.deleteEvent(interviewEvent.id);
    const run4 = trackerAfterRestart.applyReplyFindings({
      now: now + 3 * HOUR,
      findings: [item],
    });
    expect(run4.updatedApplications).toBe(0);
    expect(
      trackerAfterRestart.events(jobId).some((e) => e.kind === "interview"),
    ).toBe(false);
  });

  it("handles rescheduling in place, closes future mailbox interviews on rejection, and preserves manual edits", () => {
    const { ids, tracker, home, now } = seedTrackedApps([
      makeJob(1, { company: "Reschedule Co" }),
      makeJob(2, { company: "Manual Edit Co" }),
      makeJob(3, { company: "Reject After Invite Co" }),
      makeJob(4, { company: "Manual Status Co" }),
    ]);

    const t1 = iso(now + 2 * DAY);
    const t2 = iso(now + 4 * DAY);

    // Seed initial mailbox interviews on jobs 1, 2, 3
    tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId: ids[0]!,
          outcome: "interview",
          title: "Initial screen",
          receivedAt: iso(now - 2 * HOUR),
          dueAt: t1,
          place: "Zoom",
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "reschedule.example",
            subjectKey: "Interview invite 1",
          },
        }),
        finding({
          jobId: ids[1]!,
          outcome: "interview",
          title: "Team interview",
          receivedAt: iso(now - 2 * HOUR),
          dueAt: t1,
          place: "Meet",
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "manual.example",
            subjectKey: "Interview invite 2",
          },
        }),
        finding({
          jobId: ids[2]!,
          outcome: "interview",
          title: "Panel interview",
          receivedAt: iso(now - 2 * HOUR),
          dueAt: t1,
          place: "Zoom",
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "reject.example",
            subjectKey: "Interview invite 3",
          },
        }),
      ],
    });

    const job1Interview = tracker
      .events(ids[0]!)
      .find((e) => e.kind === "interview")!;
    const job2Interview = tracker
      .events(ids[1]!)
      .find((e) => e.kind === "interview")!;

    // Person manually edits job 2's interview AND manually sets job 4 to "offer"
    tracker.updateEvent({
      id: job2Interview.id,
      title: "Team interview (confirmed with hiring manager)",
      place: "My custom notes + link",
    });
    tracker.setStatus([ids[3]!], "offer");

    // Now reschedule arrives for job 1 & job 2, rejection arrives for job 3, and older reply arrives for job 4
    const round2 = tracker.applyReplyFindings({
      now: now + HOUR,
      findings: [
        finding({
          jobId: ids[0]!,
          outcome: "interview_rescheduled",
          title: "Screen moved to Thursday",
          summary: "Moved back two days at recruiter's request.",
          receivedAt: iso(now + HOUR),
          dueAt: t2,
          place: "Google Meet",
          rescheduleEventId: job1Interview.id,
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "reschedule.example",
            subjectKey: "Rescheduled: Interview invite 1",
          },
        }),
        finding({
          jobId: ids[1]!,
          outcome: "interview_rescheduled",
          title: "Reschedule proposed for Thursday",
          summary: "Recruiter suggested moving to Thursday.",
          receivedAt: iso(now + HOUR),
          dueAt: t2,
          place: "Zoom",
          rescheduleEventId: job2Interview.id,
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "manual.example",
            subjectKey: "Rescheduled: Interview invite 2",
          },
        }),
        finding({
          jobId: ids[2]!,
          outcome: "rejected",
          cancelEventIds: [tracker.events(ids[2]!).find((e) => e.kind === "interview")!.id],
          title: "Role filled — interview cancelled",
          summary: "Position was closed before the panel.",
          receivedAt: iso(now + HOUR),
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "reject.example",
            subjectKey: "Update on your application",
          },
        }),
        finding({
          jobId: ids[3]!,
          outcome: "rejected",
          title: "Older automated rejection",
          receivedAt: iso(now - 2 * DAY),
          messageRef: {
            messageDate: "2026-12-12",
            senderHint: "manualstatus.example",
            subjectKey: "Old update",
          },
        }),
      ],
    });

    expect(round2.undoId).not.toBeNull();

    // Job 1: unedited mailbox interview updated in place to t2
    expect(tracker.getRow(ids[0]!)?.nextAt).toBe(t2);
    expect(
      tracker.events(ids[0]!).find((e) => e.id === job1Interview.id),
    ).toMatchObject({
      dueAt: t2,
      place: "Google Meet",
      source: "mailbox",
    });

    // Job 2: manual edit preserved untouched; reschedule logged as reply
    const job2After = tracker
      .events(ids[1]!)
      .find((e) => e.id === job2Interview.id)!;
    expect(job2After.title).toBe("Team interview (confirmed with hiring manager)");
    expect(job2After.place).toBe("My custom notes + link");
    expect(job2After.dueAt).toBe(t1);
    expect(job2After.editedAt).toBeTruthy();
    expect(
      tracker.events(ids[1]!).some((e) => e.kind === "reply" && e.title === "Reschedule proposed for Thursday"),
    ).toBe(true);

    // Job 3: rejected and unedited future mailbox interview closed so it drops off Coming up
    expect(tracker.getRow(ids[2]!)?.status).toBe("rejected");
    expect(tracker.getRow(ids[2]!)?.nextAt).toBeNull();
    const upcomingIds = home
      .summary({ utcOffsetMinutes: 0 }, now + HOUR)
      .upcoming.map((item) => item.jobId);
    expect(upcomingIds).not.toContain(ids[2]!);

    // Job 4: manual "offer" status preserved despite older rejection email
    expect(tracker.getRow(ids[3]!)?.status).toBe("offer");
  });

  it("undoes a reply check batch cleanly while preserving later manual edits", () => {
    const { ids, tracker, now } = seedTrackedApps([
      makeJob(1, { company: "Undo Co A" }),
      makeJob(2, { company: "Undo Co B" }),
    ]);

    const batch = tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId: ids[0]!,
          outcome: "interview",
          title: "Screen with Undo Co A",
          receivedAt: iso(now),
          dueAt: iso(now + DAY),
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "undoa.example",
            subjectKey: "Interview A",
          },
        }),
        finding({
          jobId: ids[1]!,
          outcome: "rejected",
          title: "Declined by Undo Co B",
          receivedAt: iso(now),
          messageRef: {
            messageDate: "2026-12-14",
            senderHint: "undob.example",
            subjectKey: "Update B",
          },
        }),
      ],
    });
    expect(batch.undoId).not.toBeNull();

    // Person edits Job A's interview before clicking Undo
    const eventA = tracker
      .events(ids[0]!)
      .find((event) => event.kind === "interview")!;
    tracker.updateEvent({
      id: eventA.id,
      title: "Screen with Undo Co A (my notes)",
    });

    const undone = tracker.undoChange(batch.undoId!);
    expect(undone.changed).toBeGreaterThan(0);
    expect(undone.skipped).toBeGreaterThan(0);

    // Job A's manual edit is preserved; Job B is cleanly reverted to Applied
    expect(
      tracker.events(ids[0]!).find((event) => event.id === eventA.id)?.title,
    ).toBe("Screen with Undo Co A (my notes)");
    expect(tracker.getRow(ids[1]!)?.status).toBe("applied");
    expect(
      tracker.events(ids[1]!).some((event) => event.kind === "reply"),
    ).toBe(false);
  });

  it("lets a later finding reschedule an interview recorded earlier in the same check", () => {
    const { ids, tracker, now } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const result = tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId,
          key: "f1",
          outcome: "interview",
          title: "Technical interview",
          receivedAt: iso(now - 5 * HOUR),
          dueAt: iso(now + 2 * DAY),
          place: "Zoom",
          messageRef: { messageDate: "2026-12-14", subjectKey: "Interview with Northwind" },
        }),
        finding({
          jobId,
          key: "f2",
          outcome: "interview_rescheduled",
          rescheduleFindingKey: "f1",
          title: "Interview moved",
          receivedAt: iso(now - 1 * HOUR),
          dueAt: iso(now + 3 * DAY),
          place: "Google Meet",
          messageRef: { messageDate: "2026-12-14", subjectKey: "Re: Interview with Northwind" },
        }),
      ],
    });
    const interviews = tracker.events(jobId).filter((event) => event.kind === "interview");
    expect(interviews).toHaveLength(1);
    expect(interviews[0]).toMatchObject({
      dueAt: iso(now + 3 * DAY),
      place: "Google Meet",
      doneAt: null,
    });
    expect(result.updatedEvents).toBe(1);
    expect(tracker.getRow(jobId)?.status).toBe("interview");

    // Undo reverts both the new interview and its in-place move.
    tracker.undoChange(result.undoId!);
    expect(tracker.events(jobId).some((event) => event.kind === "interview")).toBe(false);
  });

  it("closes an interview recorded earlier in the same check when a later rejection cancels it", () => {
    const { ids, tracker, now } = seedTrackedApps([makeJob(1), makeJob(2)]);
    const [jobId, otherJobId] = [ids[0]!, ids[1]!];
    tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId,
          key: "invite",
          outcome: "interview",
          title: "Phone screen",
          receivedAt: iso(now - 6 * HOUR),
          dueAt: iso(now + DAY),
          messageRef: { messageDate: "2026-12-14", subjectKey: "Phone screen" },
        }),
        finding({
          jobId: otherJobId,
          key: "other",
          outcome: "interview",
          title: "Other interview",
          receivedAt: iso(now - 5 * HOUR),
          dueAt: iso(now + DAY),
          messageRef: { messageDate: "2026-12-14", subjectKey: "Other screen" },
        }),
        finding({
          jobId,
          outcome: "rejected",
          // A key from another role never closes that role's interview.
          cancelFindingKeys: ["invite", "other", "missing"],
          title: "Position filled",
          receivedAt: iso(now - HOUR),
          messageRef: { messageDate: "2026-12-14", subjectKey: "Update on your application" },
        }),
      ],
    });
    const interview = tracker.events(jobId).find((event) => event.kind === "interview");
    expect(interview?.doneAt).toBe(iso(now - HOUR));
    expect(tracker.getRow(jobId)?.status).toBe("rejected");
    expect(
      tracker.events(otherJobId).find((event) => event.kind === "interview")?.doneAt,
    ).toBeNull();
  });

  it("uses every key for a repeated invitation when a later message moves it", () => {
    const { ids, tracker, now } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const invite = finding({
      jobId,
      key: "invite",
      outcome: "interview",
      title: "Phone screen",
      receivedAt: iso(now - DAY),
      dueAt: iso(now + DAY),
      messageRef: { messageDate: "2026-12-13", subjectKey: "Phone screen" },
    });
    const moved = finding({
      jobId,
      key: "move",
      outcome: "interview_rescheduled",
      rescheduleFindingKey: "invite-in-thread",
      title: "Phone screen moved",
      receivedAt: iso(now - HOUR),
      dueAt: iso(now + 3 * DAY),
      messageRef: { messageDate: "2026-12-14", subjectKey: "RE: Phone screen" },
    });
    const findings = [invite, { ...invite, key: "invite-in-thread" }, moved];
    const result = tracker.applyReplyFindings({ now, findings });
    const interviews = tracker.events(jobId).filter((e) => e.kind === "interview");
    expect(interviews).toHaveLength(1);
    expect(interviews[0]?.dueAt).toBe(moved.dueAt);
    expect(result.updatedEvents).toBe(1);
    tracker.undoChange(result.undoId!);
    expect(tracker.applyReplyFindings({ now, findings }).updatedApplications).toBe(0);
    expect(tracker.events(jobId).some((e) => e.kind === "interview")).toBe(false);
  });

  it("resolves a finding key to the interview an earlier check already recorded", () => {
    const { ids, tracker, now } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const invite = finding({
      jobId,
      key: "f1",
      outcome: "interview",
      title: "Onsite",
      receivedAt: iso(now - 2 * DAY),
      dueAt: iso(now + DAY),
      messageRef: { messageDate: "2026-12-12", subjectKey: "Onsite invitation" },
    });
    tracker.applyReplyFindings({ now: now - DAY, findings: [invite] });
    tracker.applyReplyFindings({
      now,
      findings: [
        invite,
        finding({
          jobId,
          outcome: "interview_rescheduled",
          rescheduleFindingKey: "f1",
          title: "Onsite moved",
          receivedAt: iso(now - HOUR),
          dueAt: iso(now + 4 * DAY),
          messageRef: { messageDate: "2026-12-14", subjectKey: "RE: Onsite invitation" },
        }),
      ],
    });
    const interviews = tracker.events(jobId).filter((event) => event.kind === "interview");
    expect(interviews).toHaveLength(1);
    expect(interviews[0]?.dueAt).toBe(iso(now + 4 * DAY));
  });

  it("keeps an undone update undone when the mailbox shows only the date or adds Re:/Fwd: prefixes", () => {
    const { ids, tracker, now } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const timeZone = "America/New_York";
    // 21:30 on Dec 13 in New York, already Dec 14 in UTC.
    const receivedAt = "2026-12-14T02:30:00Z";
    const first = tracker.applyReplyFindings({
      now,
      timeZone,
      findings: [
        finding({
          jobId,
          outcome: "rejected",
          title: "Not moving forward",
          receivedAt,
          messageRef: { messageDate: receivedAt, subjectKey: "Your application to Northwind" },
        }),
      ],
    });
    tracker.undoChange(first.undoId!);
    expect(tracker.getRow(jobId)?.status).toBe("applied");

    for (const variant of [
      { messageDate: "2026-12-13", subjectKey: "RE: Your application to Northwind" },
      { messageDate: "Dec 13, 2026", subjectKey: "Fwd: Re: your application to  Northwind" },
      { messageDate: "Sun, Dec 13, 2026, 9:30 PM", subjectKey: "AW: Your application to Northwind" },
    ]) {
      const again = tracker.applyReplyFindings({
        now,
        timeZone,
        findings: [
          finding({ jobId, outcome: "rejected", title: "Rejected", messageRef: variant }),
        ],
      });
      expect(again.updatedApplications, variant.messageDate).toBe(0);
      expect(again.undoId).toBeNull();
    }
    expect(tracker.getRow(jobId)?.status).toBe("applied");
    expect(
      tracker.isReplyMessageProcessed(
        {
          jobId,
          outcome: "rejected",
          receivedAt: null,
          dueAt: null,
          messageRef: { messageDate: "2026-12-13", subjectKey: "Re: Your application to Northwind" },
        },
        timeZone,
      ),
    ).toBe(true);

    // A message on another day, or a different kind of update, still records.
    const later = tracker.applyReplyFindings({
      now,
      timeZone,
      findings: [
        finding({
          jobId,
          outcome: "replied",
          title: "Follow-up question",
          messageRef: { messageDate: "2026-12-13", subjectKey: "Re: Your application to Northwind" },
        }),
        finding({
          jobId,
          outcome: "rejected",
          title: "Rejected again",
          messageRef: { messageDate: "2026-12-14", subjectKey: "Your application to Northwind" },
        }),
      ],
    });
    expect(later.addedEvents).toBe(2);
  });

  it("still honours fingerprints recorded by the previous format", () => {
    const { ids, store, tracker, now } = seedTrackedApps([makeJob(1)]);
    const jobId = ids[0]!;
    const legacy = createHash("sha256")
      .update(JSON.stringify([jobId, "offer letter", Math.floor(Date.parse("2026-12-14T09:00:00Z") / 1000)]))
      .digest("hex");
    store
      .sql(
        "INSERT INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at) VALUES (?, ?, NULL, 'offer', ?)",
      )
      .run(legacy, jobId, now);
    const result = tracker.applyReplyFindings({
      now,
      findings: [
        finding({
          jobId,
          outcome: "offer",
          title: "Offer",
          receivedAt: "2026-12-14T09:00:00Z",
          messageRef: { messageDate: "2026-12-14T09:00:00Z", subjectKey: "Offer letter" },
        }),
      ],
    });
    expect(result.updatedApplications).toBe(0);
  });

  it("normalizes subjects and days for the fingerprint", () => {
    expect(normalizeReplySubject("RE: Fwd:  Interview  at ACME")).toBe("interview at acme");
    expect(normalizeReplySubject("Re[2]: SV: VS: Interview")).toBe("interview");
    expect(normalizeReplySubject("Re:")).toBe("re:");
    expect(normalizeReplySubject("Regarding the role")).toBe("regarding the role");
    expect(
      replyMessageDay(
        { receivedAt: "2026-12-15T03:00:00Z", messageRef: { messageDate: "x", subjectKey: "s" } },
        "America/Los_Angeles",
      ),
    ).toBe("2026-12-14");
    expect(
      replyMessageDay({ receivedAt: null, messageRef: { messageDate: "yesterday", subjectKey: "s" } }),
    ).toBe("yesterday");
    expect(
      replyMessageDay(
        { receivedAt: null, messageRef: { messageDate: "2026-12-14", subjectKey: "s" } },
        "Not/AZone",
      ),
    ).toBe("2026-12-14");
    const base = {
      jobId: 1,
      outcome: "interview_rescheduled" as const,
      receivedAt: null,
      messageRef: { messageDate: "2026-12-14", subjectKey: "Interview" },
    };
    // Two moves of one interview on the same day stay distinct.
    expect(computeReplyFingerprint({ ...base, dueAt: "2026-12-20T10:00:00Z" })).not.toBe(
      computeReplyFingerprint({ ...base, dueAt: "2026-12-21T10:00:00Z" }),
    );
  });

  it("remembers only the webmail root that worked and when a full check started", () => {
    const { tracker } = seedTrackedApps([makeJob(1)]);
    expect(tracker.replyCheckMemory()).toEqual({ mailboxUrl: null, lastCompletedCheckAt: null });
    tracker.saveReplyCheckMemory({
      mailboxUrl: "https://mail.google.com/mail/u/2/#search/acme/FMfcg123",
      fullCheckStartedAt: "2026-12-14T08:00:00.000Z",
    });
    tracker.saveReplyCheckMemory({ mailboxUrl: null, fullCheckStartedAt: null });
    expect(tracker.replyCheckMemory()).toEqual({
      mailboxUrl: "https://mail.google.com/mail/u/2/",
      lastCompletedCheckAt: "2026-12-14T08:00:00.000Z",
    });
    expect(mailboxRootUrl("https://outlook.live.com/mail/0/inbox/id/AQMk?x=1")).toBe(
      "https://outlook.live.com/mail/",
    );
    expect(mailboxRootUrl("https://app.fastmail.com/mail/Inbox/abc")).toBe(
      "https://app.fastmail.com/mail/",
    );
    expect(mailboxRootUrl("https://mail.proton.me/u/0/inbox/xyz")).toBe("https://mail.proton.me/");
    expect(mailboxRootUrl("javascript:alert(1)")).toBeNull();
  });
});

/** The calendar day an instant falls on in a time zone. */
const dayIn = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(ms);

describe("mailbox event times", () => {
  const dateOnly = (day: string) => ({ messageDate: day, subjectKey: "Re: Your application" });

  it("records exact, date-only and unknown delivery times honestly in any time zone", () => {
    const now = Date.parse("2026-12-14T19:20:36.578Z");
    const at = (messageDate: string, timeZone: string, receivedAt: string | null = null) =>
      replyEventTime({ receivedAt, messageRef: dateOnly(messageDate) }, timeZone, now);

    expect(at("2026-12-03", "Europe/Berlin", "2026-12-03T15:04:05+01:00")).toEqual({
      at: Date.parse("2026-12-03T14:04:05Z"), precision: null, day: "2026-12-03",
    });
    // A time with its offset in messageDate is exact even without receivedAt.
    expect(at("2026-12-03T23:30:00-05:00", "America/New_York")).toEqual({
      at: Date.parse("2026-12-04T04:30:00Z"), precision: null, day: "2026-12-03",
    });
    // Date only: midday that day where the person lives, on both sides of UTC
    // and across a daylight-saving change.
    expect(at("2026-12-03", "Europe/Berlin")).toEqual({
      at: Date.parse("2026-12-03T11:00:00Z"), precision: "day", day: "2026-12-03",
    });
    expect(at("2026-03-08", "America/New_York").at).toBe(Date.parse("2026-03-08T16:00:00Z"));
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kolkata", "UTC"]) {
      const result = at("2026-12-03", zone);
      expect(result.precision, zone).toBe("day");
      expect(dayIn(result.at, zone), zone).toBe("2026-12-03");
    }
    // An offsetless time keeps only its day; its zone is not known.
    expect(at("2026-12-03T09:15", "Europe/Berlin")).toMatchObject({ precision: "day", day: "2026-12-03" });
    // Today before midday is never placed after the check.
    const morning = Date.parse("2026-12-14T07:00:00Z");
    expect(
      replyEventTime({ receivedAt: null, messageRef: dateOnly("2026-12-14") }, "Europe/Berlin", morning),
    ).toEqual({ at: morning, precision: "day", day: "2026-12-14" });
    // No day the tracker can rely on: recorded when seen, and marked unknown.
    for (const raw of ["Dec 3", "yesterday", "2026-02-30"]) {
      expect(at(raw, "Europe/Berlin"), raw).toEqual({ at: now, precision: "unknown", day: null });
    }
    // An unknown zone falls back to UTC.
    expect(at("2026-12-03", "Not/AZone").at).toBe(Date.parse("2026-12-03T12:00:00Z"));
  });

  it("keeps 36 date-only replies on their own days through restart, dedupe and Undo", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-reply-dates-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const now = Date.parse("2026-12-14T19:20:36.578Z");
    const timeZone = "Europe/Berlin";
    const seeded = seedTrackedApps(
      Array.from({ length: 35 }, (_, index) => makeJob(index + 1)),
      { filePath: dbPath, now: Date.parse("2026-11-20T12:00:00Z") },
    );
    const dayOf = (index: number) => `2026-12-${String(1 + (index % 13)).padStart(2, "0")}`;
    const findings = seeded.ids.map((jobId, index) =>
      finding({
        jobId,
        outcome: index % 3 === 0 ? "rejected" : "replied",
        title: `Update ${index + 1}`,
        messageRef: { messageDate: dayOf(index), subjectKey: `Your application ${index + 1}` },
      }),
    );
    // The 36th event: a second, later message for the first role.
    findings.push(
      finding({
        jobId: seeded.ids[0]!,
        outcome: "interview",
        title: "Screening call",
        messageRef: { messageDate: "2026-12-13", subjectKey: "Next steps" },
      }),
    );
    const batch = seeded.tracker.applyReplyFindings({ now, timeZone, findings });
    expect(batch.addedEvents).toBe(36);
    seeded.store.close();

    const store = openJobStore(dbPath);
    stores.push(store);
    const tracker = createTrackerStore(store);
    const mailboxEvents = seeded.ids.flatMap((jobId) =>
      tracker.events(jobId).filter((event) => event.kind !== "status" && event.source === "mailbox"),
    );
    expect(mailboxEvents).toHaveLength(36);
    expect(mailboxEvents.filter((event) => Date.parse(event.at) === now)).toEqual([]);
    expect(new Set(mailboxEvents.map((event) => event.at)).size).toBe(13);
    for (const event of mailboxEvents) {
      expect(event.atPrecision).toBe("day");
      expect(dayIn(Date.parse(event.at), timeZone)).toBe(
        event.title === "Screening call" ? "2026-12-13" : dayOf(Number(event.title.split(" ")[1]) - 1),
      );
    }
    // The stage moved on the message's day, not when the check ran.
    const firstRow = tracker.getRow(seeded.ids[0]!)!;
    expect(firstRow.status).toBe("interview");
    expect(firstRow.statusAt).toBe("2026-12-13T11:00:00.000Z");
    const statusEvent = tracker.events(seeded.ids[0]!).find((event) => event.kind === "status")!;
    expect(statusEvent).toMatchObject({ at: "2026-12-13T11:00:00.000Z", atPrecision: "day" });
    // The model reads which times are only days.
    expect(
      tracker.eligibleApplicationsForReplyCheck([seeded.ids[1]!])[0]!.events[0],
    ).toMatchObject({ atPrecision: "day", at: "2026-12-02T11:00:00.000Z" });

    // The same messages, now read with their full time, stay one record.
    const repeat = tracker.applyReplyFindings({
      now: now + HOUR,
      timeZone,
      findings: findings.map((item) => ({
        ...item,
        receivedAt: `${item.messageRef.messageDate}T09:41:00+01:00`,
        messageRef: { ...item.messageRef, messageDate: `${item.messageRef.messageDate}T09:41:00+01:00` },
      })),
    });
    expect(repeat).toMatchObject({ addedEvents: 0, updatedApplications: 0, undoId: null });

    // Undo removes every event the batch added and restores each stage.
    const undone = tracker.undoChange(batch.undoId!);
    expect(undone.skipped).toBe(0);
    for (const jobId of seeded.ids) {
      expect(tracker.getRow(jobId)?.status).toBe("applied");
      expect(tracker.events(jobId).filter((event) => event.source === "mailbox")).toEqual([]);
    }
    // An undone message stays undone.
    expect(tracker.applyReplyFindings({ now, timeZone, findings }).addedEvents).toBe(0);
  });

  it("orders manual stage changes against date-only and unknown message times", () => {
    const { ids, tracker } = seedTrackedApps(
      Array.from({ length: 5 }, (_, index) => makeJob(index + 1)),
      { now: Date.parse("2026-12-01T12:00:00Z") },
    );
    const timeZone = "Europe/Berlin";
    vi.useFakeTimers();
    // 00:30 on Dec 11 in Berlin, still Dec 10 in UTC.
    vi.setSystemTime(Date.parse("2026-12-10T23:30:00Z"));
    tracker.setStatus(ids, "interview");
    vi.useRealTimers();
    const now = Date.parse("2026-12-14T19:20:36.578Z");
    const result = tracker.applyReplyFindings({
      now,
      timeZone,
      findings: [
        // The same day in Berlin as the manual change: order unknown, keep it.
        finding({ jobId: ids[0]!, outcome: "rejected", title: "Same day", messageRef: dateOnly("2026-12-11") }),
        // A later day is newer than the manual change.
        finding({ jobId: ids[1]!, outcome: "rejected", title: "Later day", messageRef: dateOnly("2026-12-12") }),
        // An earlier day is older.
        finding({ jobId: ids[2]!, outcome: "rejected", title: "Earlier day", messageRef: dateOnly("2026-12-09") }),
        // Unknown time: the person's change stays.
        finding({ jobId: ids[3]!, outcome: "rejected", title: "Unknown", messageRef: dateOnly("last week") }),
        // An exact later time is newer.
        finding({
          jobId: ids[4]!, outcome: "rejected", title: "Exact later",
          receivedAt: "2026-12-11T08:00:00+01:00", messageRef: dateOnly("2026-12-11"),
        }),
      ],
    });
    expect(ids.map((jobId) => tracker.getRow(jobId)?.status)).toEqual([
      "interview", "rejected", "interview", "interview", "rejected",
    ]);
    expect(result.addedEvents).toBe(5);
    const unknown = tracker.events(ids[3]!).find((event) => event.kind === "reply")!;
    expect(unknown).toMatchObject({ at: iso(now), atPrecision: "unknown" });
    const exact = tracker.events(ids[4]!).find((event) => event.kind === "reply")!;
    expect(exact.at).toBe("2026-12-11T07:00:00.000Z");
    expect(exact).not.toHaveProperty("atPrecision");
  });

  it("undoes a check journalled before event times carried a precision", () => {
    const { ids, store, tracker, now } = seedTrackedApps([makeJob(1)]);
    const batch = tracker.applyReplyFindings({
      now,
      findings: [finding({ jobId: ids[0]!, outcome: "rejected", title: "Declined", receivedAt: iso(now - HOUR) })],
    });
    // An Undo entry written by the previous version has no at_precision.
    const saved = store.sql("SELECT items_json FROM tracker_undo WHERE id = ?").get(batch.undoId) as {
      items_json: string;
    };
    const legacy = (JSON.parse(saved.items_json) as { after: Record<string, unknown> | null }[]).map(
      (item) => {
        if (item.after) delete item.after.at_precision;
        return item;
      },
    );
    store.sql("UPDATE tracker_undo SET items_json = ? WHERE id = ?").run(JSON.stringify(legacy), batch.undoId);
    const undone = tracker.undoChange(batch.undoId!);
    expect(undone.skipped).toBe(0);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
    expect(tracker.events(ids[0]!).filter((event) => event.source === "mailbox")).toEqual([]);
  });
});

/** A status a signed-in job board showed: no message, often no date. */
function boardFinding(
  overrides: Partial<ReplyCheckFinding> & {
    jobId: number;
    outcome: ReplyCheckFinding["outcome"];
    title: string;
  },
): ReplyCheckFinding {
  return finding({
    messageRef: {
      messageDate: "",
      senderHint: "board.example.test",
      subjectKey: "Application status",
    },
    ...overrides,
  });
}

function automaticEvents(tracker: ReturnType<typeof createTrackerStore>, jobId: number) {
  return tracker.events(jobId).filter((event) => event.source !== "manual");
}

describe("job-board status updates", () => {
  it("records board statuses as board, never as mail, in rows, events, the check input and reply changes", () => {
    const { ids, now, store, tracker } = seedTrackedApps([makeJob(1), makeJob(2)]);
    const board = tracker.applyReplyFindings({
      now,
      automatic: true,
      source: "board",
      findings: [boardFinding({ jobId: ids[0]!, outcome: "rejected", title: "Not Accepted" })],
    });
    expect(board).toMatchObject({ updatedApplications: 1, addedEvents: 1 });
    expect(board.undoId).not.toBeNull();
    const mail = tracker.applyReplyFindings({
      now,
      automatic: true,
      findings: [finding({ jobId: ids[1]!, outcome: "replied", title: "Thanks", receivedAt: iso(now - HOUR) })],
    });

    expect(tracker.getRow(ids[0]!)).toMatchObject({ status: "rejected", statusSource: "board" });
    expect(tracker.getRow(ids[1]!)).toMatchObject({ status: "replied", statusSource: "mailbox" });
    const boardEvents = automaticEvents(tracker, ids[0]!);
    expect(boardEvents.map((event) => [event.kind, event.source])).toEqual([
      ["status", "board"],
      ["reply", "board"],
    ]);
    // A board status without a date is never given the check's time as an exact one.
    expect(boardEvents.find((event) => event.kind === "reply")).toMatchObject({
      title: "Not Accepted",
      at: iso(now),
      atPrecision: "unknown",
    });
    expect(automaticEvents(tracker, ids[1]!).every((event) => event.source === "mailbox")).toBe(true);

    expect(tracker.replyChanges().map(({ undoId, jobId, source, automatic, outcome }) => ({
      undoId, jobId, source, automatic, outcome,
    }))).toEqual([
      { undoId: mail.undoId, jobId: ids[1], source: "mailbox", automatic: true, outcome: "replied" },
      { undoId: board.undoId, jobId: ids[0], source: "board", automatic: true, outcome: "rejected" },
    ]);

    const eligible = tracker.eligibleApplicationsForReplyCheck([ids[0]!]);
    expect(eligible[0]).toMatchObject({ statusSource: "board" });
    expect(eligible[0]!.events.map((event) => event.source)).toEqual(["board"]);

    // The board key is opaque and is not the mail fingerprint of the same finding.
    const dedupe = store
      .sql("SELECT fingerprint, kind FROM tracker_reply_dedupe WHERE job_id = ?")
      .all(ids[0]!) as { fingerprint: string; kind: string }[];
    const item = boardFinding({ jobId: ids[0]!, outcome: "rejected", title: "Not Accepted" });
    expect(dedupe).toEqual([{ fingerprint: computeBoardFingerprint(item), kind: "rejected" }]);
    expect(dedupe[0]!.fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(dedupe[0]!.fingerprint).not.toBe(computeReplyFingerprint(item));

    // A manual change afterwards is the person's, not the board's.
    tracker.setStatus([ids[0]!], "interview");
    expect(tracker.getRow(ids[0]!)).not.toHaveProperty("statusSource");
  });

  it("keeps one board status per role and outcome through new wording, dates, Undo and restart", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-board-restart-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const first = seedTrackedApps([makeJob(1), makeJob(2)], { filePath: dbPath });
    const { now } = first;
    const [jobId, otherId] = first.ids as [number, number];
    const original = boardFinding({ jobId, outcome: "rejected", title: "Not Accepted" });
    const reworded = boardFinding({
      jobId,
      outcome: "rejected",
      title: "Not accepted: the team moved forward with others",
      summary: "Status changed on the board.",
      receivedAt: "2026-12-12T09:00:00Z",
      messageRef: { messageDate: "2026-12-12", senderHint: "wellfound", subjectKey: "Applications" },
    });

    // Two reports of one status in a single check record it once.
    const run1 = first.tracker.applyReplyFindings({
      now, automatic: true, source: "board", findings: [original, reworded],
    });
    expect(run1).toMatchObject({ updatedApplications: 1, addedEvents: 1 });
    expect(first.tracker.isReplyMessageProcessed(reworded, undefined, "board")).toBe(true);
    expect(first.tracker.isReplyMessageProcessed(reworded)).toBe(false);

    const repeat = first.tracker.applyReplyFindings({
      now: now + HOUR, automatic: true, source: "board", findings: [reworded],
    });
    expect(repeat).toMatchObject({ updatedApplications: 0, addedEvents: 0, undoId: null });

    expect(first.tracker.undoChange(run1.undoId!)).toMatchObject({ skipped: 0 });
    expect(first.tracker.getRow(jobId)).toMatchObject({ status: "applied" });
    expect(automaticEvents(first.tracker, jobId)).toEqual([]);
    expect(first.tracker.replyChanges()).toEqual([]);
    // The board still shows it on the next check; Undo stays undone.
    const afterUndo = first.tracker.applyReplyFindings({
      now: now + 2 * HOUR, automatic: true, source: "board", findings: [original],
    });
    expect(afterUndo).toMatchObject({ updatedApplications: 0, undoId: null });
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const tracker = createTrackerStore(reopened);
    expect(tracker.isReplyMessageProcessed(original, "Europe/Berlin", "board")).toBe(true);
    const afterRestart = tracker.applyReplyFindings({
      now: now + DAY, automatic: true, source: "board", findings: [reworded, original],
    });
    expect(afterRestart).toMatchObject({ updatedApplications: 0, addedEvents: 0, undoId: null });
    expect(tracker.getRow(jobId)).toMatchObject({ status: "applied" });

    // Mail and other outcomes have their own identity.
    const mail = tracker.applyReplyFindings({
      now: now + DAY,
      automatic: true,
      findings: [finding({ jobId, outcome: "rejected", title: "Your application", receivedAt: iso(now) })],
    });
    expect(mail.updatedApplications).toBe(1);
    expect(tracker.getRow(jobId)).toMatchObject({ status: "rejected", statusSource: "mailbox" });
    const interview = tracker.applyReplyFindings({
      now: now + DAY,
      automatic: true,
      source: "board",
      findings: [boardFinding({ jobId: otherId, outcome: "interview", title: "Interviewing" })],
    });
    expect(interview.updatedApplications).toBe(1);
    expect(tracker.getRow(otherId)).toMatchObject({ status: "interview", statusSource: "board" });
    // Mail first does not hide a board status of the same outcome, either.
    tracker.undoChange(interview.undoId!);
    expect(tracker.getRow(otherId)).toMatchObject({ status: "applied" });
    const otherMail = finding({ jobId: otherId, outcome: "replied", title: "Mail", receivedAt: iso(now) });
    tracker.applyReplyFindings({ now: now + DAY, findings: [otherMail] });
    expect(
      tracker.applyReplyFindings({
        now: now + DAY,
        source: "board",
        findings: [boardFinding({ jobId: otherId, outcome: "replied", title: "Viewed" })],
      }).addedEvents,
    ).toBe(1);
  });

  it("keeps withdrawals, newer manual changes and edited interviews when a board reports a status", () => {
    const { ids, tracker } = seedTrackedApps(
      Array.from({ length: 4 }, (_, index) => makeJob(index + 1)),
      { now: Date.parse("2026-12-01T12:00:00Z") },
    );
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-13T10:00:00Z"));
    tracker.setStatus([ids[0]!], "withdrawn");
    tracker.setStatus([ids[1]!], "interview");
    vi.useRealTimers();
    const now = Date.parse("2026-12-14T12:00:00Z");

    const invite = tracker.applyReplyFindings({
      now,
      findings: [finding({
        jobId: ids[3]!, outcome: "interview", title: "Interview", receivedAt: iso(now - DAY),
        dueAt: "2026-12-20T10:00:00Z",
      })],
    });
    expect(invite.updatedApplications).toBe(1);
    const interview = tracker.events(ids[3]!).find((event) => event.kind === "interview")!;
    tracker.updateEvent({ id: interview.id, title: "Interview (my notes)" });

    const result = tracker.applyReplyFindings({
      now,
      automatic: true,
      source: "board",
      findings: [
        boardFinding({ jobId: ids[0]!, outcome: "rejected", title: "Not Accepted" }),
        // Unknown time: the person's change from yesterday stays.
        boardFinding({ jobId: ids[1]!, outcome: "rejected", title: "Not Accepted" }),
        // Shown with a later day than the manual change: newer.
        boardFinding({
          jobId: ids[2]!, outcome: "rejected", title: "Not Accepted",
          messageRef: { messageDate: "2026-12-14", senderHint: "board", subjectKey: "Status" },
        }),
        boardFinding({
          jobId: ids[3]!, outcome: "interview_rescheduled", title: "Interview moved",
          rescheduleEventId: interview.id, dueAt: "2026-12-21T10:00:00Z",
        }),
      ],
    });
    expect(ids.map((jobId) => tracker.getRow(jobId)?.status)).toEqual([
      "withdrawn", "interview", "rejected", "interview",
    ]);
    expect(tracker.getRow(ids[1]!)).not.toHaveProperty("statusSource");
    expect(tracker.getRow(ids[2]!)).toMatchObject({ statusSource: "board" });
    const kept = tracker.events(ids[3]!).find((event) => event.id === interview.id)!;
    expect(kept).toMatchObject({
      title: "Interview (my notes)", dueAt: "2026-12-20T10:00:00.000Z", source: "mailbox",
    });
    expect(
      tracker.events(ids[3]!).find((event) => event.title === "Interview moved"),
    ).toMatchObject({ kind: "reply", source: "board" });
    expect(result.updates.filter((update) => update.statusChanged).map((update) => update.jobId))
      .toEqual([ids[2]]);
  });

  it("opens a store with mail history from before board checks, keeping its Undo, indexes, triggers and keys", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-board-migrate-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const seeded = seedTrackedApps([makeJob(1), makeJob(2)], { filePath: dbPath });
    const { now } = seeded;
    const [rejectedId, interviewId] = seeded.ids as [number, number];
    const old = seeded.tracker.applyReplyFindings({
      now,
      automatic: true,
      findings: [
        finding({ jobId: rejectedId, outcome: "rejected", title: "Declined", receivedAt: iso(now - HOUR) }),
        finding({
          jobId: interviewId, outcome: "interview", title: "Screen", receivedAt: iso(now - HOUR),
          dueAt: iso(now + 3 * DAY),
        }),
      ],
    });
    seeded.store.close();
    stores.splice(stores.indexOf(seeded.store), 1);

    // Shape the file the way the previous build left it.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      ALTER TABLE tracker DROP COLUMN status_reply_source;
      ALTER TABLE tracker_events DROP COLUMN reply_source;
      ALTER TABLE tracker_reply_changes DROP COLUMN source;
    `);
    for (const row of legacy.prepare("SELECT id, items_json FROM tracker_undo").all() as {
      id: number; items_json: string;
    }[]) {
      const items = (JSON.parse(row.items_json) as {
        before: Record<string, unknown> | null; after: Record<string, unknown> | null;
      }[]).map((item) => {
        for (const snapshot of [item.before, item.after]) {
          delete snapshot?.status_reply_source;
          delete snapshot?.reply_source;
        }
        return item;
      });
      legacy.prepare("UPDATE tracker_undo SET items_json = ? WHERE id = ?")
        .run(JSON.stringify(items), row.id);
    }
    const schemaObjects = (db: DatabaseSync) =>
      (db.prepare(
        `SELECT type || ':' || name AS name FROM sqlite_master
         WHERE type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY 1`,
      ).all() as { name: string }[]).map(({ name }) => name);
    const before = schemaObjects(legacy);
    const counts = (db: DatabaseSync) =>
      ["tracker", "tracker_events", "tracker_undo", "tracker_reply_changes", "tracker_reply_dedupe"]
        .map((table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const rowsBefore = counts(legacy);
    legacy.close();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const tracker = createTrackerStore(reopened);
    const raw = new DatabaseSync(dbPath);
    try {
      const columns = (table: string) =>
        (raw.prepare("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[])
          .map(({ name }) => name);
      expect(columns("tracker")).toContain("status_reply_source");
      expect(columns("tracker_events")).toContain("reply_source");
      expect(columns("tracker_reply_changes")).toContain("source");
      expect(schemaObjects(raw)).toEqual(before);
      expect(counts(raw)).toEqual(rowsBefore);
      expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(raw.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    } finally {
      raw.close();
    }

    // Existing mail history reads as mail.
    expect(tracker.replyChanges().map(({ jobId, source }) => [jobId, source])).toEqual([
      [interviewId, "mailbox"],
      [rejectedId, "mailbox"],
    ]);
    expect(tracker.getRow(rejectedId)).toMatchObject({ status: "rejected", statusSource: "mailbox" });
    expect(automaticEvents(tracker, interviewId).every((event) => event.source === "mailbox")).toBe(true);
    expect(tracker.getRow(interviewId)?.nextAt).toBe(iso(now + 3 * DAY));

    // A board change on the upgraded file, then both Undos.
    const board = tracker.applyReplyFindings({
      now: now + HOUR,
      automatic: true,
      source: "board",
      findings: [boardFinding({ jobId: interviewId, outcome: "rejected", title: "Not Accepted" })],
    });
    expect(tracker.getRow(interviewId)).toMatchObject({ status: "rejected", statusSource: "board" });
    expect(tracker.replyChanges()[0]).toMatchObject({ undoId: board.undoId, source: "board" });

    expect(tracker.undoChange(old.undoId!, rejectedId)).toMatchObject({ skipped: 0 });
    expect(tracker.getRow(rejectedId)).toMatchObject({ status: "applied" });
    expect(automaticEvents(tracker, rejectedId)).toEqual([]);
    expect(tracker.undoChange(board.undoId!)).toMatchObject({ skipped: 0 });
    expect(tracker.getRow(interviewId)).toMatchObject({ status: "interview", statusSource: "mailbox" });
    expect(automaticEvents(tracker, interviewId).map((event) => event.source)).toEqual([
      "mailbox", "mailbox",
    ]);
    expect(tracker.replyChanges().map(({ jobId, source }) => [jobId, source])).toEqual([
      [interviewId, "mailbox"],
    ]);
    const statusCounts = reopened.sql(
      `SELECT c.status, c.n, (SELECT COUNT(*) FROM tracker t
         WHERE t.status = c.status AND t.archived_at IS NULL) AS actual
       FROM tracker_counts c`,
    ).all() as { n: number; actual: number }[];
    expect(statusCounts.every((row) => row.n === row.actual)).toBe(true);
    reopened.close();
    stores.splice(stores.indexOf(reopened), 1);

    // After another restart the undone board status still stays undone.
    const again = openJobStore(dbPath);
    stores.push(again);
    expect(
      createTrackerStore(again).applyReplyFindings({
        now: now + DAY,
        automatic: true,
        source: "board",
        findings: [boardFinding({ jobId: interviewId, outcome: "rejected", title: "Rejected" })],
      }),
    ).toMatchObject({ updatedApplications: 0, undoId: null });
  });
});

describe("mailbox receipts for sent applications", () => {
  it("lists each confirmed send's receipt state, counting a receipt the apply run already saw", () => {
    const { store, ids, tracker } = seedTrackedApps(
      [makeJob(1), makeJob(2), makeJob(3)],
      { sentCount: 3 },
    );
    const app = (jobId: number) =>
      store.sql("SELECT id, attempt FROM applications WHERE job_id = ?").get(jobId) as {
        id: number;
        attempt: number;
      };
    // The apply run's own mailbox investigation already found job 2's receipt.
    store
      .sql(
        `UPDATE applications SET submission_outcome_json = json_set(submission_outcome_json,
           '$.evidence', json(?)) WHERE job_id = ?`,
      )
      .run(
        JSON.stringify([
          {
            id: "e1",
            kind: "employer_site_state",
            receiptCheck: {
              automatic: false,
              investigations: [{ channel: "mailbox", result: "receipt_observed" }],
            },
          },
        ]),
        ids[1]!,
      );
    // A role added by hand has no send Nestor recorded.
    store
      .sql("UPDATE applications SET state = 'stopped', submitted_at = NULL WHERE job_id = ?")
      .run(ids[2]!);
    store.sql("UPDATE tracker SET status = 'applied' WHERE job_id = ?").run(ids[2]!);

    const state = () =>
      Object.fromEntries(
        tracker
          .eligibleApplicationsForReplyCheck()
          .map((item) => [item.jobId, item.mailboxReceipt]),
      );
    expect(state()).toEqual({
      [ids[0]!]: "awaiting",
      [ids[1]!]: "receipt_observed",
      [ids[2]!]: null,
    });

    const applications = tracker.eligibleApplicationsForReplyCheck();
    expect(
      tracker.recordMailboxReceipts({
        applications,
        now: 1_000,
        receipts: [
          { jobId: ids[0]!, result: "no_receipt_observed", receivedAt: null },
          { jobId: ids[2]!, result: "receipt_observed", receivedAt: null },
        ],
      }),
    ).toBe(0);
    expect(state()[ids[0]!]).toBe("no_receipt_observed");
    expect(
      store.sql("SELECT COUNT(*) AS n FROM application_mailbox_receipts").get(),
    ).toEqual({ n: 1 });

    // A late receipt replaces the miss; a later miss never hides it.
    expect(
      tracker.recordMailboxReceipts({
        applications,
        now: 2_000,
        receipts: [
          {
            jobId: ids[0]!,
            result: "receipt_observed",
            receivedAt: "2026-12-14T10:15:00Z",
          },
        ],
      }),
    ).toBe(1);
    tracker.recordMailboxReceipts({
      applications,
      now: 3_000,
      receipts: [{ jobId: ids[0]!, result: "no_receipt_observed", receivedAt: null }],
    });
    expect(state()[ids[0]!]).toBe("receipt_observed");
    expect(
      store
        .sql(
          "SELECT attempt, result, received_at, checked_at FROM application_mailbox_receipts WHERE application_id = ?",
        )
        .get(app(ids[0]!).id),
    ).toEqual({
      attempt: app(ids[0]!).attempt,
      result: "receipt_observed",
      received_at: Date.parse("2026-12-14T10:15:00Z"),
      checked_at: 2_000,
    });

    // A later attempt that sends again is looked for anew.
    store
      .sql("UPDATE applications SET attempt = attempt + 1 WHERE job_id = ?")
      .run(ids[0]!);
    expect(tracker.recordMailboxReceipts({
      applications,
      now: 4_000,
      receipts: [{ jobId: ids[0]!, result: "receipt_observed", receivedAt: null }],
    })).toBe(0);
    expect(state()[ids[0]!]).toBe("awaiting");
  });
});
