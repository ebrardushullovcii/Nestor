import {
  createActivityControlStore,
  createReplyScheduleStore,
  openJobStore,
  resetJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createReplyCheckScheduler,
  REPLY_CHECK_INTERVAL_MS as interval,
} from "./reply-check-scheduler";

let store: JobStore;
let session: ReturnType<typeof createReplyCheckScheduler>;
const check = vi.fn<(signal: AbortSignal) => Promise<boolean>>();
const closed = vi.fn<() => Promise<boolean>>();
const notify = vi.fn();

function start() {
  session = createReplyCheckScheduler({
    store,
    isBrowserClosedByPerson: closed,
    check,
    onChange: notify,
  });
  session.wake();
}

function pause(paused: boolean, finish = false) {
  createActivityControlStore(store).save({
    paused,
    pausedAt: paused ? new Date().toISOString() : null,
    ...(finish ? { pauseBehavior: "finish_current" as const } : {}),
    reason: null,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-14T10:30:00Z") });
  check.mockReset().mockResolvedValue(true);
  closed.mockReset().mockResolvedValue(false);
  notify.mockClear();
  store = openJobStore(":memory:");
  start();
});

afterEach(() => {
  session.shutdown();
  store.close();
  vi.useRealTimers();
});

it("never starts a browser before opt-in and ends access on switch-off", async () => {
  session.resume();
  pause(true);
  pause(false);
  await vi.advanceTimersByTimeAsync(interval * 3);
  expect(closed).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
  expect(session.state().enabled).toBe(false);
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(1);
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(interval - 1);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(2);
  session.setEnabled(false);
  expect(session.state().nextCheckAt).toBeNull();
  await vi.advanceTimersByTimeAsync(interval * 4);
  expect(check).toHaveBeenCalledTimes(2);
});

it("persists consent and timing through a real database reopen, then forgets both at reset", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reply-check-test-"));
  function reopen() {
    session.shutdown();
    store.close();
    store = openJobStore(join(dir, "test.sqlite"));
    start();
  }
  try {
    reopen();
    session.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    const saved = session.state();
    reopen();
    expect(session.state()).toEqual(saved);
    await vi.advanceTimersByTimeAsync(interval / 2);
    expect(check).toHaveBeenCalledTimes(1);
    session.shutdown();
    await vi.advanceTimersByTimeAsync(interval * 13);
    reopen();
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(session.state().nextCheckAt).toBe(Date.now() + interval);
    resetJobStore(store);
    pause(false);
    expect(session.state()).toMatchObject({
      enabled: false,
      lastCheckedAt: null,
      nextCheckAt: null,
    });
    await vi.advanceTimersByTimeAsync(interval * 2);
    expect(check).toHaveBeenCalledTimes(2);
  } finally {
    session.shutdown();
    store.close();
    rmSync(dir, { force: true, recursive: true });
    store = openJobStore(":memory:");
    start();
  }
});

it("shares one in-flight check across timer, unlock and resume, discarding a late result after disable", async () => {
  let finish!: (ok: boolean) => void;
  check.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(session.state().checking).toBe(true);
  session.resume();
  session.wake();
  await vi.advanceTimersByTimeAsync(2 * interval);
  expect(check).toHaveBeenCalledTimes(1);
  session.setEnabled(false);
  expect(check.mock.calls[0]![0].aborted).toBe(true);
  finish(true);
  await vi.advanceTimersByTimeAsync(interval);
  expect(session.state()).toMatchObject({
    enabled: false,
    nextCheckAt: null,
    lastCheckedAt: null,
    checking: false,
  });
  expect(check).toHaveBeenCalledTimes(1);
});

it("releases a single overdue check when Home resumes and respects Finish current", async () => {
  pause(true);
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(interval);
  expect(check).not.toHaveBeenCalled();
  pause(false);
  check.mockImplementationOnce(() => {
    pause(true, true);
    return Promise.resolve(true);
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(check.mock.calls[0]![0].aborted).toBe(false);
  expect(session.state().lastCheckedAt).toBe(Date.now());
  await vi.advanceTimersByTimeAsync(interval * 2);
  expect(check).toHaveBeenCalledTimes(1);
  pause(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2);
});

it("does not reopen a browser the person closed, or work while suspended", async () => {
  closed.mockResolvedValueOnce(true);
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(interval * 3);
  expect(session.state().browserClosed).toBe(true);
  expect(check).not.toHaveBeenCalled();
  session.suspend();
  session.wake();
  await vi.advanceTimersByTimeAsync(interval * 2);
  expect(check).not.toHaveBeenCalled();
  session.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(1);
  expect(session.state().browserClosed).toBe(false);
});

it.each(["pause", "suspend", "shutdown"])(
  "cancels on %s and catches up once without recording success",
  async (action) => {
    check.mockImplementationOnce(
      (signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve(true)),
        ),
    );
    session.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    if (action === "pause") pause(true);
    else if (action === "suspend") session.suspend();
    else session.shutdown();
    await vi.advanceTimersByTimeAsync(interval * 3);
    expect(check.mock.calls[0]![0].aborted).toBe(true);
    expect(session.state().lastCheckedAt).toBeNull();
    if (action === "pause") pause(false);
    else if (action === "suspend") session.resume();
    else start();
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(session.state().lastCheckedAt).toBe(Date.now());
  },
);

it("distinguishes an unavailable mailbox from an empty inbox and never spins", async () => {
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  const success = Date.now();
  check
    .mockRejectedValueOnce(new Error("mailbox unavailable"))
    .mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(interval);
  expect(session.state()).toMatchObject({
    lastFailedAt: Date.now(),
    lastCheckedAt: success,
  });
  await vi.advanceTimersByTimeAsync(interval);
  expect(session.state()).toMatchObject({
    lastFailedAt: Date.now(),
    lastCheckedAt: success,
  });
  await vi.advanceTimersByTimeAsync(interval);
  expect(session.state()).toMatchObject({
    lastFailedAt: null,
    lastCheckedAt: Date.now(),
  });
  expect(check).toHaveBeenCalledTimes(4);
});

it("keeps board consent and cadence independent of the mailbox, including after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board-check-test-"));
  const read = vi.fn().mockResolvedValue(true);
  const startBoards = () => createReplyCheckScheduler({
    store, source: "board", isBrowserClosedByPerson: closed, check: read, onChange: notify,
  });
  session.shutdown();
  store.close();
  store = openJobStore(join(dir,"test.sqlite"));
  start();
  let boards = startBoards();
  try {
    expect(boards.state().enabled).toBe(false);
    session.setEnabled(true);
    await vi.advanceTimersByTimeAsync(interval / 2);
    expect(read).not.toHaveBeenCalled();
    boards.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    const boardState = boards.state();
    expect(boardState.nextCheckAt).not.toBe(session.state().nextCheckAt);
    session.setEnabled(false);
    boards.shutdown();
    session.shutdown();
    store.close();
    store = openJobStore(join(dir,"test.sqlite"));
    start();
    boards = startBoards();
    boards.wake();
    expect(boards.state()).toEqual(boardState);
    expect(session.state().enabled).toBe(false);
    pause(true);
    await vi.advanceTimersByTimeAsync(interval);
    expect(read).toHaveBeenCalledTimes(1);
    pause(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    boards.setEnabled(false);
    session.setEnabled(true);
    await vi.advanceTimersByTimeAsync(interval);
    expect(read).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledTimes(3);
  } finally {
    boards.shutdown();
    session.shutdown();
    store.close();
    store = openJobStore(":memory:");
    start();
    rmSync(dir,{force:true,recursive:true});
  }
});

it("aborts a mid-run check when the person closes the browser without recording failure or spinning", async () => {
  let rejectCheck!: (error: Error) => void;
  check.mockImplementationOnce(
    (signal) =>
      new Promise<boolean>((_resolve, reject) => {
        rejectCheck = reject;
        signal.addEventListener("abort", () =>
          reject(new Error("Browser closed by person.")),
        );
      }),
  );
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(session.state().checking).toBe(true);

  closed.mockResolvedValue(true);
  session.notifyBrowserClosed();
  expect(check.mock.calls[0]![0].aborted).toBe(true);
  rejectCheck(new Error("Browser closed by person."));
  await vi.advanceTimersByTimeAsync(interval * 3);

  expect(session.state()).toMatchObject({
    browserClosed: true,
    checking: false,
    lastFailedAt: null,
    lastCheckedAt: null,
  });
  expect(check).toHaveBeenCalledTimes(1);

  closed.mockResolvedValue(false);
  session.wake();
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2);
  expect(session.state()).toMatchObject({
    browserClosed: false,
    lastCheckedAt: Date.now(),
  });
});

it("remembers a browser reopen while an aborted sweep is still cleaning up", async () => {
  let finish!: (value: boolean) => void;
  check.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
  session.setEnabled(true);
  await vi.advanceTimersByTimeAsync(0);
  session.notifyBrowserClosed();
  session.notifyBrowserReopened();
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(1);
  expect(check.mock.calls[0]![0].aborted).toBe(true);
  finish(false);
  await vi.advanceTimersByTimeAsync(5);
  expect(check).toHaveBeenCalledTimes(2);
  expect(session.state()).toMatchObject({
    browserClosed: false,
    checking: false,
    lastFailedAt: null,
  });
  await vi.advanceTimersByTimeAsync(interval - 10);
  expect(check).toHaveBeenCalledTimes(2);
});

it("preserves a board check's durable next_check_at and prevents reentrant overlap from onChange", async () => {
  const boardsStore = createReplyScheduleStore(store, "board");
  const read = vi.fn(() => {
    const now = Date.now();
    // Simulate a board check advancing next_check_at to a 24h signed-out cadence.
    boardsStore.finish(now, now + 4 * interval, false);
    return Promise.resolve(false);
  });
  const boards = createReplyCheckScheduler({
    store,
    source: "board",
    isBrowserClosedByPerson: closed,
    check: read,
    onChange: () => {
      // Reentrant wake from an onChange subscriber must not start a duplicate run.
      boards.wake();
    },
  });
  try {
    boards.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    const expectedNext = Date.now() + 4 * interval;
    expect(boards.state()).toMatchObject({
      nextCheckAt: expectedNext,
      lastFailedAt: Date.now(),
    });
    await vi.advanceTimersByTimeAsync(interval * 3);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(interval);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    boards.shutdown();
  }
});

it("reconciles a crashed in-progress board row on boot without burning another startup check", async () => {
  const boardsStore = createReplyScheduleStore(store, "board");
  const now = Date.now();
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Engineer",
        company: "Acme",
        location: "Remote",
        workModes: ["remote"],
        url: "https://crashed.example.test/jobs/1",
        applyUrl: null,
        sourceId: "crashed",
        sourceLabel: "Crashed Board",
        sourceJobId: "1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Engineer role",
      },
    ],
  });
  store
    .sql(
      "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Crashed Board','https://crashed.example.test/jobs',1,'browser','signed_in')",
    )
    .run();
  store
    .sql(
      "INSERT INTO tracker(job_id,status,status_source,status_at) SELECT id,'applied','apply',? FROM jobs",
    )
    .run(now - 60_000);
  boardsStore.setEnabled(true, now - 60_000);
  // Leave a stale checking_started_at as if the previous process crashed mid-board.
  boardsStore.beginBoardCheck(
    "crashed.example.test",
    "https://crashed.example.test/jobs",
    now - 30_000,
  );

  const read = vi.fn().mockResolvedValue(true);
  const boards = createReplyCheckScheduler({
    store,
    source: "board",
    isBrowserClosedByPerson: closed,
    check: read,
    onChange: notify,
  });
  try {
    boards.wake();
    await vi.advanceTimersByTimeAsync(interval - 1);
    expect(read).not.toHaveBeenCalled();
    expect(boardsStore.getBoard("crashed.example.test")).toMatchObject({
      status: "failed",
      checkingStartedAt: null,
      nextCheckAt: now + interval,
    });
    expect(boards.state().nextCheckAt).toBe(now + interval);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    boards.shutdown();
  }
});
