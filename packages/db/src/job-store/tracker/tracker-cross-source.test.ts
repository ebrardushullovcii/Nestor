import { ReplyCheckFindingSchema } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { createTrackerStore } from "./tracker";
import { openJobStore } from "../open-job-store";

// Both readers saw Applied. The board has no date, and mail knows the day.
function checkBoth(
  mailOutcome: "rejected" | "interview",
  mailFirst = false,
  path = ":memory:",
) {
  let store = openJobStore(path);
  onTestFinished(() => store.close());
  let tracker = createTrackerStore(store);
  const jobId = 1;
  store
    .sql(
      `INSERT INTO jobs
    (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
    VALUES (1, 'applied', 0, 'Engineer', 'Acme', 'Remote', 0, 0, 'Board', 'https://board.test/1')`,
    )
    .run();
  const sent = Date.parse("2026-12-13T12:00:00Z");
  store
    .sql(
      `INSERT INTO tracker (job_id, status, status_at, status_source, applied_at)
    VALUES (?, 'applied', ?, 'apply', ?)`,
    )
    .run(jobId, sent, sent);

  function record(
    source: "board" | "mailbox",
    outcome: string,
    messageDate: string,
  ) {
    return tracker.applyReplyFindings({
      source,
      automatic: true,
      timeZone: "UTC",
      now: Date.parse("2026-12-16T12:00:00Z"),
      findings: [
        ReplyCheckFindingSchema.parse({
          jobId,
          outcome,
          title: outcome,
          keepCurrentStatus: false,
          messageRef: { subjectKey: source, messageDate },
        }),
      ],
    }).undoId!;
  }

  const readMail = () => record("mailbox", mailOutcome, "2026-12-14");
  const readBoard = () => record("board", "rejected", "unknown");
  const results = mailFirst
    ? { mail: readMail(), board: readBoard() }
    : { board: readBoard(), mail: readMail() };
  return {
    tracker,
    jobId,
    ...results,
    readMail,
    readBoard,
    reopen() {
      store.close();
      store = openJobStore(path);
      tracker = createTrackerStore(store);
      return tracker;
    },
  };
}

it("keeps the independent mail rejection when undoing the board rejection", () => {
  const { tracker, jobId, board } = checkBoth("rejected");
  tracker.undoChange(board, jobId);
  expect(tracker.getRow(jobId)).toMatchObject({
    status: "rejected",
    statusSource: "mailbox",
  });
});

it("does not restore a dismissed board status when mail is undone next", () => {
  const { tracker, jobId, board, mail } = checkBoth("interview");
  tracker.undoChange(board, jobId);
  expect(tracker.getRow(jobId)?.status).toBe("interview");
  tracker.undoChange(mail, jobId);
  expect(tracker.replyChanges()).toEqual([]);
  expect(tracker.events(jobId)).toEqual([]);
  expect(tracker.getRow(jobId)?.status).toBe("applied");
});

it("reads the current tracker status separately from each recorded change", () => {
  const { tracker, jobId, mail, board } = checkBoth("interview");
  expect(tracker.replyChanges()).toMatchObject([
    {
      undoId: mail,
      source: "mailbox",
      statusAfter: "interview",
      currentStatus: "interview",
      currentStatusSource: "mailbox",
    },
    {
      undoId: board,
      source: "board",
      statusBefore: "applied",
      statusAfter: "rejected",
      currentStatus: "interview",
      currentStatusSource: "mailbox",
    },
  ]);
  tracker.undoChange(mail, jobId);
  expect(tracker.replyChanges()).toMatchObject([
    {
      undoId: board,
      currentStatus: "rejected",
      currentStatusSource: "board",
    },
  ]);
  tracker.setStatus([jobId], "offer");
  expect(tracker.replyChanges()).toMatchObject([
    {
      undoId: board,
      statusAfter: "rejected",
      currentStatus: "offer",
      currentStatusSource: "manual",
    },
  ]);
});

it("keeps the mail stage on its known day after an undated board update", () => {
  const { tracker, jobId } = checkBoth("interview");
  const status = tracker
    .events(jobId)
    .find((e) => e.kind === "status" && e.source === "mailbox");
  expect(status).toMatchObject({
    at: "2026-12-14T12:00:00.000Z",
    atPrecision: "day",
  });
});

for (const mailFirst of [false, true]) {
  for (const mailOutcome of ["rejected", "interview"] as const) {
    for (const undoMailFirst of [false, true]) {
      const initial = mailFirst ? "mail" : "board";
      const dismissed = undoMailFirst ? "mail" : "board";
      it(`reads ${initial} first with mail ${mailOutcome}, undoes ${dismissed} first and reopens`, () => {
        const dir = mkdtempSync(join(tmpdir(), "tracker-sources-"));
        onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
        const check = checkBoth(
          mailOutcome,
          mailFirst,
          join(dir, "tracker.db"),
        );
        const { jobId, board, mail } = check;
        const [first, last] = undoMailFirst ? [mail, board] : [board, mail];
        const source = undoMailFirst ? "board" : "mailbox";
        check.tracker.undoChange(first, jobId);
        const tracker = check.reopen();
        expect(tracker.getRow(jobId)).toMatchObject({
          status: undoMailFirst ? "rejected" : mailOutcome,
          statusSource: source,
          statusAt: undoMailFirst
            ? "2026-12-16T12:00:00.000Z"
            : "2026-12-14T12:00:00.000Z",
        });
        expect(tracker.replyChanges()).toEqual([
          expect.objectContaining({
            jobId,
            source,
            statusBefore: "applied",
            undoId: last,
          }),
        ]);
        expect(tracker.events(jobId).map((event) => event.source)).toEqual([
          source,
          source,
        ]);
        expect(check.readBoard()).toBeNull();
        expect(check.readMail()).toBeNull();
        tracker.undoChange(last);
        expect(tracker.getRow(jobId)?.status).toBe("applied");
        expect(tracker.events(jobId)).toEqual([]);
        expect(tracker.replyChanges()).toEqual([]);
      });
    }
  }
}

it("preserves a later manual Offer but never restores dismissed statuses when that edit is undone", () => {
  const { tracker, jobId, mail, board } = checkBoth("interview");
  const manual = tracker.setStatus([jobId], "offer");
  tracker.undoChange(board, jobId);
  tracker.undoChange(mail, jobId);
  expect(tracker.getRow(jobId)?.status).toBe("offer");
  tracker.undoChange(manual.undoId!);
  expect(tracker.getRow(jobId)?.status).toBe("applied");
  expect(tracker.events(jobId)).toEqual([]);
});

it("does not restore a dismissed automatic interview after undoing its reschedule", () => {
  const { tracker, board, mail, jobId } = checkBoth("rejected");
  tracker.undoChange(mail);
  tracker.undoChange(board);
  const invite = tracker.applyReplyFindings({
    findings: [
      ReplyCheckFindingSchema.parse({
        jobId,
        outcome: "interview",
        title: "Team introduction",
        dueAt: "2026-12-18T17:00:00Z",
        messageRef: { subjectKey: "Intro", messageDate: "2026-12-15" },
      }),
    ],
  });
  const id = tracker
    .events(jobId)
    .find((event) => event.kind === "interview")!.id;
  const move = tracker.applyReplyFindings({
    source: "board",
    findings: [
      ReplyCheckFindingSchema.parse({
        jobId,
        outcome: "interview_rescheduled",
        title: "New time",
        dueAt: "2026-12-19T17:00:00Z",
        rescheduleEventId: id,
        messageRef: { subjectKey: "Intro moved", messageDate: "2026-12-16" },
      }),
    ],
  });
  tracker.undoChange(invite.undoId!);
  expect(tracker.events(jobId).find((event) => event.id === id)).toMatchObject({
    title: "New time",
    source: "board",
  });
  tracker.undoChange(move.undoId!);
  expect(tracker.events(jobId)).toEqual([]);
  expect(tracker.getRow(jobId)).toMatchObject({
    status: "applied",
    nextAt: null,
  });
});
