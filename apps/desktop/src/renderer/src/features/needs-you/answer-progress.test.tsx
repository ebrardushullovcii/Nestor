// @vitest-environment jsdom
import type { JobChange } from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AnswerProgress, type AnswerRecipient } from "./answer-progress";
import { itemDetailsRoute } from "./triage-format";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  Reflect.deleteProperty(window, "nestor");
});

const first = { id: 101, jobId: 9, title: "Designer", company: "Acme" };
const other = { id: 102, jobId: 10, title: "Analyst", company: "Acme" };

function Destination() {
  const location = useLocation();
  return (
    <output data-testid="destination">
      {location.pathname + location.search}
    </output>
  );
}
function mount(roles: AnswerRecipient[], read: ReturnType<typeof vi.fn>, compact = false) {
  let listen: ((change: JobChange) => void) | undefined;
  const stop = vi.fn();
  const run = vi.fn();
  const leave = vi.fn();
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: {
        onChange: (callback: (change: JobChange) => void) => {
          listen = callback;
          return stop;
        },
      },
      needsYou: { run },
      jobFinder: { applicationsForJobs: read },
    },
  });
  const view = render(
    <MemoryRouter>
      <Destination />
      <AnswerProgress recipients={roles} onLeave={leave} compact={compact} />
    </MemoryRouter>,
  );
  const change = (ids: number[] | null, cause: JobChange["cause"] = "application") =>
    listen?.({ ids, cause, stages: [], searchId: null });
  return { run, change, leave, stop, view };
}

it("counts only the worker attempt that actually continued an answered role", async () => {
  const third = { ...first, id: 103, jobId: 11 };
  const fourth = { ...first, id: 104, jobId: 12 };
  const read = vi.fn().mockResolvedValue([
    { ...first, attempt: 2, state: "running" },
    { ...other, attempt: 3, state: "running" },
    { ...third, attempt: 1, state: "queued" },
    { ...fourth, attempt: 1, state: "needs_you" },
  ]);
  mount(
    [
      { ...first, startedAttempt: 2 },
      { ...other, startedAttempt: 2 },
      third,
      fourth,
    ],
    read,
  );
  await screen.findByText(
    "4 applications · 1 queued · 1 resumed automatically",
  );
  expect(
    screen.getAllByText("Resumed automatically after an answer"),
  ).toHaveLength(1);
});

it("follows the same form from queued through review, even when other jobs change", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce([{ ...first, state: "queued" }])
    .mockResolvedValue([{ ...first, state: "ready", error: null }]);
  const { change, leave, stop, view } = mount([first], read);
  await screen.findByText("Queued for Apply");
  vi.useFakeTimers();
  change([other.jobId]);
  await vi.runOnlyPendingTimersAsync();
  expect(read).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 24; i++) change([first.jobId]);
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  vi.useRealTimers();
  fireEvent.click(await screen.findByText("Review application"));
  expect(read).toHaveBeenCalledTimes(2);
  expect(leave).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("destination").textContent).toBe(
    "/job-finder/applications?jobId=9",
  );
  view.unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

it("rejects a superseded read and opens the exact next step, skipping parked tasks", async () => {
  let finishRead!: (rows: unknown[]) => void;
  const older = new Promise<unknown[]>((resolve) => {
    finishRead = resolve;
  });
  const read = vi
    .fn()
    .mockReturnValueOnce(older)
    .mockResolvedValue([{ ...first, state: "needs_you" }]);
  const { change, run } = mount([first], read);
  change(null);
  const button = await screen.findByText("View next step");
  await act(async () => {
    finishRead([{ ...first, state: "submitted", submittedAt: "2026-01-01" }]);
    await older;
  });
  expect(screen.queryByText("Application submitted")).toBeNull();
  run.mockResolvedValue([{ id: 6, parkedAt: "2026-01-01" }, { id: 9 }]);
  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.getByTestId("destination").textContent).toBe(
      itemDetailsRoute(9, 101),
    ),
  );
  expect(run).toHaveBeenCalledExactlyOnceWith("application_needs", { id: 101 });
});

it("never claims submission from a replaced application, missing receipt time or uncertain result", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValueOnce([
      { ...first, id: 104, state: "submitted", submittedAt: "2026-01-01" },
      { ...other, state: "submitted", submittedAt: null },
    ])
    .mockResolvedValueOnce([
      { ...first, state: "uncertain" },
      { ...other, state: "submitted", submittedAt: "2026-01-02" },
    ]);
  const { change } = mount([first, other], read);
  fireEvent.click(await screen.findByText("Try again"));
  await screen.findByText(/no longer available/);
  expect(screen.getByText(/latest status/)).toBeTruthy();
  expect(screen.queryByText("Application submitted")).toBeNull();
  change(null);
  await screen.findByText(/Submission unconfirmed/);
  expect(screen.getAllByText("Application submitted")).toHaveLength(1);
});

it("reads all recipients in batches without one details request per answer", async () => {
  const roles = Array.from({ length: 201 }, (_, i) => ({
    ...first,
    id: i + 1,
    jobId: i + 101,
  }));
  const read = vi
    .fn()
    .mockImplementation(({ jobIds }: { jobIds: number[] }) =>
      roles
        .filter((role) => jobIds.includes(role.jobId))
        .map((role) => ({ ...role, state: "running" })),
    );
  mount(roles, read);
  // Every row is read; the list opens on the first few.
  fireEvent.click(await screen.findByRole("button", { name: "Show all 201" }));
  expect(await screen.findAllByText("Filling in application…")).toHaveLength(
    201,
  );
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith({ jobIds: [301] });
});

it("keeps an identical queue compact while the next question is open", async () => {
  const roles = [first, other];
  const read = vi.fn().mockResolvedValue(roles.map((role) => ({
    ...role, attempt: 1, state: "queued",
  })));
  mount(roles, read, true);
  await screen.findByText("2 applications · 2 queued");
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
  expect(screen.getAllByText("Queued for Apply")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(screen.queryByRole("list")).toBeNull();
});

it("leaves room for outstanding questions and still exposes every update", async () => {
  const roles = [first, other];
  const read = vi.fn().mockResolvedValue(roles.map((role) => ({
    ...role, attempt: 1, state: "submitted", submittedAt: new Date().toISOString(),
  })));
  mount(roles, read, true);
  const list = await screen.findByRole("list");
  expect(list.querySelectorAll("li")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
  expect(list.querySelectorAll("li")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(list.querySelectorAll("li")).toHaveLength(1);
});

it("shows every progress row in the page flow, never cut off in a small scroll box", async () => {
  const roles = Array.from({ length: 8 }, (_, i) => ({
    ...first,
    id: 200 + i,
    jobId: 300 + i,
    company: `Employer ${i}`,
  }));
  const read = vi
    .fn()
    .mockResolvedValue(
      roles.map((role) => ({ ...role, attempt: 1, state: "queued" })),
    );
  mount(roles, read);
  const list = await screen.findByRole("list");
  // No inner height cap or scroll box that clips rows beside empty space.
  expect(list.className).not.toMatch(/max-h|overflow/u);
  expect(list.querySelectorAll("li")).toHaveLength(6);
  fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
  expect(list.querySelectorAll("li")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(list.querySelectorAll("li")).toHaveLength(6);
});

it("says when a running application waits on or reconnects to the AI provider", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce([
      { ...first, attempt: 1, state: "running", modelWait: "waiting" },
      { ...other, attempt: 1, state: "running", modelWait: "reconnecting" },
    ])
    .mockResolvedValueOnce([
      { ...first, attempt: 1, state: "running" },
      { ...other, attempt: 1, state: "submitting", modelWait: "reconnecting" },
    ]);
  const { change } = mount([first, other], read);
  expect(await screen.findByText("Waiting for the AI provider…")).toBeTruthy();
  expect(screen.getByText("Reconnecting to the AI provider…")).toBeTruthy();
  // Model output clears it; sending keeps its own words.
  act(() => change([first.jobId, other.jobId], "application_progress"));
  expect(await screen.findByText("Filling in application…")).toBeTruthy();
  expect(screen.queryByText(/AI provider/)).toBeNull();
});
