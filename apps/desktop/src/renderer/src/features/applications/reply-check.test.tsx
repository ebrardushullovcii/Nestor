// @vitest-environment jsdom

import {
  JobListingFactsSchema,
  trackerFilterStatusValues,
  type CheckRepliesResult,
  type HomeSummary,
  type ReplyCheckState,
  type TrackedApplication,
  type TrackerPage,
  type TrackerRow,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import { HomeScreen } from "@renderer/features/home/home-screen";

import { ApplicationsScreen } from "./applications-screen";
import { formatDay } from "./tracker-format";

const EMPTY_COUNTS = Object.fromEntries(
  trackerFilterStatusValues.map((status) => [status, 0]),
) as TrackerStatusCounts;

const IDLE_REPLY_STATE: ReplyCheckState = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  checkedApplications: 0,
  updatedApplications: 0,
  addedEvents: 0,
  updatedEvents: 0,
  ambiguousCount: 0,
  undoId: null,
  availability: null,
  summary: null,
  error: null,
};

function makeRow(overrides: Partial<TrackerRow> = {}): TrackerRow {
  return {
    id: 1,
    title: "Staff Backend Engineer",
    company: "Acme Corp",
    location: "Remote",
    status: "applied",
    statusAt: "2026-12-10T10:00:00.000Z",
    appliedAt: "2026-12-10T10:00:00.000Z",
    archivedAt: null,
    work: "submitted",
    workError: null,
    resumeApprovalRequired: false,
    nextAt: null,
    nextTitle: null,
    tags: [],
    ...overrides,
  };
}

function makeApplication(
  row: TrackerRow,
  events: TrackedApplication["events"] = [],
): TrackedApplication {
  return {
    row,
    job: {
      id: row.id,
      stage: "applied",
      stageChangedAt: row.statusAt,
      stageNote: null,
      title: row.title,
      company: row.company,
      location: row.location,
      workModes: ["remote"],
      salaryText: null,
      employmentType: "Full-time",
      seniority: null,
      fitScore: 90,
      fitSummary: "Strong match",
      postedAt: "2026-12-09T10:00:00.000Z",
      foundAt: "2026-12-09T10:00:00.000Z",
      searchId: null,
      sourceLabel: "Board",
      sourceCount: 1,
      url: `https://board.example.test/jobs/${row.id}`,
      applyUrl: null,
      seenAt: "2026-12-09T10:00:00.000Z",
      summary: null,
      salary: null,
      description: "Build distributed services.",
      fit: null,
      facts: JobListingFactsSchema.parse({}),
      sightings: [],
    },
    events,
  };
}

function makeHomeSummary(overrides: Partial<HomeSummary> = {}): HomeSummary {
  return {
    jobs: { found: 0, hidden: 0, shortlisted: 0, resume: 0, applied: 2 },
    tracker: { ...EMPTY_COUNTS, applied: 2 },
    resumes: { writing: 0, toReview: 0, failed: 0 },
    readyToApply: 0,
    applyWorking: 0,
    applyWaiting: { needsYou: 0, ready: 0 },
    needsYou: {
      questions: 0,
      signIns: 0,
      signInSites: 0,
      checks: 0,
      applicationHandoffs: 0,
    },
    interviewsThisWeek: 0,
    followUpsDue: 0,
    quietApplied: 0,
    sentTotal: 2,
    upcomingTotal: 0,
    foundToday: 0,
    days: [{ day: "2026-12-14", sent: 2, replies: 0 }],
    recent: {
      applying: 0,
      not_sent: 0,
      applied: 2,
      replied: 0,
      assessment: 0,
      interview: 0,
      offer: 0,
      rejected: 0,
      withdrawn: 0,
      no_reply: 0,
    },
    upcoming: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Check replies UI on Applications and Home", () => {
  it("runs Check replies on Applications, displays mailbox attribution, handles ambiguous notice and Undo", async () => {
    const listeners = new Set<
      (change: {
        cause: string;
        stages: string[];
        ids: number[] | null;
        searchId: string | null;
      }) => void
    >();
    const emitTracker = () => {
      for (const listener of listeners) {
        listener({
          cause: "tracker",
          stages: ["applied"],
          ids: [1],
          searchId: null,
        });
      }
    };

    let row = makeRow();
    let events: TrackedApplication["events"] = [];
    let replyState: ReplyCheckState = IDLE_REPLY_STATE;

    const trackerRun = vi.fn(
      (name: string, input: Record<string, unknown>) => {
        if (name === "list_applications") {
          const page: TrackerPage = {
            rows: [row],
            nextCursor: null,
            total: 1,
            totalCapped: false,
            counts: { ...EMPTY_COUNTS, [row.status]: 1 },
            archivedCount: 0,
          };
          return Promise.resolve(page);
        }
        if (name === "get_application") {
          return Promise.resolve(makeApplication(row, events));
        }
        if (name === "list_views") return Promise.resolve({ views: [] });
        if (name === "list_tags") return Promise.resolve({ tags: [] });
        if (name === "get_reply_check_status") {
          return Promise.resolve(replyState);
        }
        if (name === "check_replies") {
          row = makeRow({
            status: "interview",
            statusSource: "mailbox",
            statusAt: "2026-12-14T12:00:04.000Z",
            statusAtPrecision: "unknown",
            nextAt: "2026-12-16T15:00:00.000Z",
            nextTitle: "Technical interview with Acme",
          });
          events = [
            {
              id: 50,
              kind: "interview",
              at: row.statusAt,
              atPrecision: "unknown",
              title: "Technical interview with Acme",
              body: "45-minute architecture discussion.",
              dueAt: "2026-12-16T15:00:00.000Z",
              doneAt: null,
              place: "Google Meet",
              source: "mailbox",
            },
          ];
          const result: CheckRepliesResult = {
            status: "completed",
            startedAt: "2026-12-14T12:00:00.000Z",
            finishedAt: "2026-12-14T12:00:04.000Z",
            checkedApplications: 1,
            updatedApplications: 1,
            addedEvents: 1,
            updatedEvents: 0,
            ambiguousCount: 1,
            undoId: 77,
            undoCount: 3,
            availability: "available",
            summary:
              "Updated 1 application. 1 email could match multiple roles and was left unchanged.",
            error: null,
            updates: [
              {
                jobId: 1,
                company: "Acme Corp",
                title: "Staff Backend Engineer",
                outcome: "interview",
                statusBefore: "applied",
                statusAfter: "interview",
                statusChanged: true,
                eventTitles: ["Technical interview with Acme"],
              },
            ],
            ambiguous: [
              {
                candidateJobIds: [1, 2],
                company: "Acme Corp",
                reason: "Email did not specify which Acme role it referred to.",
              },
            ],
          };
          replyState = result;
          emitTracker();
          return Promise.resolve(result);
        }
        if (name === "undo_tracker_change" && input.undoId === 77) {
          row = makeRow();
          events = [];
          emitTracker();
          return Promise.resolve({ changed: 3, skipped: 0 });
        }
        return Promise.resolve({});
      },
    );

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        tracker: { run: trackerRun, exportCsv: vi.fn() },
        jobs: {
          run: vi.fn(() =>
            Promise.resolve({
              found: 0,
              hidden: 0,
              shortlisted: 0,
              resume: 0,
              applied: 1,
            }),
          ),
          onChange: (
            cb: (change: {
              cause: string;
              stages: string[];
              ids: number[] | null;
              searchId: string | null;
            }) => void,
          ) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
          },
        },
        jobFinder: {
          applicationsForJobs: vi.fn(() => Promise.resolve([])),
          getApplicationDetails: vi.fn(() => Promise.resolve(null)),
          onApplicationsChange: () => () => undefined,
        },
        browser: { command: vi.fn(() => Promise.resolve({})) },
        needsYou: { run: vi.fn(() => Promise.resolve({ items: [] })) },
      },
    });

    render(
      <MemoryRouter>
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    const checkBtn = await screen.findByRole("button", {
      name: "Check replies",
    });
    fireEvent.click(checkBtn);

    await waitFor(() => {
      expect(screen.getByText("From mailbox")).toBeTruthy();
      expect(screen.getByText(/Updated from mailbox/u)).toBeTruthy();
      expect(screen.getByText(/The tracker currently shows .*The actual order may differ/)).toBeTruthy();
      // Both the list and the timeline give the recording date.
      expect(screen.getAllByText(`Recorded ${formatDay(row.statusAt)}`)).toHaveLength(2);
      expect(
        screen.getByText(/Email did not specify which Acme role/u),
      ).toBeTruthy();
    });

    const undoBtn = await screen.findByRole("button", { name: "Undo" });
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(trackerRun).toHaveBeenCalledWith("undo_tracker_change", {
        undoId: 77,
      });
      expect(screen.queryByText("From mailbox")).toBeNull();
    });
  });

  it("keeps Reply tracking open when turning on automatic checks starts a check", async () => {
    type Change = { cause: string; stages: string[]; ids: number[] | null; searchId: string | null };
    const listeners = new Set<(change: Change) => void>();
    let replyState: ReplyCheckState = {
      ...IDLE_REPLY_STATE,
      status: "completed",
      startedAt: "2026-12-14T12:00:00.000Z",
      finishedAt: "2026-12-14T12:00:04.000Z",
      checkedApplications: 2,
      ambiguousCount: 1,
      possibleMatches: [{
        id: 1, outcome: "replied", title: "Follow-up", foundAt: "2026-12-14T12:00:04.000Z",
        roles: [
          { jobId: 1, company: "Acme Corp", title: "Staff Backend Engineer" },
          { jobId: 2, company: "Acme Corp", title: "Platform Engineer" },
        ],
      }],
      availability: "available",
      summary: "1 email could match multiple roles and was left unchanged.",
    };
    const row = makeRow();
    const trackerRun = vi.fn((name: string) => {
      if (name === "list_applications") {
        const page: TrackerPage = {
          rows: [row],
          nextCursor: null,
          total: 1,
          totalCapped: false,
          counts: { ...EMPTY_COUNTS, applied: 1 },
          archivedCount: 0,
        };
        return Promise.resolve(page);
      }
      if (name === "get_application") return Promise.resolve(makeApplication(row));
      if (name === "list_views") return Promise.resolve({ views: [] });
      if (name === "list_tags") return Promise.resolve({ tags: [] });
      if (name === "list_reply_changes") return Promise.resolve([]);
      if (name === "get_reply_check_status") return Promise.resolve(replyState);
      return Promise.resolve({});
    });
    let schedule = {
      enabled: false, checking: false, paused: false, browserClosed: false,
      lastCheckedAt: null, lastFailedAt: null, nextCheckAt: null,
    };
    const replySchedule = vi.fn((input?: { enabled: boolean }) => {
      if (input) {
        // Turning the switch on starts a check right away.
        schedule = { ...schedule, enabled: input.enabled, checking: input.enabled };
        replyState = { ...replyState, status: "running", finishedAt: null };
        for (const listener of listeners) {
          listener({ cause: "tracker", stages: ["applied"], ids: null, searchId: null });
        }
      }
      return Promise.resolve(schedule);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        tracker: { run: trackerRun, exportCsv: vi.fn(), replySchedule, boardSchedule: vi.fn().mockResolvedValue({ enabled: false }) },
        jobs: {
          run: vi.fn(() => Promise.resolve({ found: 0, hidden: 0, shortlisted: 0, resume: 0, applied: 1 })),
          onChange: (cb: (change: Change) => void) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
          },
        },
        jobFinder: {
          applicationsForJobs: vi.fn(() => Promise.resolve([])),
          getApplicationDetails: vi.fn(() => Promise.resolve(null)),
          onApplicationsChange: () => () => undefined,
        },
        browser: { command: vi.fn(() => Promise.resolve({})) },
        needsYou: { run: vi.fn(() => Promise.resolve({ items: [] })) },
      },
    });

    render(
      <MemoryRouter>
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Review possible matches" }));
    const toggle = await screen.findByRole("switch", { name: "Check replies automatically" });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);

    await screen.findByText("Checking for replies…");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Review possible matches" })).toBeNull(),
    );
    expect(screen.getByRole("switch", { name: "Check replies automatically" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Acme Corp · Platform Engineer")).toBeTruthy();
  });

  it("keeps Review changes, waiting replies and Undo after a later check finds nothing new", async () => {
    type Change = { cause: string; stages: string[]; ids: number[] | null; searchId: string | null };
    const listeners = new Set<(change: Change) => void>();
    const possibleMatches: ReplyCheckState["possibleMatches"] = [{
      id: 3, outcome: "interview", title: "Interview invitation", foundAt: "2026-12-14T12:00:04.000Z",
      roles: [
        { jobId: 1, company: "G2i", title: "Staff Backend Engineer" },
        { jobId: 2, company: "G2i", title: "Platform Engineer" },
      ],
    }];
    let replyState: ReplyCheckState = {
      ...IDLE_REPLY_STATE,
      status: "completed",
      startedAt: "2026-12-14T12:00:00.000Z",
      finishedAt: "2026-12-14T12:00:04.000Z",
      checkedApplications: 2,
      updatedApplications: 1,
      ambiguousCount: 1,
      undoId: 77,
      possibleMatches,
      changesToReview: { count: 1, through: 77 },
      availability: "available",
      summary: "Updated 1 application. 1 email could match multiple roles and was left unchanged.",
    };
    const quiet: CheckRepliesResult = {
      ...replyState,
      startedAt: "2026-12-14T18:00:00.000Z",
      finishedAt: "2026-12-14T18:00:04.000Z",
      updatedApplications: 0,
      ambiguousCount: 0,
      undoId: null,
      undoCount: 0,
      summary: "No new employer replies found. 1 earlier reply still needs a role.",
      updates: [],
      ambiguous: [],
    };
    const row = makeRow();
    const trackerRun = vi.fn((name: string) => {
      if (name === "list_applications") {
        const page: TrackerPage = {
          rows: [row], nextCursor: null, total: 1, totalCapped: false,
          counts: { ...EMPTY_COUNTS, applied: 1 }, archivedCount: 0,
        };
        return Promise.resolve(page);
      }
      if (name === "get_application") return Promise.resolve(makeApplication(row));
      if (name === "list_views") return Promise.resolve({ views: [] });
      if (name === "list_tags") return Promise.resolve({ tags: [] });
      if (name === "list_reply_changes") {
        return Promise.resolve([{
          undoId: 77, jobId: 1, company: "Acme Corp", title: "Staff Backend Engineer", automatic: false,
          source: "mailbox", statusBefore: "applied", statusAfter: "rejected", outcome: "rejected",
          at: "2026-12-14T12:00:04.000Z",
        }]);
      }
      if (name === "get_reply_check_status") return Promise.resolve(replyState);
      if (name === "check_replies") {
        replyState = quiet;
        return Promise.resolve(quiet);
      }
      return Promise.resolve({});
    });
    const schedule = { enabled: false, checking: false, paused: false, browserClosed: false,
      lastCheckedAt: null, lastFailedAt: null, nextCheckAt: null };
    const replySchedule = vi.fn((choice?: { reviewedThrough?: number }) => {
      if (choice?.reviewedThrough) {
        replyState = { ...replyState, changesToReview: undefined };
        for (const listener of listeners) listener({ cause: "tracker", stages: ["applied"], ids: null, searchId: null });
      }
      return Promise.resolve(schedule);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        tracker: { run: trackerRun, exportCsv: vi.fn(), replySchedule, boardSchedule: vi.fn().mockResolvedValue({ enabled: false }) },
        jobs: {
          run: vi.fn(() => Promise.resolve({ found: 0, hidden: 0, shortlisted: 0, resume: 0, applied: 1 })),
          onChange: (cb: (change: Change) => void) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
          },
        },
        jobFinder: {
          applicationsForJobs: vi.fn(() => Promise.resolve([])),
          getApplicationDetails: vi.fn(() => Promise.resolve(null)),
          onApplicationsChange: () => () => undefined,
        },
        browser: { command: vi.fn(() => Promise.resolve({})) },
        needsYou: { run: vi.fn(() => Promise.resolve({ items: [] })) },
      },
    });

    render(
      <MemoryRouter>
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Review changes" });
    fireEvent.click(screen.getByRole("button", { name: "Check replies" }));
    await screen.findByText(
      "No new employer replies found. 1 earlier reply still needs a role. 1 earlier update from email to review.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await screen.findByRole("button", { name: "Assign reply, Interview invitation to G2i, Platform Engineer" });
    expect(screen.getByRole("button", { name: "Undo Applied → Rejected for Acme Corp, Staff Backend Engineer" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Dismiss reply check notice" }));
    expect(replySchedule).toHaveBeenCalledWith({ reviewedThrough: 77 });
    await waitFor(() => expect(screen.queryByText(/earlier update from email/)).toBeNull());
  });

  it("shows Check replies on Home when sent applications exist and surfaces signed-out mailbox notice", async () => {
    const openBrowser = vi.fn(() => Promise.resolve({}));
    const trackerRun = vi.fn((name: string) => {
      if (name === "get_reply_check_status") {
        return Promise.resolve(IDLE_REPLY_STATE);
      }
      if (name === "check_replies") {
        const result: CheckRepliesResult = {
          status: "unavailable",
          startedAt: "2026-12-14T12:00:00.000Z",
          finishedAt: "2026-12-14T12:00:02.000Z",
          checkedApplications: 2,
          updatedApplications: 0,
          addedEvents: 0,
          updatedEvents: 0,
          ambiguousCount: 0,
          undoId: null,
          undoCount: 0,
          availability: "signed_out",
          summary:
            "Your mailbox is signed out in Nestor's browser. Sign in under Browser, then check replies again.",
          error: null,
          updates: [],
          ambiguous: [],
        };
        return Promise.resolve(result);
      }
      return Promise.resolve({});
    });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        home: { summary: vi.fn(() => Promise.resolve(makeHomeSummary())) },
        tracker: { run: trackerRun, exportCsv: vi.fn() },
        jobs: {
          run: vi.fn(() =>
            Promise.resolve({
              search: null,
              parked: null,
              fitRunning: false,
              fitChecking: 0,
              fitWaitingOnApply: false,
            }),
          ),
          onChange: () => () => undefined,
        },
        needsYou: {
          run: vi.fn(() => Promise.resolve({ items: [] })),
        },
        ai: {
          getSettings: vi.fn(() => Promise.resolve({ ready: true })),
        },
        browser: { command: openBrowser },
        launchContext: vi.fn(() =>
          Promise.resolve({
            profileSetupState: { status: "completed" },
          }),
        ),
        firstScreenShown: vi.fn(),
      },
    });

    render(
      <MemoryRouter>
        <ToastProvider>
          <HomeScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    const checkBtn = await screen.findByRole("button", {
      name: "Check replies",
    });
    fireEvent.click(checkBtn);

    const openBtn = await screen.findByRole("button", { name: "Open Browser" });
    fireEvent.click(openBtn);
    expect(openBrowser).toHaveBeenCalledWith({ type: "open" });
  });
});
