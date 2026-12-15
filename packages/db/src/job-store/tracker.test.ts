import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  readInterviews,
  type JobStore,
} from "./job-store";
import { createTrackerStore, trackerPageSql } from "./tracker";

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
