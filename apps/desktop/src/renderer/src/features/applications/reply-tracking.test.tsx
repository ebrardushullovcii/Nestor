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
  const possibleMatches = [[
    { jobId: 18, title: "Operations", company: "Cloud Garden" },
    { jobId: 20, title: "Infrastructure", company: "Cloud Garden" },
  ]];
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
