import {
  JobFilterSchema,
  ResumeDraftSchema,
  TRACKER_QUIET_DAYS,
  type FoundJob,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApplicationStore } from "./applications";
import { createHomeStore } from "./home";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { readNeedsYouWorkload } from "./needs-you-bulk";
import { createResumeStore } from "./resumes";
import { createTrackerStore } from "./tracker";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const stores: JobStore[] = [];
afterEach(() => {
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

/** Five approved jobs: three sent (today, yesterday, 40 days ago), two not. */
function workspace(now: number) {
  const store = openJobStore(":memory:");
  stores.push(store);
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4, 5, 6].map(job),
  });
  const approved = added.slice(0, 5);
  approveOriginalResumesForTests(store, approved);
  createApplicationStore(store).applyJobs({
    selection: { ids: approved.slice(0, 4) },
  });
  const send = (id: number, at: number) =>
    store
      .sql(
        `UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ? WHERE job_id = ?`,
      )
      .run(at, at, id);
  send(approved[0]!, now);
  send(approved[1]!, now - DAY);
  send(approved[2]!, now - 40 * DAY);
  return { store, ids: added, tracker: createTrackerStore(store) };
}

describe("Home summary", () => {
  it("links new approved jobs separately from failed and uncertain attempts", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3, 4].map(job),
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({
      selection: { ids: added.slice(0, 2) },
    });
    store.sql("UPDATE applications SET state='failed' WHERE job_id=?").run(added[0]!);
    store.sql("UPDATE applications SET state='uncertain' WHERE job_id=?").run(added[1]!);
    const summary = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
    expect(summary.readyToApply).toBe(2);
    expect(summary.shortlisted?.statusCounts).toEqual({});
    const counts = summary.shortlisted?.approvedStatusCounts;
    expect(counts).toMatchObject({
      approved_ready: 2,
      apply_failed: 1,
      uncertain: 1,
      can_apply: 3,
    });
    for (const [shortlistStatus, count] of Object.entries(counts!)) {
      const filter = JobFilterSchema.parse({ stage: "resume", shortlistStatus });
      expect(store.countJobs(filter)).toBe(count);
      expect(store.listJobs(filter).total).toBe(count);
    }
    const page = store.listJobs({ stage: "resume", shortlistStatus: "approved_ready" });
    expect(new Set(page.rows.map((row) => row.id))).toEqual(new Set(added.slice(2)));
  });

  it("distinguishes a queued application waiting for approval from an unanswered question", () => {
    const now = Date.now();
    const { store, ids } = workspace(now);
    const id = ids[3]!;
    store.sql("UPDATE jobs SET stage='shortlisted' WHERE id=?").run(id);
    store.sql("UPDATE resumes SET level='aggressive', approved_at=NULL WHERE job_id=?").run(id);
    const home = () => createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    expect(home()).toMatchObject({
      applyWaiting: { resumeApproval: 1, needsYou: 0 },
      shortlisted: { statusCounts: { needs_approval: 1 } },
    });
    store.sql("UPDATE applications SET state='needs_you', attempt=1 WHERE job_id=?").run(id);
    expect(home().applyWaiting).toEqual({ needsYou: 1, ready: 0 });
  });

  it("counts a failed application an open question holds up as waiting on you everywhere", () => {
    // The live snapshot had Home 182, Needs you 183 and Applications 185:
    // Needs you counted a failed application whose questions were still
    // open (answering requeues it), Home and Applications did not.
    const store = openJobStore(":memory:");
    stores.push(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3].map(job),
    });
    approveOriginalResumesForTests(store, added);
    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: added } });
    const claimed = added.map(() => applications.claimNext()!);
    for (const [i, app] of claimed.slice(0, 2).entries()) {
      const asked = applications.needsYou.request({
        applicationId: app.id,
        attempt: app.attempt,
        fieldKey: `degree_${i}`,
        kind: "question",
        key: `degree_${i}`,
        scope: {},
        prompt: `What was your degree result? (${i})`,
        input: "text",
        options: [],
      });
      expect(asked.status).toBe("needs_you");
    }
    const [held] = claimed;
    store.sql("UPDATE applications SET state='failed' WHERE id=?").run(held!.id);

    const heldUp = readNeedsYouWorkload(store).blocked;
    expect(heldUp).toBe(2);
    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
    expect(home.applyWaiting.needsYou - (home.applyWaiting.parked ?? 0)).toBe(
      heldUp,
    );
    // The third application is still running: Home's "Apply is working on".
    expect(
      home.applyWorking - home.applyWaiting.needsYou - home.applyWaiting.ready,
    ).toBe(1);

    const tracker = createTrackerStore(store);
    expect(tracker.counts()).toMatchObject({ needs_you: heldUp, not_sent: 0 });
    expect(tracker.list({ statuses: ["needs_you"] }).total).toBe(heldUp);
    expect(tracker.getRow(held!.jobId)).toMatchObject({
      status: "applying",
      work: "needs_you",
    });
  });

  it("repairs next dates retained from dated notes on older builds", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-note-date-"));
    const file = path.join(folder, "jobs.sqlite");
    const now = Date.now();
    let store = openJobStore(file);
    try {
      const ids = store.saveFoundJobs({ searchId: null, jobs: [job(1), job(2)] }).added;
      approveOriginalResumesForTests(store, ids);
      createApplicationStore(store).applyJobs({ selection: { ids } });
      const tracker = createTrackerStore(store);
      for (const id of ids) {
        tracker.addEvent({ jobId: id, kind: "note", title: "Receipt", dueAt: iso(now - DAY) });
      }
      tracker.addEvent({jobId: ids[0]!, kind: "reminder", title: "Contact the recruiter", dueAt: iso(now + DAY)});
      store.sql("UPDATE tracker SET next_at=?, next_title='Receipt'").run(now - DAY);
      store.close();
      store = openJobStore(file);
      const after = createTrackerStore(store);
      expect(after.getRow(ids[0]!)?.nextAt).toBe(iso(now + DAY));
      expect(after.getRow(ids[1]!)?.nextAt).toBeNull();
      expect(after.list({ due: true }).total).toBe(0);
      expect(createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now).followUpsDue).toBe(0);
    } finally {
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("counts sends and replies per local day, and what is left to do", () => {
    const now = Date.UTC(2026, 9, 25, 12);
    const { store, ids, tracker } = workspace(now);
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "reply",
      title: "Recruiter wrote",
    });

    store.sql("UPDATE jobs SET found_at = ? WHERE id = ?").run(now, ids[5]!);
    const home = createHomeStore(store).summary({ utcOffsetMinutes: 60 }, now);

    expect(home.days).toHaveLength(28);
    expect(home.days.at(-1)).toMatchObject({ day: "2026-10-25", sent: 1 });
    expect(home.days.at(-2)).toMatchObject({ day: "2026-10-24", sent: 1 });
    expect(home.days.reduce((sum, day) => sum + day.sent, 0)).toBe(2);
    expect(home.recent).toMatchObject({ applied: 1, replied: 1 });
    expect(home.tracker).toMatchObject({ applying: 1, applied: 2, replied: 1 });
    expect(home.readyToApply).toBe(1);
    expect(home.applyWorking).toBe(1);
    expect(home.jobs.found).toBe(1);
    expect(home.foundToday).toBe(1);

    // A job in Approved without an approval is not ready to apply.
    store
      .sql("UPDATE resumes SET approved_at = NULL WHERE job_id = ?")
      .run(ids[4]!);
    expect(
      createHomeStore(store).summary({ utcOffsetMinutes: 60 }, now)
        .readyToApply,
    ).toBe(0);
  });

  it("counts only unfinished applications as Apply's work", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const home = createHomeStore(store);
    expect(home.summary({ utcOffsetMinutes: 0 }, now).applyWorking).toBe(1);
    // Stopped and failed work is over, though the job is still being applied to.
    store
      .sql(`UPDATE applications SET state = 'stopped' WHERE state = 'queued'`)
      .run();
    expect(home.summary({ utcOffsetMinutes: 0 }, now).applyWorking).toBe(0);
    store
      .sql(`UPDATE applications SET state = 'failed' WHERE state = 'stopped'`)
      .run();
    expect(home.summary({ utcOffsetMinutes: 0 }, now).applyWorking).toBe(0);
  });

  it("says which unfinished applications wait on the person", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const home = createHomeStore(store);
    expect(home.summary({ utcOffsetMinutes: 0 }, now).applyWaiting).toEqual({
      needsYou: 0,
      ready: 0,
    });
    store
      .sql(`UPDATE applications SET state = 'ready' WHERE state = 'queued'`)
      .run();
    const summary = home.summary({ utcOffsetMinutes: 0 }, now);
    expect(summary.applyWorking).toBe(1);
    expect(summary.applyWaiting).toEqual({ needsYou: 0, ready: 1 });
  });

  it("lists interviews first, then due and upcoming reminders, soonest first", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "interview",
      title: "Panel",
      dueAt: new Date(now + 2 * DAY).toISOString(),
      place: "https://meet.example.test/x",
    });
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "reminder",
      title: "Follow up",
      dueAt: new Date(now - DAY).toISOString(),
    });
    tracker.addEvent({
      jobId: ids[2]!,
      kind: "reminder",
      title: "Much later",
      dueAt: new Date(now + 20 * DAY).toISOString(),
    });

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);

    expect(home.followUpsDue).toBe(1);
    expect(home.upcoming.map((item) => [item.kind, item.what])).toEqual([
      ["interview", "Panel"],
      ["reminder", "Follow up"],
    ]);
    expect(home.upcoming[0]?.place).toBe("https://meet.example.test/x");
  });

  it("counts this week's interviews even behind an earlier reminder on the same job", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Send references",
      dueAt: new Date(now - 60_000).toISOString(),
    });
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "interview",
      title: "Hiring manager call",
      dueAt: new Date(now + 3 * 3_600_000).toISOString(),
    });

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);

    expect(home.interviewsThisWeek).toBe(1);
    expect(home.upcoming.map((item) => item.what)).toEqual([
      "Hiring manager call",
      "Send references",
    ]);
  });

  it("keeps questions for applications apart from site sign-ins", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const open = store.sql(
      `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
       VALUES (?, ?, '', ?, 'Synthetic', 'text', '[]', ?)`,
    );
    open.run("question", "notice", "https://jobs.example.test", now);
    for (const site of ["a", "b", "c"])
      open.run("sign_in", "account", `https://${site}.example.test`, now);

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);

    expect(home.needsYou).toEqual({
      questions: 1,
      signIns: 3,
      signInSites: 3,
      checks: 0,
      applicationHandoffs: 0,
    });
  });

  it("reports signed-out job boards from board_check_schedule without double-counting Needs you sign-ins", () => {
    const now = Date.now();
    const { store } = workspace(now);
    store
      .sql(
        `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
         VALUES ('sign_in', 'account', '', 'https://www.already-tracked.test', 'Sign in', 'text', '[]', ?)`,
      )
      .run(now);
    store
      .sql(
        `INSERT INTO board_check_schedule (id, enabled, summary)
         VALUES (1, 1, ?)
         ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, summary=excluded.summary`,
      )
      .run(
        [
          "wellfound.com · 3 matched, 0 changes",
          "www.remotive.com · signed out",
          "already-tracked.test · signed out",
          "kosovajob.com · signed out",
        ].join("\n"),
      );

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    expect(home.signedOutBoards).toEqual(["remotive.com", "kosovajob.com"]);
  });

  it("counts open posting handoffs separately from site checks and sign-ins", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const open = store.sql(
      `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt,
        input, options_json, opened_at, resolved_at, blocked_url)
       VALUES (?, ?, '', 'https://jobs.example.test', 'Finish', 'text', '[]', ?, ?, ?)`,
    );
    const posting = "https://jobs.example.test/jobs/1";
    open.run("captcha", "application:1", now, null, posting);
    open.run("sign_in", "application:2", now, null, posting);
    open.run("mfa", "application:3", now, now, posting);
    open.run("captcha", "source:1", now, null, null);
    expect(
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now).needsYou,
    ).toEqual({
      questions: 0,
      signIns: 0,
      signInSites: 0,
      checks: 1,
      applicationHandoffs: 2,
    });
  });

  it("counts sign-ins by job site the way Needs you merges them", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const add = (label: string, url: string, origin: string) => {
      const { id: site } = store
        .sql(
          `INSERT INTO job_sites (label, url, enabled, lane, health, sign_in_state, instruction_status)
           VALUES (?, ?, 0, 'auto', 'unknown', 'required', 'missing') RETURNING id`,
        )
        .get(label, url) as { id: number };
      const { id: task } = store
        .sql(
          `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
           VALUES ('sign_in', ?, '', ?, 'Sign in', 'text', '[]', ?) RETURNING id`,
        )
        .get(url, origin, now) as { id: number };
      store
        .sql(
          "INSERT INTO source_needs_you (source_id, task_id, requested_url) VALUES (?, ?, ?)",
        )
        .run(site, task, url);
    };
    // Three saved sites on one host (one with "www."), one on another.
    add(
      "Board 1",
      "https://boards.example.test/a/",
      "https://boards.example.test",
    );
    add(
      "Board 2",
      "https://boards.example.test/b/",
      "https://boards.example.test",
    );
    add(
      "Board 3",
      "https://www.boards.example.test/c/",
      "https://www.boards.example.test",
    );
    add("Other", "https://other.example.test/", "https://other.example.test");

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);

    expect(home.needsYou).toMatchObject({ signIns: 4, signInSites: 2 });
  });

  it("counts per-source captcha verification tasks under checks, never signIns or signInSites", () => {
    const now = Date.now();
    const { store } = workspace(now);
    const { id: site } = store
      .sql(
        `INSERT INTO job_sites (label, url, enabled, lane, health, sign_in_state, instruction_status)
         VALUES ('Protected Board', 'https://protected.example.test/jobs', 1, 'browser', 'blocked', 'unknown', 'missing') RETURNING id`,
      )
      .get() as { id: number };
    const { id: task } = store
      .sql(
        `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
         VALUES ('captcha', ?, '', 'https://protected.example.test', 'Protected Board: Finish Cloudflare check.', 'text', '[]', ?) RETURNING id`,
      )
      .get(`source-access:${site}`, now) as { id: number };
    store
      .sql(
        "INSERT INTO source_needs_you (source_id, task_id, requested_url) VALUES (?, ?, ?)",
      )
      .run(site, task, "https://protected.example.test/jobs");

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    expect(home.needsYou).toEqual({
      questions: 0,
      signIns: 0,
      signInSites: 0,
      checks: 1,
      applicationHandoffs: 0,
    });
  });
});

describe("Home's follow-ups match Applications", () => {

  it("counts only the rows the due and quiet filters list, never archived ones, and keeps every send", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    const home = () =>
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    const quiet = () =>
      tracker.list({ quietForDays: TRACKER_QUIET_DAYS }).total;
    const due = () => tracker.list({ due: true }).total;

    // Sent 40 days ago with nothing logged: quiet, and nothing is due yet.
    expect(home()).toMatchObject({
      quietApplied: 1,
      followUpsDue: 0,
      sentTotal: 3,
    });
    expect(quiet()).toBe(1);

    // A reminder the person set takes it out of Quiet; once due, it is a
    // follow-up instead, so the row is never counted twice.
    const reminder = tracker.addEvent({
      jobId: ids[2]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: iso(now - 60_000),
    });
    expect(home()).toMatchObject({ quietApplied: 0, followUpsDue: 1 });
    expect([quiet(), due()]).toEqual([0, 1]);

    // Closed and archived with the reminder still open: Applications hides
    // it, so Home no longer counts or lists it. The send is still counted.
    tracker.setStatus([ids[2]!], "no_reply");
    tracker.setArchived([ids[2]!], true);
    expect(due()).toBe(0);
    expect(home()).toMatchObject({
      followUpsDue: 0,
      upcoming: [],
      upcomingTotal: 0,
      sentTotal: 3,
    });

    // Restoring brings the same reminder back to both.
    tracker.setArchived([ids[2]!], false);
    expect(due()).toBe(1);
    expect(home().upcoming.map((item) => item.what)).toEqual([reminder.title]);
  });

  it("keeps today's interview in Coming up over stale reminders and past interviews, and counts the rest", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    for (let n = 0; n < 6; n += 1)
      tracker.addEvent({
        jobId: ids[2]!,
        kind: "reminder",
        title: `Old reminder ${n}`,
        dueAt: iso(now - (10 + n) * DAY),
      });
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "interview",
      title: "Last week's screen, never ticked done",
      dueAt: iso(now - 7 * DAY),
    });
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "interview",
      title: "Panel interview",
      dueAt: iso(now + 60 * 60_000),
    });

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    expect(home.upcoming).toHaveLength(6);
    expect(home.upcoming[0]?.what).toBe("Panel interview");
    expect(home.upcomingTotal).toBe(8);
    expect(home.interviewsThisWeek).toBe(1);
  });

  it("counts this week's interviews from the person's midnight, not UTC's", () => {
    // 00:30 on Dec 14 for someone at UTC+2 (22:30 UTC on Dec 13).
    const now = Date.UTC(2026, 11, 13, 22, 30);
    const { store, ids, tracker } = workspace(now);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "interview",
      title: "Just after their midnight",
      dueAt: iso(Date.UTC(2026, 11, 13, 22, 10)),
    });
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "interview",
      title: "Their yesterday evening",
      dueAt: iso(Date.UTC(2026, 11, 13, 21, 50)),
    });
    const home = (utcOffsetMinutes: number) =>
      createHomeStore(store).summary({ utcOffsetMinutes }, now);
    expect(home(120).interviewsThisWeek).toBe(1);
    // In UTC both are on Dec 13, today.
    expect(home(0).interviewsThisWeek).toBe(2);
  });

  it("keeps an acknowledgement note apart from a real reply, and Undo takes the reply back", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    const home = () =>
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    const replies = () =>
      home().days.reduce((sum, day) => sum + day.replies, 0);

    tracker.addEvent({
      jobId: ids[0]!,
      kind: "note",
      title: "Automatic email: we received your application",
    });
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
    expect(replies()).toBe(0);
    expect(home().recent).toMatchObject({ applied: 2, replied: 0 });

    const reply = tracker.addEvent({
      jobId: ids[0]!,
      kind: "reply",
      title: "Recruiter asked for a call",
    });
    expect(tracker.getRow(ids[0]!)?.status).toBe("replied");
    expect(replies()).toBe(1);
    expect(home().recent).toMatchObject({ applied: 1, replied: 1 });

    tracker.undoChange(reply.undoId!);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
    expect(replies()).toBe(0);
  });

  it("keeps a corrected follow-up date, its Undo and Home's counts across a restart", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-tracker-restart-"));
    try {
      const file = path.join(folder, "job-finder.sqlite");
      const now = Date.now();
      let store = openJobStore(file);
      const { added } = store.saveFoundJobs({ searchId: null, jobs: [job(1)] });
      approveOriginalResumesForTests(store, added);
      createApplicationStore(store).applyJobs({ selection: { ids: added } });
      store
        .sql(
          `UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ?`,
        )
        .run(now - 20 * DAY, now - 20 * DAY);
      const id = added[0]!;
      const reminder = createTrackerStore(store).addEvent({
        jobId: id,
        kind: "reminder",
        title: "Follow up",
        dueAt: iso(now + 3 * DAY),
      });
      // Corrected to yesterday: due now.
      const corrected = createTrackerStore(store).updateEvent({
        id: reminder.id,
        dueAt: iso(now - DAY),
      });
      store.close();

      store = openJobStore(file);
      let tracker = createTrackerStore(store);
      expect(tracker.getRow(id)?.nextAt).toBe(iso(now - DAY));
      expect(tracker.list({ due: true }).total).toBe(1);
      expect(
        createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now),
      ).toMatchObject({ followUpsDue: 1, quietApplied: 0, sentTotal: 1 });

      // Undo after the restart puts the original date back.
      expect(tracker.undoChange(corrected.undoId!).changed).toBe(1);
      store.close();

      store = openJobStore(file);
      tracker = createTrackerStore(store);
      expect(tracker.getRow(id)?.nextAt).toBe(iso(now + 3 * DAY));
      expect(tracker.list({ due: true }).total).toBe(0);
      expect(
        createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now),
      ).toMatchObject({ followUpsDue: 0, upcomingTotal: 1, quietApplied: 0 });
      store.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("aligns tracker.agenda with Home and Applications across archive, multi-reminder date correction, and Undo", () => {
    const now = Date.now();
    const { store, ids, tracker } = workspace(now);
    const home = () =>
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);

    // Two open reminders on the same active application + one on a soon-to-be-archived one.
    const r1 = tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "First follow-up",
      dueAt: iso(now - DAY),
    });
    const r2 = tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Second follow-up",
      dueAt: iso(now + 2 * DAY),
    });
    const archivedReminder = tracker.addEvent({
      jobId: ids[2]!,
      kind: "reminder",
      title: "Archived follow-up",
      dueAt: iso(now - 2 * DAY),
    });
    tracker.setStatus([ids[2]!], "no_reply");
    const archived = tracker.setArchived([ids[2]!], true);

    // Archived reminder is hidden from Home, Applications due list, and Assistant agenda.
    expect(tracker.list({ due: true }).total).toBe(1);
    expect(home()).toMatchObject({ followUpsDue: 1, upcomingTotal: 2 });
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      r1.id,
      r2.id,
    ]);

    // Correcting r1 to next month shifts next_at to r2 (not due yet, still in 14d agenda).
    const moved = tracker.updateEvent({
      id: r1.id,
      dueAt: iso(now + 30 * DAY),
    });
    expect(tracker.getRow(ids[0]!)?.nextAt).toBe(iso(now + 2 * DAY));
    expect(tracker.list({ due: true }).total).toBe(0);
    expect(home()).toMatchObject({ followUpsDue: 0, upcomingTotal: 1 });
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      r2.id,
    ]);

    // Undo restores r1 to yesterday; all three views agree again.
    expect(tracker.undoChange(moved.undoId!).changed).toBe(1);
    expect(tracker.getRow(ids[0]!)?.nextAt).toBe(iso(now - DAY));
    expect(tracker.list({ due: true }).total).toBe(1);
    expect(home()).toMatchObject({ followUpsDue: 1, upcomingTotal: 2 });
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      r1.id,
      r2.id,
    ]);

    // Undoing archive brings the archived reminder back to all three views.
    expect(tracker.undoChange(archived.undoId!).changed).toBe(1);
    expect(tracker.list({ due: true }).total).toBe(2);
    expect(home()).toMatchObject({ followUpsDue: 2, upcomingTotal: 3 });
    expect(tracker.agenda(14, 40, now).map((item) => item.event.id)).toEqual([
      archivedReminder.id,
      r1.id,
      r2.id,
    ]);
  });
});

describe("Home's structured Shortlisted summary and scale", () => {
  function draft(jobId: number) {
    return ResumeDraftSchema.parse({
      id: `draft-${jobId}`,
      jobId: String(jobId),
      status: "draft",
      templateId: "classic_ats",
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-13T10:00:00.000Z",
    });
  }

  it("matches Shortlisted statusCounts and retryCounts, keeps unknown older rows honest, and separates exclusions from write failures", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 18 }, (_, i) => job(i + 1)),
    });
    store.setStage(added, "shortlisted");
    const resumes = createResumeStore(store);

    const [
      needsApprovalId,
      resumeReadyId,
      writingId,
      , // Waiting for an answer
      pausedId,
      aiAccessId,
      writeFailedId,
      legacyUnknownFailId,
      legacyClosedId,
      unverifiedId,
      closedId,
      placeId,
      dupId,
      cooldownId,
      languageId,
      legacyExclusionId,
      notListingId,
      mismatchId,
    ] = added;

    const lAgg = resumes.startWritingLease(needsApprovalId!, "aggressive")!;
    resumes.finishWriting(needsApprovalId!, draft(needsApprovalId!), lAgg);

    const lReady = resumes.startWritingLease(resumeReadyId!, "tailored")!;
    resumes.finishWriting(resumeReadyId!, draft(resumeReadyId!), lReady);

    resumes.startWritingLease(writingId!, "tailored");
    // waitingId has no resume row yet (waiting to write).
    const lPaused = resumes.startWritingLease(pausedId!, "tailored")!;
    resumes.parkWriting(pausedId!, "Paused on earlier request", lPaused);

    const lAi = resumes.startWritingLease(aiAccessId!, "tailored")!;
    resumes.failWriting(aiAccessId!, "Retired model.", lAi, {
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });

    const lGen = resumes.startWritingLease(writeFailedId!, "tailored")!;
    resumes.failWriting(writeFailedId!, "Malformed JSON.", lGen, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });

    // Older pre-migration failed row without structured metadata stays honestly write_failed.
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'Legacy writer timeout', 0, NULL)`,
      )
      .run(legacyUnknownFailId!, Date.now());

    // Older pre-migration closed verdict without posting_result_json decodes via legacy reader.
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'The posting is closed: Filled.', 0, NULL)`,
      )
      .run(legacyClosedId!, Date.now());

    const lUnverified = resumes.startWritingLease(unverifiedId!, "tailored")!;
    resumes.failWriting(unverifiedId!, "Cloudflare check blocked read.", lUnverified, {
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });

    const lClosed = resumes.startWritingLease(closedId!, "tailored")!;
    resumes.failWriting(closedId!, "The posting is closed: Filled.", lClosed, {
      postingResult: { category: "closed", reason: "Filled." },
    });

    const lPlace = resumes.startWritingLease(placeId!, "tailored")!;
    resumes.failWriting(placeId!, "The posting is region-ineligible: US only.", lPlace, {
      postingResult: { category: "place", reason: "US only." },
    });

    const lDup = resumes.startWritingLease(dupId!, "tailored")!;
    resumes.failWriting(dupId!, "Excluded: Already applied.", lDup, {
      postingResult: {
        category: "person_exclusion",
        reason: "Already applied on employer portal.",
        exclusionKind: "duplicate",
      },
    });

    const lCool = resumes.startWritingLease(cooldownId!, "tailored")!;
    resumes.failWriting(cooldownId!, "Excluded: Cooldown.", lCool, {
      postingResult: {
        category: "person_exclusion",
        reason: "90-day employer cooldown.",
        exclusionKind: "cooldown",
      },
    });

    const lLang = resumes.startWritingLease(languageId!, "tailored")!;
    resumes.failWriting(languageId!, "Excluded: German C1.", lLang, {
      postingResult: {
        category: "person_exclusion",
        reason: "Fluent German required.",
        exclusionKind: "language",
      },
    });

    // Older person_exclusion row without exclusionKind must NOT be guessed.
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, 'tailored', 'failed', ?, 'The posting is excluded by employer history or cooldown: 6-month rule.', 0, NULL)`,
      )
      .run(legacyExclusionId!, Date.now());

    const lNotListing = resumes.startWritingLease(notListingId!, "tailored")!;
    resumes.failWriting(notListingId!, "Not accepting applications.", lNotListing, {
      postingResult: { category: "not_a_listing", reason: "Talent pool only." },
    });

    const lMismatch = resumes.startWritingLease(mismatchId!, "tailored")!;
    resumes.failWriting(mismatchId!, "Different role.", lMismatch, {
      postingResult: { category: "mismatch", reason: "Opened Sales role." },
    });

    const filter = JobFilterSchema.parse({ stage: "shortlisted" });
    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 });

    expect(home.shortlisted?.statusCounts).toEqual(resumes.statusCounts(filter));
    expect(home.shortlisted?.retryCounts).toEqual(resumes.retryCounts(filter));
    expect(home.shortlisted?.statusCounts).toMatchObject({
      needs_approval: 1,
      resume_ready: 1,
      writing: 1,
      waiting: 1,
      paused: 1,
      ai_access: 1,
      write_failed: 2,
      unverified: 1,
      closed: 2,
      place: 1,
      person_exclusion: 4,
      not_a_listing: 1,
      mismatch: 1,
    });
    expect(home.shortlisted?.exclusionKinds).toEqual({
      duplicate: 1,
      cooldown: 1,
      language: 1,
    });
    // Honest resume totals: exclusions and unverified reads are NOT counted as failed writes.
    expect(home.resumes).toEqual({
      writing: 2,
      toReview: 2,
      failed: 3,
    });
  });

  it("counts write-on-demand shortlisted jobs as on_demand rather than writing", () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    store
      .sql("INSERT OR REPLACE INTO profile_settings (id, write_resumes_on_shortlist) VALUES (1, 0)")
      .run();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2), job(3)],
    });
    store.setStage(added, "shortlisted");

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
    expect(home.resumes).toEqual({ writing: 0, toReview: 0, failed: 0 });
    expect(home.shortlisted?.statusCounts).toMatchObject({
      on_demand: 3,
      can_apply: 3,
    });
  });

  it("summarizes 10,505 saved jobs with mixed history and shortlisted states accurately, with the same SQL work however many jobs are saved", () => {
    const now = Date.UTC(2026, 11, 13, 18, 0);
    const store = openJobStore(":memory:");
    stores.push(store);
    const totalJobs = 10_505;
    const foundCount = 8_000;
    const hiddenCount = 2_000;
    const appliedCount = 350;
    const approvedCount = 25;
    const shortlistedCount = totalJobs - foundCount - hiddenCount - appliedCount - approvedCount; // 130

    store.transaction(() => {
      const insertJob = store.sql(
        `INSERT INTO jobs (
          stage, stage_at, title, company, location, work_modes,
          found_at, seen_at, source_label, url
        ) VALUES (?, ?, ?, ?, 'Remote', 1, ?, ?, 'Board', ?)`,
      );
      for (let i = 1; i <= totalJobs; i += 1) {
        const stage =
          i <= foundCount
            ? "found"
            : i <= foundCount + hiddenCount
              ? "hidden"
              : i <= foundCount + hiddenCount + appliedCount
                ? "applied"
                : i <= foundCount + hiddenCount + appliedCount + approvedCount
                  ? "resume"
                  : "shortlisted";
        const foundAt = i <= 15 ? now - 3_600_000 : now - 5 * DAY;
        insertJob.run(
          stage,
          now - DAY,
          `Engineer ${i}`,
          `ScaleCo ${i}`,
          foundAt,
          foundAt,
          `https://board.example.test/scale/${i}`,
        );
      }

      // 350 applied rows: 200 quiet (>20d ago), 50 recent, 50 archived closed (including 5 with open overdue reminders), 50 active with 10 due reminders + 5 interviews this week.
      const appliedStart = foundCount + hiddenCount + 1;
      const insertTracker = store.sql(
        `INSERT INTO tracker (job_id, status, status_at, applied_at, archived_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const insertEvent = store.sql(
        `INSERT INTO tracker_events (job_id, kind, at, title, due_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (let k = 0; k < appliedCount; k += 1) {
        const jobId = appliedStart + k;
        if (k < 200) {
          insertTracker.run(jobId, "applied", now - 25 * DAY, now - 25 * DAY, null);
        } else if (k < 250) {
          insertTracker.run(jobId, "applied", now - 2 * DAY, now - 2 * DAY, null);
        } else if (k < 300) {
          insertTracker.run(jobId, "no_reply", now - 30 * DAY, now - 40 * DAY, now - DAY);
          if (k < 255) {
            insertEvent.run(jobId, "reminder", now - 5 * DAY, `Archived reminder ${k}`, now - DAY);
          }
        } else {
          insertTracker.run(jobId, "interview", now - 3 * DAY, now - 10 * DAY, null);
          if (k < 310) {
            insertEvent.run(jobId, "reminder", now - 2 * DAY, `Active due ${k}`, now - 3_600_000);
          } else if (k < 315) {
            insertEvent.run(jobId, "interview", now - DAY, `Panel ${k}`, now + 2 * DAY);
          }
        }
      }

      // 25 approved resumes ready to apply
      const approvedStart = appliedStart + appliedCount;
      const insertResume = store.sql(
        `INSERT INTO resumes (job_id, level, state, approved_at, updated_at, error, recoverable_read, posting_result_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (let k = 0; k < approvedCount; k += 1) {
        insertResume.run(approvedStart + k, "tailored", "ready", now - DAY, now - DAY, null, 0, null);
      }

      // 130 shortlisted rows: 10 needs_approval, 20 resume_ready, 15 write_failed, 5 ai_access,
      // 20 unverified, 25 closed, 15 place, 10 person_exclusion (6 cooldown, 4 duplicate), 10 waiting.
      const shortStart = approvedStart + approvedCount;
      for (let k = 0; k < shortlistedCount; k += 1) {
        const jobId = shortStart + k;
        if (k < 10) {
          insertResume.run(jobId, "aggressive", "ready", null, now, null, 0, null);
        } else if (k < 30) {
          insertResume.run(jobId, "tailored", "ready", null, now, null, 0, null);
        } else if (k < 45) {
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            "Generation failed",
            0,
            JSON.stringify({ failure: { stage: "write", kind: "generation", verifiedListing: true } }),
          );
        } else if (k < 50) {
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            "API key refused",
            0,
            JSON.stringify({ failure: { stage: "write", kind: "ai_access", accessReason: "authentication" } }),
          );
        } else if (k < 70) {
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            "Site security check",
            1,
            JSON.stringify({ failure: { stage: "verify", kind: "site_protection" } }),
          );
        } else if (k < 95) {
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            "The posting is closed: Filled.",
            0,
            JSON.stringify({ category: "closed", reason: "Filled." }),
          );
        } else if (k < 110) {
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            "The posting is region-ineligible: US only.",
            0,
            JSON.stringify({ category: "place", reason: "US only." }),
          );
        } else if (k < 120) {
          const kind = k < 116 ? "cooldown" : "duplicate";
          insertResume.run(
            jobId,
            "tailored",
            "failed",
            null,
            now,
            `Excluded (${kind})`,
            0,
            JSON.stringify({ category: "person_exclusion", reason: kind, exclusionKind: kind }),
          );
        }
        // Remaining 10 have no resume row (waiting).
      }
    });

    const home = createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
    const agenda = createTrackerStore(store).agenda(14, 40, now);

    expect(
      home.jobs.found +
        home.jobs.hidden +
        home.jobs.shortlisted +
        home.jobs.resume +
        home.jobs.applied,
    ).toBe(10_505);
    expect(home.sentTotal).toBe(350);
    expect(home.quietApplied).toBe(200);
    expect(home.followUpsDue).toBe(10);
    expect(home.interviewsThisWeek).toBe(5);
    expect(home.upcomingTotal).toBe(15);
    expect(agenda).toHaveLength(15);
    expect(home.readyToApply).toBe(25);
    expect(home.resumes).toEqual({ writing: 10, toReview: 30, failed: 20 });
    expect(home.shortlisted?.statusCounts).toMatchObject({
      needs_approval: 10,
      resume_ready: 20,
      write_failed: 15,
      ai_access: 5,
      unverified: 20,
      closed: 25,
      place: 15,
      person_exclusion: 10,
      waiting: 10,
    });
    expect(home.shortlisted?.retryCounts).toEqual({
      failures: 20,
      postings: 70,
    });
    expect(home.shortlisted?.exclusionKinds).toEqual({
      cooldown: 6,
      duplicate: 4,
    });

    // Fast by construction, not by a stopwatch: Home runs the same SQL
    // statements however many jobs are saved, so it never does per-job work.
    const prepare = store.sql;
    const statementsPerSummary = (): number => {
      let runs = 0;
      const spy = vi.spyOn(store, "sql").mockImplementation((text) => {
        const statement = prepare(text);
        return new Proxy(statement, {
          get(target, key) {
            const value: unknown = Reflect.get(target, key);
            if (typeof value !== "function") return value;
            return (...args: unknown[]): unknown => {
              if (["all", "get", "run", "iterate"].includes(String(key)))
                runs += 1;
              return (value as (...input: unknown[]) => unknown).apply(
                target,
                args,
              );
            };
          },
        });
      });
      try {
        createHomeStore(store).summary({ utcOffsetMinutes: 0 }, now);
      } finally {
        spy.mockRestore();
      }
      return runs;
    };
    const addJobs = (round: number) =>
      store.transaction(() => {
        const insertJob = prepare(
          `INSERT INTO jobs (
            stage, stage_at, title, company, location, work_modes,
            found_at, seen_at, source_label, url
          ) VALUES (?, ?, ?, ?, 'Remote', 1, ?, ?, 'Board', ?)`,
        );
        for (let i = 1; i <= 5_100; i += 1) {
          const stage =
            i <= 100 ? "shortlisted" : i % 2 === 0 ? "found" : "hidden";
          insertJob.run(
            stage,
            now - DAY,
            `Engineer ${round}-${i}`,
            `GrowthCo ${round}-${i}`,
            now - 5 * DAY,
            now - 5 * DAY,
            `https://board.example.test/growth/${round}/${i}`,
          );
        }
      });
    addJobs(1);
    const statements = statementsPerSummary();
    addJobs(2);
    expect(statementsPerSummary()).toBe(statements);
  });
});
