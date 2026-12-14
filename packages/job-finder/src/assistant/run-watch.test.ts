import { ApplicationDetailsSchema } from "@nestor/contracts";
import { expect, it, vi } from "vitest";
import type { AssistantHostPorts } from "./ports";
import { readRunStatus } from "./run-watch";

it("follows an exact application through a human handoff, resumed filling and submission", async () => {
  const application = {
    id: 7,
    jobId: 3,
    title: "Designer",
    company: "Synthetic",
    location: "Remote",
    state: "needs_you",
    receiptCheckPending: false,
    attempt: 2,
    mode: "confirm_before_submit",
    queuedAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    submittedAt: null,
    error: null,
  };
  const details = () =>
    ApplicationDetailsSchema.parse({
      application,
      summary: null,
      detail: null,
      reviewCard: null,
      receipt: null,
      resumeFileName: null,
    });
  const readCommand = vi.fn((name: string) =>
    Promise.resolve(name === "application_needs" ? [] : details()),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  const run = { kind: "apply_run" as const, id: "7", jobIds: ["3"] };
  expect(await readRunStatus(ports, run)).toMatchObject({
    done: true,
    pendingHandoffKey: "7:2:",
  });
  application.state = "running";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  application.state = "submitting";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  application.state = "submitted";
  expect(await readRunStatus(ports, run)).toMatchObject({ done: true });
  expect(readCommand).toHaveBeenCalledWith("get_application_details", {
    id: 7,
  });
  application.state = "uncertain";
  application.receiptCheckPending = true;
  const pending = await readRunStatus(ports, run);
  expect(pending.done).toBe(false);
  expect(pending.summary).toContain("receipt");
  expect(pending.details).not.toHaveProperty("recovery");
  application.receiptCheckPending = false;
  expect((await readRunStatus(ports, run)).done).toBe(true);
  expect((await readRunStatus(ports, run)).summary).toContain(
    "do not send again",
  );
});

it("reads search progress from the search command", async () => {
  const readCommand = vi.fn(() =>
    Promise.resolve({
      search: { id: "search", state: "running" },
      sources: [],
      progress: null,
      sourceRevision: 0,
    }),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  expect(
    await readRunStatus(ports, { kind: "discovery", id: "search", jobIds: [] }),
  ).toMatchObject({ done: false });
  expect(readCommand).toHaveBeenCalledWith("search_status", {});
});

it("keeps a check the person asked for unfinished until Apply claims that page", async () => {
  const application = {
    id: 7,
    jobId: 3,
    title: "Designer",
    company: "Synthetic",
    location: "Remote",
    state: "needs_you",
    attempt: 2,
    mode: "confirm_before_submit",
    queuedAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    submittedAt: null,
    error: null,
  };
  const details = () =>
    ApplicationDetailsSchema.parse({
      application,
      summary: null,
      detail: null,
      reviewCard: null,
      receipt: null,
      resumeFileName: null,
    });
  // The sign-in step is shared with application 8, whose own check is the
  // pending one once application 7 has been read again.
  let pending = [7];
  const readCommand = vi.fn((name: string) =>
    Promise.resolve(
      name === "application_needs"
        ? [{ id: 11, kind: "sign_in", prompt: "Sign in" }]
        : name === "get_need"
          ? {
              applications: [7, 8].map((id) => ({
                id,
                state: "needs_you",
                ...(pending.includes(id) ? { checkPending: true } : {}),
              })),
            }
          : details(),
    ),
  );
  const ports = { readCommand } as unknown as AssistantHostPorts;
  const run = { kind: "apply_run" as const, id: "7", jobIds: ["3"] };
  // However long Apply takes to claim it, the wait is not a result.
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  expect(readCommand).toHaveBeenCalledWith("get_need", { id: 11 });
  application.state = "running";
  application.attempt = 3;
  pending = [8];
  expect(await readRunStatus(ports, run)).toMatchObject({ done: false });
  // Apply read the page and the step is still there: that is the result.
  application.state = "needs_you";
  expect(await readRunStatus(ports, run)).toMatchObject({
    done: true,
    summary: "Designer at Synthetic: waiting on the person. Sign in",
    pendingHandoffKey: "7:3:11",
  });
});

it("follows the search and the picked applications the chat started, so their results come back unasked", async () => {
  const { followApplications, followStartedSearch } =
    await import("./run-watch");
  const watchRun = vi.fn(() => Promise.resolve());
  const session = { watchRun };
  const running = {
    search: {
      id: "search_1",
      state: "running",
      sourcesTotal: 2,
    },
  } as unknown as Parameters<typeof followStartedSearch>[0];
  const started = await followStartedSearch(running, session, "The search");
  expect(watchRun).toHaveBeenCalledWith(
    { kind: "discovery", id: "search_1", jobIds: [] },
    "The search (2 sites)",
  );
  expect(started.summary).toContain("continues with its results when it ends");
  expect(started.summary).toContain("finish this turn");
  expect(started.summary).toContain("search_status");
  watchRun.mockClear();
  const idle = await followStartedSearch(
    { search: null, parked: null } as unknown as Parameters<
      typeof followStartedSearch
    >[0],
    session,
    "The search",
  );
  expect(watchRun).not.toHaveBeenCalled();
  expect(idle.summary).toBe("No search is running.");

  const row = (id: number, state: string, receiptCheckPending = false) =>
    ({
      id,
      jobId: id + 10,
      receiptCheckPending,
      title: "Role",
      company: "Quayside",
      state,
    }) as never;
  expect(
    await followApplications(
      [row(1, "queued"), row(2, "submitted"), row(3, "running"), row(4, "uncertain", true), row(5, "uncertain")],
      session,
      "The application the person asked for",
      { follow: true },
    ),
  ).toEqual([1, 3, 4]);
  expect(watchRun).toHaveBeenCalledWith(
    { kind: "apply_run", id: "1", jobIds: ["11"] },
    "The application the person asked for",
    { follow: true },
  );
  expect(watchRun).toHaveBeenCalledTimes(3);
});
