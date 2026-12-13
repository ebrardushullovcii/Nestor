// @vitest-environment jsdom

import {
  JobListingFactsSchema,
  trackerFilterStatusValues,
  type TrackedApplication,
  type TrackerPage,
  type TrackerRow,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { ApplicationsScreen } from "./applications-screen";

const EMPTY_COUNTS = Object.fromEntries(
  trackerFilterStatusValues.map((status) => [status, 0]),
) as TrackerStatusCounts;

function makeRow(id: number): TrackerRow {
  return {
    id,
    title: `Engineer ${id}`,
    company: `Company ${id}`,
    location: "Remote",
    status: "applied",
    statusAt: "2026-12-01T10:00:00.000Z",
    appliedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
    work: "submitted",
    workError: null,
    resumeApprovalRequired: false,
    nextAt: null,
    nextTitle: null,
    tags: [],
  };
}

function makeApplication(row: TrackerRow): TrackedApplication {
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
      fitScore: 88,
      fitSummary: "Strong match",
      postedAt: "2026-11-28T10:00:00.000Z",
      foundAt: "2026-11-29T10:00:00.000Z",
      searchId: null,
      sourceLabel: "Board",
      sourceCount: 1,
      url: `https://board.example.test/jobs/${row.id}`,
      applyUrl: null,
      seenAt: "2026-11-29T10:00:00.000Z",
      summary: null,
      salary: null,
      description: "Build great software.",
      fit: null,
      facts: JobListingFactsSchema.parse({}),
      sightings: [
        {
          sourceId: "board",
          sourceLabel: "Board",
          url: `https://board.example.test/jobs/${row.id}`,
          applyUrl: null,
          seenAt: "2026-11-29T10:00:00.000Z",
        },
      ],
    },
    events: [],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ApplicationsScreen cold visit path", () => {
  it("prioritizes primary list + first application detail before secondary side queries and never flashes EmptyPane", async () => {
    const rows = [makeRow(101), makeRow(102)];
    const page: TrackerPage = {
      rows,
      nextCursor: null,
      total: rows.length,
      totalCapped: false,
      counts: { ...EMPTY_COUNTS, applied: rows.length },
      archivedCount: 0,
    };

    const calls: string[] = [];
    let resolveList!: (value: TrackerPage) => void;
    let resolveDetail!: (value: TrackedApplication) => void;
    const listPromise = new Promise<TrackerPage>((resolve) => {
      resolveList = resolve;
    });
    const detailPromise = new Promise<TrackedApplication>((resolve) => {
      resolveDetail = resolve;
    });

    Object.assign(window, {
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
      nestor: {
        tracker: {
          run: vi.fn((command: string, input: Record<string, unknown>) => {
            const label =
              command === "list_applications" && input?.due === true
                ? "list_applications:due"
                : command;
            calls.push(label);
            if (command === "list_applications" && input?.due === true) {
              return Promise.resolve({
                rows: [],
                nextCursor: null,
                total: 0,
                totalCapped: false,
                counts: EMPTY_COUNTS,
                archivedCount: 0,
              });
            }
            if (command === "list_applications") return listPromise;
            if (command === "get_application") return detailPromise;
            if (command === "list_views") return Promise.resolve({ views: [] });
            if (command === "list_tags") return Promise.resolve({ tags: [] });
            return Promise.resolve(null);
          }),
          exportCsv: vi.fn(),
        },
        jobs: {
          run: vi.fn(() => Promise.resolve(null)),
          onChange: vi.fn(() => () => {}),
        },
        jobFinder: {
          applicationsForJobs: vi.fn(() => Promise.resolve([])),
          getApplicationDetails: vi.fn(() => Promise.resolve(null)),
          onApplicationsChange: vi.fn(() => () => {}),
        },
      },
    });

    render(
      <MemoryRouter initialEntries={["/job-finder/applications"]}>
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    // While the primary list read is in flight, secondary chrome queries have
    // not queued ahead of it and first-read skeletons are shown.
    expect(calls).toEqual(["list_applications"]);
    expect(document.querySelector("[data-empty-pane]")).toBeNull();

    // Resolving the first list page commits row 101 active immediately in the
    // same render (no intermediate EmptyPane) and requests get_application
    // before secondary side queries.
    resolveList(page);
    await waitFor(() => {
      expect(calls).toContain("get_application");
    });

    expect(document.querySelector("[data-empty-pane]")).toBeNull();
    expect(calls.indexOf("get_application")).toBeLessThan(
      calls.indexOf("list_views"),
    );
    expect(calls.indexOf("get_application")).toBeLessThan(
      calls.indexOf("list_tags"),
    );
    expect(calls.indexOf("get_application")).toBeLessThan(
      calls.indexOf("list_applications:due"),
    );

    resolveDetail(makeApplication(rows[0]!));
    await waitFor(() => {
      const detail = document.querySelector('[data-job-detail-id="101"]');
      expect(detail).not.toBeNull();
      expect(detail?.getAttribute("aria-busy")).toBeNull();
    });
    expect(screen.getByRole("heading", { name: "Engineer 101" })).toBeTruthy();
  });
});
