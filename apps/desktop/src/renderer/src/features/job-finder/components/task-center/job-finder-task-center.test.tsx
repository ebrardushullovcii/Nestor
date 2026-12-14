// @vitest-environment jsdom

import type { ActivityFeed } from "@nestor/contracts";
import { AI_ACCESS_MESSAGES } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const feed: ActivityFeed = {
  searches: [
    {
      id: "search_1",
      state: "running",
      startedAt: "2026-10-26T10:00:00.000Z",
      finishedAt: null,
      sourcesDone: 3,
      sourcesTotal: 12,
      added: 5,
      error: null,
    },
  ],
  resumes: [
    {
      jobId: 7,
      stage: "applied",
      title: "Supply Chain Analyst",
      company: "Spool",
      state: "ready",
      at: "2026-10-26T09:00:00.000Z",
      error: null,
    },
  ],
  applications: [
    {
      id: 3,
      jobId: 9,
      title: "Data Analyst",
      company: "Ledger",
      state: "submitted",
      at: "2026-10-26T08:00:00.000Z",
      error: null,
    },
  ],
  moves: [
    {
      id: 11,
      at: "2026-10-26T11:00:00.000Z",
      to: "hidden",
      from: ["found"],
      count: 1,
      title: "Platform Engineer",
      company: "Acme",
      stillThere: 1,
    },
    {
      id: 10,
      at: "2026-10-26T10:30:00.000Z",
      to: "shortlisted",
      from: ["found"],
      count: 3,
      title: "Product Analyst",
      company: "Globex",
      stillThere: 0,
    },
  ],
  running: 4,
};

let readFeed: ReturnType<typeof vi.fn>;
let runJobs: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  readFeed = vi.fn(() => Promise.resolve(feed));
  runJobs = vi.fn(() => Promise.resolve({ moveId: 11, moved: 1, counts: {} }));
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      activity: { feed: readFeed },
      jobs: {
        run: runJobs,
        onChange: vi.fn(() => vi.fn()),
        onSearchStatus: vi.fn(() => vi.fn()),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function renderTaskCenter(onNavigate = vi.fn()) {
  const { JobFinderTaskCenter } = await import("./job-finder-task-center");
  render(<JobFinderTaskCenter onNavigate={onNavigate} />);
  return onNavigate;
}

const summary = () =>
  screen.getByText("Activity", { selector: "span" }).closest("button")!;

describe("JobFinderTaskCenter", () => {
  test("shows work that can resume with the AI account as waiting", async () => {
    const { toActivityItems } = await import("./activity-items");
    const items = toActivityItems({
      ...feed,
      applications: [
        { ...feed.applications[0]!, state: "failed", error: AI_ACCESS_MESSAGES.permission },
      ],
    });
    // It waits for AI access; nothing about it is running.
    expect(items.running.find((row) => row.kind === "application")).toBeUndefined();
    expect(items.waiting.find((row) => row.kind === "application")).toMatchObject({
      status: "waiting",
      badge: "AI access paused",
      detail: "Ledger · Will retry automatically when AI access returns",
    });
  });

  test("names a running application's AI wait; sending and receipt checks keep their words", async () => {
    const { toActivityItems } = await import("./activity-items");
    const detail = (application: ActivityFeed["applications"][number]) =>
      toActivityItems({ ...feed, applications: [application] }).running.find(
        (item) => item.kind === "application",
      );
    const base = feed.applications[0]!;
    expect(
      detail({ ...base, state: "running", modelWait: "waiting" }),
    ).toMatchObject({
      status: "running",
      badge: "In progress",
      detail: "Ledger · Waiting for the AI provider",
    });
    expect(
      detail({ ...base, state: "running", modelWait: "reconnecting" }),
    ).toMatchObject({ detail: "Ledger · Reconnecting to the AI provider" });
    expect(detail({ ...base, state: "running" })).toMatchObject({
      detail: "Ledger · Filling in the form",
    });
    expect(
      detail({ ...base, state: "submitting", modelWait: "reconnecting" }),
    ).toMatchObject({ badge: "Sending", detail: "Ledger · Sending it" });
    expect(
      detail({
        ...base,
        state: "uncertain",
        receiptCheckPending: true,
        receiptCheckRunning: true,
        modelWait: "waiting",
      }),
    ).toMatchObject({
      badge: "Receipt check",
      detail: "Ledger · Checking delivery without sending again",
    });
  });

  test("explains the network wait only on queued applications", async () => {
    const { toActivityItems } = await import("./activity-items");
    const pending: ActivityFeed = {
      ...feed,
      applications: [{ ...feed.applications[0]!, state: "queued" }],
    };
    const application = (offline: boolean) => {
      const items = toActivityItems(pending, offline);
      return [...items.running, ...items.waiting].find(
        (item) => item.kind === "application",
      );
    };
    // Offline, Apply claims no queued work: it waits, it does not run.
    expect(application(true)).toMatchObject({
      status: "waiting",
      badge: "Offline",
      detail: "Ledger · Waiting for a connection",
    });
    expect(application(false)).toMatchObject({
      status: "waiting",
      badge: "Queued",
      detail: "Ledger · Waiting for a turn to apply automatically",
    });
    expect(toActivityItems(feed, true).finished).toEqual(
      toActivityItems(feed, false).finished,
    );
  });

  test("reconnecting alone does not make a pending receipt check active", async () => {
    const { toActivityItems } = await import("./activity-items");
    const checking: ActivityFeed = {
      ...feed,
      applications: [
        {
          ...feed.applications[0]!,
          state: "uncertain",
          receiptCheckPending: true,
        },
      ],
    };
    expect(toActivityItems(checking, true).waiting).toMatchObject([
      {
        badge: "Offline",
        detail: "Ledger · Will check for a receipt when you reconnect",
      },
    ]);
    expect(toActivityItems(checking).waiting).toMatchObject([
      { badge: "Receipt check queued" },
    ]);
    checking.applications[0]!.receiptCheckRunning = true;
    expect(toActivityItems(checking, true).waiting).toMatchObject([
      { badge: "Offline" },
    ]);
    expect(
      toActivityItems(checking, false).running.find(
        (item) => item.kind === "application",
      ),
    ).toMatchObject({
      badge: "Receipt check",
      detail: "Ledger · Checking delivery without sending again",
    });
  });

  test("keeps a running job separate from five queued applications", async () => {
    readFeed.mockResolvedValue({
      ...feed,
      searches: [],
      applications: Array.from({ length: 6 }, (_, id) => ({
        ...feed.applications[0]!,
        id,
        title: `Role ${id}`,
        state: id ? "queued" : "running",
      })),
      running: 1,
    });
    await renderTaskCenter();
    fireEvent.click(summary());
    const running = await screen.findByRole("region", { name: "Running now" });
    expect(summary().getAttribute("aria-label")).toBe("Activity: 1 running");
    expect(running.querySelectorAll("li")).toHaveLength(1);
    expect(running.textContent).toContain("Role 0");
    const waiting = screen.getByRole("region", { name: "Waiting" });
    expect(waiting.querySelectorAll("li")).toHaveLength(5);
    expect(waiting.textContent).toContain("Waiting · 5");
    expect(waiting.textContent).toContain("Role 5");
  });

  test("shows the total waiting beyond the preview and opens the full list", async () => {
    readFeed.mockResolvedValue({
      ...feed,
      searches: [],
      applications: [{ ...feed.applications[0]!, state: "queued" }],
      resumes: [{ ...feed.resumes[0]!, state: "queued" }],
      running: 0,
      moreQueuedApplications: 15,
      moreQueuedResumes: 4,
    });
    const navigate = await renderTaskCenter();
    fireEvent.click(summary());
    const waiting = await screen.findByRole("region", { name: "Waiting" });
    expect(waiting.textContent).toContain("Waiting · 21");
    expect(waiting.textContent).toContain("4 more in Shortlisted");
    expect(summary().getAttribute("aria-label")).toBe("Activity");
    fireEvent.click(screen.getByRole("button", { name: "See 15 more in Applications" }));
    expect(navigate).toHaveBeenCalledWith("/job-finder/applications");
  });

  test("reports a pending delivery check with no row error during provider refusal", async () => {
    readFeed.mockResolvedValue({
      ...feed,
      searches: [],
      running: 0,
      aiAccessPaused: true,
      applications: [{ ...feed.applications[0]!, state: "uncertain", receiptCheckPending: true }],
    });
    await renderTaskCenter();
    fireEvent.click(summary());
    const waiting = await screen.findByRole("region", { name: "Waiting" });
    expect(summary().getAttribute("aria-label")).toBe("Activity");
    expect(waiting.textContent).toContain("AI access paused");
    expect(waiting.textContent).toContain("Will check delivery when AI access returns, without sending again");
    expect(screen.queryByText(/Checking delivery/)).toBeNull();
    expect(screen.getByRole("region", { name: "Running now" }).textContent).toContain("Nothing is running");
  });

  test("a pause explains the queue without hiding work still underway", async () => {
    const { toActivityItems } = await import("./activity-items");
    const pending: ActivityFeed = {
      ...feed,
      searches: [],
      applications: [
        { ...feed.applications[0]!, state: "submitting" },
        { ...feed.applications[0]!, id: 4, state: "queued" },
        { ...feed.applications[0]!, id: 5, state: "uncertain", receiptCheckPending: true },
      ],
    };
    const paused = toActivityItems({ ...pending, applyPaused: true });
    expect(paused.running).toMatchObject([{ badge: "Sending" }]);
    expect(paused.waiting.map((item) => item.badge)).toEqual(["Apply paused", "Apply paused"]);
    const blocked = toActivityItems({
      ...pending,
      aiAccessPaused: true,
      searches: [{ ...feed.searches[0]!, aiAccessPaused: true }],
      resumes: [{ ...feed.resumes[0]!, state: "queued" }],
    });
    expect(blocked.running).toMatchObject([{ badge: "Sending" }]);
    expect(blocked.waiting.map((item) => item.badge)).toEqual(Array(4).fill("AI access paused"));
  });

  test("work parked until a restart waits instead of running", async () => {
    const { toActivityItems } = await import("./activity-items");
    const { NESTOR_REQUEST_REJECTED_MESSAGE } = await import(
      "@nestor/contracts"
    );
    const items = toActivityItems({
      ...feed,
      requestRejected: true,
      applications: [
        {
          ...feed.applications[0]!,
          state: "queued",
          error: NESTOR_REQUEST_REJECTED_MESSAGE,
        },
      ],
    });
    expect(items.waiting).toMatchObject([
      { kind: "application", badge: "Paused" },
    ]);
  });

  test("names a resume that uses the imported file as the original, not written", async () => {
    const { toActivityItems } = await import("./activity-items");
    const items = toActivityItems({
      ...feed,
      resumes: [{ ...feed.resumes[0]!, original: true }],
    });
    expect(items.finished.find((item) => item.kind === "resume")).toMatchObject({
      badge: "Original",
      detail: "Spool · Your imported resume, unchanged",
      tone: "neutral",
    });
  });

  test("offline, the header stops counting what waits for the connection", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    readFeed.mockResolvedValue({ ...feed, running: 3, offlineHeld: 2 });
    await renderTaskCenter();
    await waitFor(() =>
      expect(summary().getAttribute("aria-label")).toBe("Activity: 1 running"),
    );
  });

  test("offline with only held work, the header shows no running count", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    readFeed.mockResolvedValue({ ...feed, running: 1, offlineHeld: 1 });
    await renderTaskCenter();
    await waitFor(() => expect(readFeed).toHaveBeenCalled());
    await waitFor(() =>
      expect(summary().getAttribute("aria-label")).toBe("Activity"),
    );
    expect(summary().querySelector("[data-header-tool-count]")).toBeNull();
  });

  test("online, active receipt checks count as running", async () => {
    readFeed.mockResolvedValue({ ...feed, running: 3, offlineHeld: 2 });
    await renderTaskCenter();
    await waitFor(() =>
      expect(summary().getAttribute("aria-label")).toBe("Activity: 3 running"),
    );
  });

  test("lists work waiting for AI access under Waiting, not Running now", async () => {
    readFeed.mockResolvedValue({
      ...feed,
      searches: [],
      running: 0,
      applications: [
        {
          ...feed.applications[0]!,
          state: "failed",
          error: AI_ACCESS_MESSAGES.funding,
        },
      ],
    });
    await renderTaskCenter();
    fireEvent.click(summary());
    const running = await screen.findByRole(
      "region",
      { name: "Running now" },
      { timeout: 5000 },
    );
    expect(running.textContent).toContain("Nothing is running.");
    const waiting = screen.getByRole("region", { name: "Waiting" });
    expect(waiting.textContent).toContain("AI access paused");
    expect(waiting.textContent).toContain(
      "Ledger · Will retry automatically when AI access returns",
    );
    expect(summary().getAttribute("aria-label")).toBe("Activity");
  });

  test("a skip uses the recorded reason without implying an earlier application", async () => {
    const { toActivityItems } = await import("./activity-items");
    const items = toActivityItems({
      ...feed,
      applications: [{
        ...feed.applications[0]!,
        state: "skipped",
        error: "You skipped this job.",
      }],
    });
    expect(items.finished.find((item) => item.kind === "application")).toMatchObject({
      badge: "Skipped",
      detail: "Ledger · You skipped this job.",
    });
  });

  test.each([
    [1, "1"],
    [3, "3"],
    [12, "12"],
    [1234, "1,234"],
  ])(
    "puts a running count of %i after the label, never over the icon",
    async (running, shown) => {
      readFeed.mockResolvedValue({ ...feed, running });
      await renderTaskCenter();
      const button = summary();
      await waitFor(() =>
        expect(button.getAttribute("aria-label")).toBe(
          `Activity: ${running} running`,
        ),
      );
      const count = button.querySelector('[data-header-tool-count="neutral"]');
      expect(count?.textContent).toBe(shown);
      // In the button's own row after the label, as Needs you's count is, so
      // the icon box holds only the icon at any count.
      expect(count?.parentElement).toBe(button);
      expect(count?.previousElementSibling?.textContent).toBe("Activity");
      expect(button.querySelector("svg")?.parentElement?.children).toHaveLength(
        1,
      );
      expect(count?.getAttribute("aria-hidden")).toBe("true");
    },
  );

  test("draws no count when nothing is running", async () => {
    readFeed.mockResolvedValue({ ...feed, running: 0 });
    await renderTaskCenter();
    await waitFor(() => expect(readFeed).toHaveBeenCalled());
    expect(summary().getAttribute("aria-label")).toBe("Activity");
    expect(summary().querySelector("[data-header-tool-count]")).toBeNull();
  });

  test("counts everything running from the store, and lists it with what just finished", async () => {
    await renderTaskCenter();
    await waitFor(() =>
      expect(summary().getAttribute("aria-label")).toBe("Activity: 4 running"),
    );

    fireEvent.click(summary());
    // The panel is its own chunk; the first load takes a moment.
    const running = await screen.findByRole(
      "region",
      { name: "Running now" },
      { timeout: 5000 },
    );
    expect(running.textContent).toContain("Job search");
    expect(running.textContent).toContain("3 of 12 sites read · 5 new jobs");
    const finished = screen.getByRole("region", {
      name: "Finished in the last day",
    });
    expect(finished.textContent).toContain("Spool · Resume written");
    expect(finished.textContent).toContain("Ledger · Applied");
  });

  test("opens the screen that shows a piece of work and closes", async () => {
    const onNavigate = await renderTaskCenter();
    fireEvent.click(summary());
    fireEvent.click(
      await screen.findByRole("button", { name: /Data Analyst/ }),
    );
    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        "/job-finder/applications?jobId=9",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Running now" })).toBeNull(),
    );
  });

  test("clears finished work and keeps it cleared after reopening", async () => {
    await renderTaskCenter();
    fireEvent.click(summary());
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear finished" }),
    );
    expect(
      screen.queryByRole("region", { name: "Finished in the last day" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Close Activity" }));
    fireEvent.click(summary());
    await screen.findByRole("region", { name: "Running now" });
    expect(
      screen.queryByRole("region", { name: "Finished in the last day" }),
    ).toBeNull();
  });

  test("opens a written resume's job where it is now", async () => {
    const onNavigate = await renderTaskCenter();
    fireEvent.click(summary());
    fireEvent.click(
      await screen.findByRole("button", { name: /Supply Chain Analyst/ }),
    );
    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        "/job-finder/applications?jobId=7",
      ),
    );
  });

  test("says Activity could not be read, and reads it again", async () => {
    // The read at launch and the one opening Activity both fail.
    readFeed
      .mockRejectedValueOnce(new Error("database is locked"))
      .mockRejectedValueOnce(new Error("database is locked"));
    await renderTaskCenter();
    fireEvent.click(summary());
    expect(
      await screen.findByText("Activity could not be read.", undefined, {
        timeout: 3000,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading activity…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("region", { name: "Running now" }),
    ).toBeTruthy();
  });

  test("undoes one of the person's recent moves", async () => {
    await renderTaskCenter();
    fireEvent.click(summary());
    const moves = await screen.findByRole("region", {
      name: "Your recent moves",
    });
    expect(moves.textContent).toContain("Hid Platform Engineer");
    expect(moves.textContent).toContain("Shortlisted 3 jobs");
    expect(moves.textContent).toContain("Product Analyst and 2 others");
    expect(moves.textContent).toContain("Moved on since");
    const calls = readFeed.mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(runJobs).toHaveBeenCalledWith("undo_move", { moveId: 11 }),
    );
    await waitFor(() =>
      expect(readFeed.mock.calls.length).toBeGreaterThan(calls),
    );
  });

  test("says how many jobs came back and how many had moved on since", async () => {
    readFeed.mockResolvedValue({
      ...feed,
      moves: [{ ...feed.moves[1]!, id: 12, stillThere: 2 }],
    });
    runJobs.mockResolvedValue({ moveId: 12, moved: 1, counts: {} });
    const { JobFinderTaskCenter } = await import("./job-finder-task-center");
    const { ToastProvider } = await import("@renderer/components/ui/toast");
    render(
      <ToastProvider>
        <JobFinderTaskCenter onNavigate={vi.fn()} />
      </ToastProvider>,
    );
    fireEvent.click(summary());
    const moves = await screen.findByRole("region", {
      name: "Your recent moves",
    });
    expect(moves.textContent).toContain("1 job moved on since");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(await screen.findByText("Put back 1 job")).toBeTruthy();
    expect(
      screen.getByText(
        "2 jobs had moved on since. They stayed where they are.",
      ),
    ).toBeTruthy();
  });

  test("distinguishes posting exclusions, unverified reads, AI access pauses, Aggressive approval drafts, and write failures honestly in Activity", async () => {
    const { toActivityItems } = await import("./activity-items");
    const items = toActivityItems({
      searches: [],
      applications: [],
      moves: [],
      running: 0,
      resumes: [
        {
          jobId: 1,
          stage: "shortlisted",
          title: "Backend Engineer",
          company: "ClosedCo",
          state: "failed",
          at: "2026-12-13T10:00:00.000Z",
          error: "The posting is closed: Filled.",
          postingResult: { category: "closed", reason: "Filled." },
        },
        {
          jobId: 2,
          stage: "shortlisted",
          title: "Staff Engineer",
          company: "CooldownCo",
          state: "failed",
          at: "2026-12-13T10:01:00.000Z",
          error: "Employer cooldown",
          postingResult: {
            category: "person_exclusion",
            reason: "90-day cooldown active.",
            exclusionKind: "cooldown",
          },
        },
        {
          jobId: 3,
          stage: "shortlisted",
          title: "Frontend Engineer",
          company: "ShieldCo",
          state: "failed",
          at: "2026-12-13T10:02:00.000Z",
          error: "Site security check blocked access.",
          recoverableRead: true,
          failure: { stage: "verify", kind: "site_protection" },
        },
        {
          jobId: 4,
          stage: "shortlisted",
          title: "Platform Engineer",
          company: "QuotaCo",
          state: "failed",
          at: "2026-12-13T10:03:00.000Z",
          error: "Retired model.",
          failure: { stage: "write", kind: "ai_access", accessReason: "route" },
        },
        {
          jobId: 5,
          stage: "shortlisted",
          title: "Infra Engineer",
          company: "LegacyCo",
          state: "failed",
          at: "2026-12-13T10:04:00.000Z",
          error: null,
        },
        {
          jobId: 6,
          stage: "shortlisted",
          title: "Principal Engineer",
          company: "BoldCo",
          state: "ready",
          at: "2026-12-13T10:05:00.000Z",
          error: null,
          needsApproval: true,
        },
      ],
    });
    // Refused writing starts again by itself once AI access returns.
    expect(items.waiting.map((item) => item.detail)).toEqual([
      "QuotaCo · Retired model.",
    ]);

    const byCompany = Object.fromEntries(
      [...items.finished, ...items.waiting].map((item) => [item.detail.split(" · ")[0]!, item]),
    );
    expect(byCompany.ClosedCo).toMatchObject({
      status: "stopped",
      badge: "Posting closed",
      detail: "ClosedCo · Filled.",
    });
    expect(byCompany.CooldownCo).toMatchObject({
      status: "stopped",
      badge: "Employer cooldown",
      detail: "CooldownCo · 90-day cooldown active.",
    });
    expect(byCompany.ShieldCo).toMatchObject({
      status: "failed",
      badge: "Posting unverified",
      detail: "ShieldCo · Site security check blocked access.",
    });
    expect(byCompany.QuotaCo).toMatchObject({
      status: "waiting",
      badge: "AI access paused",
      tone: "warning",
      detail: "QuotaCo · Retired model.",
    });
    expect(byCompany.LegacyCo).toMatchObject({
      status: "failed",
      badge: "Writing failed",
      detail: "LegacyCo · Resume writing failed",
    });
    expect(byCompany.BoldCo).toMatchObject({
      status: "done",
      badge: "Needs approval",
      tone: "warning",
    });
  });
});
