import type { FoundJob, ReplyCheckFinding } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { createHomeStore } from "./home";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { createTrackerStore } from "./tracker";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const stores: JobStore[] = [];
const dirs: string[] = [];

afterEach(() => {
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

describe("tracker reply updates", () => {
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
});
