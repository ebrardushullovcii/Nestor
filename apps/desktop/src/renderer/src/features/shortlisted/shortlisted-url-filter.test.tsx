// @vitest-environment jsdom

import {
  ResumeDraftSchema,
  type FoundJob,
  type JobListQueryInput,
} from "@nestor/contracts";
import {
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";
import { ShortlistedScreen } from "./shortlisted-screen";

let store: JobStore;
let ids: number[];

function job(n: number): FoundJob {
  return {
    title: `Role ${n}`,
    company: `FilterCo ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/filter/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

beforeEach(() => {
  store = openJobStore(":memory:");
  ids = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4, 5].map(job),
  }).ids;
  store.setStage(ids, "shortlisted");
  const resumes = createResumeStore(store);
  const [aggId, writeFailId, unverifiedId, closedId, placeId] = ids as [
    number,
    number,
    number,
    number,
    number,
  ];

  const lAgg = resumes.startWritingLease(aggId, "aggressive")!;
  resumes.finishWriting(
    aggId,
    ResumeDraftSchema.parse({
      id: "draft-agg",
      jobId: String(aggId),
      status: "draft",
      templateId: "classic_ats",
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-13T10:00:00.000Z",
    }),
    lAgg,
  );

  const lFail = resumes.startWritingLease(writeFailId, "tailored")!;
  resumes.failWriting(writeFailId, "Malformed JSON", lFail, {
    failure: { stage: "write", kind: "generation", verifiedListing: true },
  });

  const lUnv = resumes.startWritingLease(unverifiedId, "tailored")!;
  resumes.failWriting(unverifiedId, "Security check blocked", lUnv, {
    recoverableRead: true,
    failure: { stage: "verify", kind: "site_protection" },
  });

  const lClosed = resumes.startWritingLease(closedId, "tailored")!;
  resumes.failWriting(closedId, "The posting is closed: Filled.", lClosed, {
    postingResult: { category: "closed", reason: "Filled." },
  });

  const lPlace = resumes.startWritingLease(placeId, "tailored")!;
  resumes.failWriting(placeId, "Region restricted: US only.", lPlace, {
    postingResult: { category: "place", reason: "US only." },
  });

  const reads = createResumeCommandReads(store, () => []);
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        run: (name: string, input?: Record<string, unknown>) => {
          if (name === "stage_counts") return Promise.resolve(store.stageCounts());
          if (name === "count_jobs")
            return Promise.resolve({
              total: store.countJobs(
                input as Parameters<JobStore["countJobs"]>[0],
              ),
            });
          return Promise.resolve(null);
        },
      },
      resumes: {
        run: (name: string, input: JobListQueryInput & { jobId: number }) => {
          if (name === "list_shortlisted")
            return Promise.resolve(reads.list(input));
          return Promise.resolve(reads.get(input.jobId));
        },
        preview: vi.fn(() => new Promise(() => undefined)),
      },
    },
  });
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  store.close();
  vi.unstubAllGlobals();
});

function renderAt(initialEntry: string) {
  const visibility = createKeptRouteVisibility(false);
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Link to="?status=unverified">Go unverified</Link>
      <Link to="?status=needs_approval">Go needs approval</Link>
      <Link to="?status=closed">Go closed</Link>
      <KeptRouteVisibilityContext.Provider value={visibility}>
        <ToastProvider>
          <ShortlistedScreen />
        </ToastProvider>
      </KeptRouteVisibilityContext.Provider>
    </MemoryRouter>,
  );
}

describe("Shortlisted targeted URL status filter", () => {
  it("leaves a resolved status after its last match moves, preserving a new empty search", async () => {
    renderAt("/?status=write_failed");
    const select = await screen.findByLabelText<HTMLSelectElement>("Filter by status");
    await screen.findByRole("heading", { name: "Role 2" });
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "no-such-position" } });
    await screen.findByText(/No job matches/);
    expect(select.value).toBe("write_failed");
    fireEvent.change(input, { target: { value: "" } });
    await screen.findByRole("heading", { name: "Role 2" });
    act(() => {
      createResumeStore(store).requeueFailed(ids[1]!);
    });
    await waitFor(() => expect(select.value).toBe(""));
    expect(await screen.findAllByText("Role 3")).not.toHaveLength(0);
  });

  it("preserves a targeted status when it has no matches on entry", async () => {
    renderAt("/?status=apply_failed");
    await screen.findByText("No jobs match this status");
    expect(screen.getByLabelText<HTMLSelectElement>("Filter by status").value).toBe("apply_failed");
  });

  it("opens directly on ?status=write_failed with scoped retry count, and switches cleanly on subsequent Home navigations", async () => {
    renderAt("/?status=write_failed");

    const select = await screen.findByLabelText<HTMLSelectElement>(
      "Filter by status",
    );
    await waitFor(() => expect(select.value).toBe("write_failed"));
    expect(await screen.findByRole("heading", { name: "Role 2" })).toBeTruthy();
    expect(screen.queryByText("Role 3")).toBeNull();
    // Retry bar is scoped strictly to the filtered write_failed row.
    expect(screen.getByRole("button", { name: "Retry 1 failure" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Recheck/ })).toBeNull();

    // Navigating again while kept mounted switches to ?status=unverified cleanly.
    fireEvent.click(screen.getByRole("link", { name: "Go unverified" }));
    await waitFor(() => expect(select.value).toBe("unverified"));
    expect(await screen.findByRole("heading", { name: "Role 3" })).toBeTruthy();
    expect(screen.queryByText("Role 2")).toBeNull();
    expect(screen.getByRole("button", { name: "Recheck 1 posting" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();

    // Navigating to ?status=needs_approval shows only Aggressive pending drafts.
    fireEvent.click(screen.getByRole("link", { name: "Go needs approval" }));
    await waitFor(() => expect(select.value).toBe("needs_approval"));
    expect(await screen.findByRole("heading", { name: "Role 1" })).toBeTruthy();
    expect(screen.queryByText("Role 4")).toBeNull();

    // User changing the filter manually after arrival is preserved.
    fireEvent.change(select, { target: { value: "place" } });
    await waitFor(() => expect(select.value).toBe("place"));
    expect(await screen.findByRole("heading", { name: "Role 5" })).toBeTruthy();
  });

  it("ignores unknown ?status= values and stays on All statuses", async () => {
    renderAt("/?status=not_a_real_status");
    const select = await screen.findByLabelText<HTMLSelectElement>(
      "Filter by status",
    );
    await waitFor(() => expect(select.value).toBe(""));
    expect((await screen.findAllByText("Role 1")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Role 4").length).toBeGreaterThan(0);
  });
});
