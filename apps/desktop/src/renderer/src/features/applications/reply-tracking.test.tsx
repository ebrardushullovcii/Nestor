// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReplyTracking } from "./reply-tracking";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps schedule settings and job-level Undo available after the latest check had no changes", async () => {
  const replySchedule = vi.fn().mockResolvedValue({ enabled: false });
  const boardSchedule = vi.fn((input?: {enabled: boolean}) => Promise.resolve({
    enabled: input?.enabled ?? false, checking: Boolean(input?.enabled),
    boardSummary: "board.example · 2 matched, 1 change",
  }));
  const rows = ["Platform", "Frontend"].map((title, index) => ({
    source: index === 1 ? "board" : "mailbox",
    jobId: index + 2, undoId: 5, company: "Mapletree", title, automatic: true,
    statusBefore: "applied", statusAfter: "interview", outcome: "interview",
    at: "2026-12-14T11:30:00Z",
  }));
  const run = vi.fn((name: string, input: { jobId?: number }) => {
    if (name === "list_reply_changes") return Promise.resolve(rows.slice());
    if (name !== "undo_tracker_change") throw new Error("Unexpected call");
    const index = rows.findIndex((r) => r.jobId === input.jobId);
    expect(index).toBe(1);
    rows.splice(index, 1);
    return Promise.resolve({ changed: 1, skipped: 1 });
  });
  vi.stubGlobal("nestor", {
    tracker: { run, replySchedule, boardSchedule },
    jobs: { onChange: () => () => {} },
  });
  const possibleMatches = [{
    id: 1, outcome: null, title: null, foundAt: "2026-12-14T11:30:00Z",
    roles: [
      { jobId: 18, title: "Operations", company: "Cloud Garden" },
      { jobId: 20, title: "Infrastructure", company: "Cloud Garden" },
    ],
  }];
  render(<ReplyTracking adjacent={true} updates={0} possibleMatches={possibleMatches} />);
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Reply tracking/ }));
  const undo = await screen.findByRole("button", { name: /Undo .*Frontend/ });
  expect(screen.getByText("Cloud Garden · Operations")).toBeTruthy();
  expect(screen.getByText("Cloud Garden · Infrastructure")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Undo .*Cloud Garden/ })).toBeNull();
  expect(screen.getAllByText(/Applied → Interview/)).toHaveLength(2);
  const boards = screen.getByRole("switch", { name: "Check job boards automatically" });
  expect(screen.getByText(/Job board · Automatic check/)).toBeTruthy();
  fireEvent.click(boards);
  await screen.findByText("Checking job boards…");
  expect(screen.getByText(/2 matched/)).toBeTruthy();
  expect(screen.getByText(/before any changes were undone/)).toBeTruthy();
  expect(boardSchedule.mock.calls).toEqual([[], [{ enabled: true }]]);
  expect(boards.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", {name: "Check replies automatically"}).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(undo);
  await waitFor(() => expect(screen.queryByRole("button", { name: /Undo .*Frontend/ })).toBeNull());
  expect(screen.getByText(/Undid the update for Mapletree · Frontend\./)).toBeTruthy();
  expect(run).toHaveBeenCalledWith("undo_tracker_change", { jobId: 3, undoId: 5 });
  expect(screen.getByText(/Kept later changes/)).toBeTruthy();
  expect(screen.getByText(/Mapletree · Platform/)).toBeTruthy();
  expect(replySchedule.mock.calls).toEqual([[]]);
});

it("opens the board update list and dismisses only the changes the person saw", async () => {
  const { BoardCheckNotice } = await import("./board-check-notice");
  const boardSchedule = vi.fn()
    .mockResolvedValueOnce({boardChanges:{count:2,through:42}})
    .mockResolvedValueOnce({boardChanges:{count:1,through:43}})
    .mockResolvedValueOnce({boardChanges:{count:0,through:0}});
  const onReview = vi.fn();
  vi.stubGlobal("nestor", {
    tracker: {boardSchedule},
    jobs: {onChange: () => () => {}},
  });
  render(<BoardCheckNotice onReview={onReview} />);
  fireEvent.click(await screen.findByRole("button", {name: "Review board changes"}));
  expect(onReview).toHaveBeenCalledOnce();
  const dismiss = screen.getByRole("button",{name:"Dismiss job board updates"});
  fireEvent.click(dismiss);
  expect(boardSchedule).toHaveBeenLastCalledWith({reviewedThrough:42});
  await screen.findByText("1 new update from job boards");
  fireEvent.click(dismiss);
  expect(boardSchedule).toHaveBeenLastCalledWith({reviewedThrough:43});
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("opens directly on the updates the notice promised and links each role to its application", async () => {
  const changes = ["board", "mailbox"].map((source, i) => ({
    source, jobId: 20 + i, undoId: 6 + i, company: "Meadow", title: i ? "Systems" : "Design",
    statusBefore: "applied", statusAfter: "rejected", outcome: "rejected",
    automatic: true, at: "2026-12-15T12:00:00Z",
  }));
  const onView = vi.fn();
  const schedule = vi.fn().mockResolvedValue({ enabled: false });
  vi.stubGlobal("nestor", {
    tracker: {
      run: vi.fn().mockResolvedValue(changes),
      replySchedule: schedule,
      boardSchedule: schedule,
    },
    jobs: { onChange: () => () => {} },
  });
  render(<ReplyTracking adjacent open reviewSource="board" updates={2} onView={onView} />);
  const role = await screen.findByRole("button", {name: "Open application for Meadow, Design"});
  expect(screen.queryByText("Meadow · Systems")).toBeNull();
  const emailSwitch = screen.getByRole("switch", {name: "Check replies automatically"});
  expect(role.compareDocumentPosition(emailSwitch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(role);
  expect(onView).toHaveBeenCalledWith(20);
  fireEvent.click(screen.getByRole("button", {name: "Email"}));
  expect(screen.queryByText("Meadow · Design")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name: "Open application for Meadow, Systems"}));
  expect(onView).toHaveBeenLastCalledWith(21);
  fireEvent.click(screen.getByRole("button", {name: "All"}));
  expect(screen.getAllByRole("button", {name: /^Undo /})).toHaveLength(2);
});

it("keeps the selected source empty after its last Undo and describes the current status", async () => {
  const change = {
    jobId: 1, title: "Engineer", company: "Meadow", automatic: true,
    statusBefore: "applied", at: "2026-12-15T12:00:00Z",
    currentStatus: "interview", currentStatusSource: "mailbox",
  };
  const rows = [
    { ...change, undoId: 8, source: "board", statusAfter: "rejected", outcome: "rejected" },
    { ...change, undoId: 9, statusAfter: "interview", outcome: "interview" },
  ];
  const run = vi.fn((name: string, input: { undoId?: number }) => {
    if (name === "list_reply_changes") return Promise.resolve(rows.slice());
    if (name !== "undo_tracker_change") throw new Error("Unexpected call");
    expect(input.undoId).toBe(8);
    rows.shift();
    return Promise.resolve({ changed: 1, skipped: 1 });
  });
  const schedule = vi.fn().mockResolvedValue({ enabled: false });
  vi.stubGlobal("nestor", {
    tracker: { run, replySchedule: schedule, boardSchedule: schedule },
    jobs: { onChange: () => () => {} },
  });
  render(<ReplyTracking adjacent open updates={2} />);
  await screen.findByText("Applied → Interview");
  expect(screen.getAllByText(/Tracker now shows/)).toHaveLength(1);
  const boards = screen.getByRole("button", { name: "Job boards" });
  fireEvent.click(boards);
  const undo = screen.getByRole("button", {
    name: "Undo Applied → Rejected for Meadow, Engineer",
    description: "Tracker now shows Interview (email)",
  });
  fireEvent.click(undo);
  await screen.findByText("No job board changes to undo.");
  expect(boards.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: /^Undo / })).toBeNull();
  expect(screen.getByText(/Kept later changes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Email" }));
  expect(screen.getByRole("button", { name: /Undo Applied → Interview/ })).toBeTruthy();
  expect(screen.queryByText(/Tracker now shows/)).toBeNull();
});

it("starts both settings reads alongside review and reveals them on history failure", async () => {
  let fail!: (error: Error) => void;
  const history = new Promise((_, reject) => { fail = reject; });
  const run = vi.fn().mockReturnValueOnce(history).mockResolvedValue([]);
  const schedule = vi.fn().mockResolvedValue({ enabled: true, paused: true });
  vi.stubGlobal("nestor", {
    tracker: { run, replySchedule: schedule, boardSchedule: schedule },
    jobs: { onChange: () => () => {} },
  });
  render(<ReplyTracking adjacent open reviewSource="board" updates={1} />);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByText("Loading changes…");
  expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(2);
  expect(screen.getAllByText(/resume work on Home/)).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Email" }));
  fail(new Error("unavailable"));
  await screen.findByRole("alert");
  expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(2);
  expect(screen.queryByText(/No email changes/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("No email changes to undo.");
  expect(schedule).toHaveBeenCalledTimes(2);
});

it("explains how to resume a signed-out mailbox without attributing that failure to a board", async () => {
  const failed = {
    enabled: true, checking: false, paused: false, browserClosed: false,
    lastFailedAt: Date.now(), nextCheckAt: Date.now() + 21600000, lastCheckedAt: null,
  };
  const schedule = vi.fn().mockResolvedValue(failed);
  vi.stubGlobal("nestor", {
    tracker: { run: vi.fn().mockResolvedValue([]), replySchedule: schedule, boardSchedule: schedule },
    jobs: { onChange: () => () => undefined },
  });
  const ui = render(<ReplyTracking adjacent open updates={0} mailboxAvailability="signed_out" />);
  await screen.findByText(/Your mailbox was signed out.*Sign in under Browser.*Check replies.*Next check/);
  expect(screen.getByText(/Some boards couldn’t be checked.*See Board results/)).toBeTruthy();
  ui.rerender(<ReplyTracking adjacent open updates={0} mailboxAvailability="ai_unavailable" />);
  expect(screen.queryByText(/Your mailbox was signed out/)).toBeNull();
  expect(screen.getByText(/Check your AI connection in Settings/)).toBeTruthy();
});

it("assigns a reply to one of its roles or dismisses it from Review changes, with the assigned update undoable", async () => {
  type Change = { cause: string };
  const listeners = new Set<(change: Change) => void>();
  const notify = () => { for (const listener of listeners) listener({ cause: "tracker" }); };
  const rows: object[] = [];
  const run = vi.fn((name: string, input: { id?: number; jobId?: number | null; undoId?: number }) => {
    if (name === "list_reply_changes") return Promise.resolve(rows.slice());
    if (name === "resolve_possible_match" && input.jobId === 31) {
      rows.push({
        undoId: 12, jobId: 31, company: "G2i", title: "Frontend", automatic: false, source: "mailbox",
        statusBefore: "applied", statusAfter: "interview", outcome: "interview", at: "2026-12-15T12:00:00Z",
      });
      notify();
      return Promise.resolve({
        resolved: true, undoId: 12, undoCount: 3,
        update: { jobId: 31, company: "G2i", title: "Frontend", outcome: "interview",
          statusBefore: "applied", statusAfter: "interview", statusChanged: true, eventTitles: [] },
      });
    }
    if (name === "resolve_possible_match" && input.jobId === null) {
      notify();
      return Promise.resolve({ resolved: true, update: null, undoId: null, undoCount: 0 });
    }
    if (name === "undo_tracker_change") {
      expect(input).toEqual({ undoId: 12, jobId: 31 });
      rows.splice(0);
      return Promise.resolve({ changed: 3, skipped: 0 });
    }
    throw new Error(`Unexpected call ${name}`);
  });
  const schedule = vi.fn().mockResolvedValue({ enabled: false });
  vi.stubGlobal("nestor", {
    tracker: { run, replySchedule: schedule, boardSchedule: schedule },
    jobs: { onChange: (cb: (change: Change) => void) => { listeners.add(cb); return () => listeners.delete(cb); } },
  });
  const roles = [
    { jobId: 30, title: "Backend", company: "G2i" },
    { jobId: 31, title: "Frontend", company: "G2i" },
  ];
  const possibleMatches = [
    { id: 4, outcome: "interview" as const, title: "Interview invitation", foundAt: "2026-12-15T11:00:00Z", roles },
    { id: 5, outcome: "rejected" as const, title: null, foundAt: "2026-12-15T11:00:00Z", roles },
  ];
  const ui = render(<ReplyTracking review adjacent={false} open updates={0} possibleMatches={possibleMatches} />);
  await screen.findByText("Replies that could match more than one role");
  expect(screen.getByText("Reply 1 · Interview invitation")).toBeTruthy();
  expect(screen.getByText("Reply 2 · Rejection")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Assign / })).toHaveLength(4);

  fireEvent.click(screen.getByRole("button", { name: "Assign reply 1, Interview invitation to G2i, Frontend" }));
  await screen.findByText(/Recorded the reply on G2i · Frontend\. You can undo it/);
  expect(run).toHaveBeenCalledWith("resolve_possible_match", { id: 4, jobId: 31 });
  // It leaves the list at once; the other reply stays.
  expect(screen.queryByText(/Interview invitation/)).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Assign / })).toHaveLength(2);
  const undo = await screen.findByRole("button", { name: "Undo Applied → Interview for G2i, Frontend" });

  expect(screen.getByText("Reply · Rejection")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss reply, Rejection" }));
  await screen.findByText(/Dismissed the reply\. Later checks won’t list it again\./);
  expect(run).toHaveBeenCalledWith("resolve_possible_match", { id: 5, jobId: null });
  expect(screen.queryByText("Replies that could match more than one role")).toBeNull();
  // The status read that follows no longer lists either reply.
  ui.rerender(<ReplyTracking review adjacent={false} open updates={1} possibleMatches={undefined} />);

  fireEvent.click(undo);
  await screen.findByText(/Undid the update for G2i · Frontend\./);
  expect(screen.queryByRole("button", { name: /^Undo / })).toBeNull();
});

it("offers only Dismiss for a reply kept before Nestor stored what it said, and reports a failed assignment", async () => {
  const run = vi.fn((name: string) => {
    if (name === "list_reply_changes") return Promise.resolve([]);
    return Promise.reject(new Error("Error invoking remote method"));
  });
  const schedule = vi.fn().mockResolvedValue({ enabled: false });
  vi.stubGlobal("nestor", {
    tracker: { run, replySchedule: schedule, boardSchedule: schedule },
    jobs: { onChange: () => () => {} },
  });
  const roles = [
    { jobId: 40, title: "Platform", company: "Enode" },
    { jobId: 41, title: "Data", company: "Enode" },
  ];
  render(<ReplyTracking review adjacent={false} open updates={0} possibleMatches={[
    { id: 0, outcome: null, title: null, foundAt: "2026-12-14T11:00:00Z", roles },
    { id: 7, outcome: "replied", title: "Follow-up questions", foundAt: "2026-12-14T11:00:00Z", roles },
  ]} />);
  await screen.findByText(/Found before Nestor kept what replies said/);
  expect(screen.queryAllByRole("button", { name: /^Assign reply 1/ })).toHaveLength(0);
  expect(screen.getAllByRole("button", { name: /^Assign reply 2/ })).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Assign reply 2, Follow-up questions to Enode, Data" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Couldn’t assign that reply.");
  // A failed attempt keeps the reply listed to try again.
  expect(screen.getAllByRole("button", { name: /^Assign reply 2/ })).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Dismiss reply 1" })).toBeTruthy();
});
