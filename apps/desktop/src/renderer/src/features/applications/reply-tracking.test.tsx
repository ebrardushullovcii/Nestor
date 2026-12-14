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
  const rows = ["Platform", "Frontend"].map((title, index) => ({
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
    tracker: { run, replySchedule },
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
  fireEvent.click(undo);
  await waitFor(() => expect(screen.queryByText(/Frontend/)).toBeNull());
  expect(run).toHaveBeenCalledWith("undo_tracker_change", { jobId: 3, undoId: 5 });
  expect(screen.getByText(/Kept your later edits/)).toBeTruthy();
  expect(screen.getByText(/Mapletree · Platform/)).toBeTruthy();
  expect(replySchedule.mock.calls).toEqual([[]]);
});
