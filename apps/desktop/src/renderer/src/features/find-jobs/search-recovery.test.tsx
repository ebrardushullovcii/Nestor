// @vitest-environment jsdom

import {
  JobSearchSettingsSchema,
  type FoundJob,
  type JobListQueryInput,
  type JobSearchStatus,
  type RescoreSavedScope,
} from "@nestor/contracts";
import {
  createSearchSourcesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { FindJobsScreen } from "./find-jobs-screen";
import { SearchPanel, SearchStatus } from "./search-panel";

let store: JobStore;
let searchStatus: JobSearchStatus;
let statusListeners: Set<(status: JobSearchStatus) => void>;

function makeJob(n: number): FoundJob {
  return {
    title: `Platform Engineer ${n}`,
    company: `Helios ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "1",
    sourceLabel: "Board 1",
    sourceJobId: `job-${n}`,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Role description ${n}`,
  };
}

function emitStatus(next: JobSearchStatus) {
  searchStatus = next;
  for (const listener of statusListeners) listener(next);
}

beforeEach(() => {
  store = openJobStore(":memory:");
  statusListeners = new Set();
  searchStatus = {
    search: null,
    sources: [],
    progress: null,
    sourceRevision: 0,
    fitRunning: false,
    fitChecking: 0,
    fitRechecking: 0,
  };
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
  window.localStorage.clear();
  store.close();
  vi.unstubAllGlobals();
});

function installBridge(
  customRun?: (name: string, input: Record<string, unknown>) => unknown,
) {
  const calls: [string, unknown][] = [];
  const run = vi.fn((name: string, input: Record<string, unknown> = {}) => {
    calls.push([name, input]);
    const custom = customRun?.(name, input);
    if (custom !== undefined) return Promise.resolve(custom);
    if (name === "list_jobs")
      return Promise.resolve(store.listJobs(input as JobListQueryInput));
    if (name === "count_jobs")
      return Promise.resolve({
        total: store.countJobs(
          input as Parameters<JobStore["countJobs"]>[0],
        ),
      });
    if (name === "stage_counts") return Promise.resolve(store.stageCounts());
    if (name === "get_job")
      return Promise.resolve(store.getJob(Number(input.id)));
    if (name === "fit_summary")
      return Promise.resolve(store.fitSummary(Number(input.minFit)));
    if (name === "fit_history")
      return Promise.resolve(store.fitHistory(Number(input.id)));
    if (name === "prioritize_fit") return Promise.resolve(null);
    if (name === "search_status") return Promise.resolve(searchStatus);
    if (name === "list_search_sources")
      return Promise.resolve(createSearchSourcesStore(store).list(input));
    if (name === "rescore_saved_preview")
      return Promise.resolve(
        store.previewSavedJobsRescore(input.scope as RescoreSavedScope),
      );
    if (name === "rescore_saved_jobs") {
      const queued = store.queueSavedJobsRescore(
        input.scope as RescoreSavedScope,
      );
      return Promise.resolve({
        queued: queued.queued + queued.alreadyQueued,
        status: searchStatus,
      });
    }
    if (name === "retry_fit" || name === "keep_reading" || name === "stop_search")
      return Promise.resolve(searchStatus);
    return Promise.reject(new Error(`${name} is not stubbed`));
  });
  Object.assign(window, {
    nestor: {
      jobs: {
        run,
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        onSearchStatus: (listener: (status: JobSearchStatus) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      },
    },
  });
  return { run, calls };
}

describe("Find jobs search recovery, partial coverage, and stale/missing fit actions", () => {
  it("shows Judge fit (N) after stopping a search with unscored saved jobs, including in the Good+ empty state", async () => {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 2);
    const finished = store.searches.finish(search.id, "stopped", null)!;
    store.saveFoundJobs({
      searchId: search.id,
      jobs: [makeJob(1), makeJob(2), makeJob(3)],
    });
    searchStatus = {
      search: { ...finished, sourcesDone: 2, added: 3 },
      sources: [],
      progress: null,
      sourceRevision: 1,
      fitRunning: false,
      fitError: null,
      fitChecking: 3,
      fitRechecking: 0,
    };
    const { calls } = installBridge();

    render(
      <MemoryRouter>
        <ToastProvider>
          <FindJobsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    // Good+ floor hides unscored jobs, so the empty state explains why and offers Judge fit directly.
    expect(
      await screen.findByText("3 saved jobs haven’t been scored yet."),
    ).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Judge fit (3)" });
    expect(buttons.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(buttons[0]!);
    await waitFor(() =>
      expect(calls).toContainEqual(["retry_fit", {}]),
    );
    expect(calls.map(([name]) => name)).not.toContain("start_search");
  });

  it("shows live scoring progress updates and progress bar during standalone fit and post-site-settle search fit", () => {
    installBridge();
    const runningSearch = store.searches.start(
      JobSearchSettingsSchema.parse({}),
      4,
    );
    const view = render(
      <MemoryRouter>
        <SearchPanel
          error={null}
          onStart={vi.fn()}
          onStop={vi.fn()}
          siteTotal={4}
          starting={false}
          status={{
            search: { ...runningSearch, sourcesDone: 4, added: 10, scored: 4 },
            sources: [],
            progress: {
              httpQueued: 0,
              httpActive: 0,
              browserQueued: 0,
              browserActive: 0,
              processing: 0,
              fitQueued: 4,
              fitActive: 2,
              needsYou: 0,
              failed: 0,
              partial: 0,
            },
            sourceRevision: 2,
            fitRunning: true,
            fitChecking: 6,
            fitRechecking: 0,
          }}
        />
      </MemoryRouter>,
    );
    expect(
      screen.getByText(/Checking fit · 4 sites read · 10 new jobs · 4 scored · 6 remaining/),
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "Search progress" }),
    ).toBeTruthy();

    // Standalone fit pass also shows scored progress and a progress bar.
    view.rerender(
      <MemoryRouter>
        <SearchPanel
          error={null}
          onStart={vi.fn()}
          onStop={vi.fn()}
          siteTotal={4}
          starting={false}
          status={{
            search: store.searches.finish(runningSearch.id, "stopped", null),
            sources: [],
            progress: {
              httpQueued: 0,
              httpActive: 0,
              browserQueued: 0,
              browserActive: 0,
              processing: 0,
              fitQueued: 4,
              fitActive: 2,
              needsYou: 0,
              failed: 0,
              partial: 0,
            },
            sourceRevision: 3,
            fitRunning: true,
            fitChecking: 6,
            fitRechecking: 0,
            fitPassScored: 4,
          }}
        />
      </MemoryRouter>,
    );
    expect(
      screen.getByText("Checking fit for 6 saved jobs (4 scored)…"),
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "Fit scoring progress" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop fit" })).toBeTruthy();
  });

  it("reports Apply-yielded fit truthfully instead of offering a dead button", () => {
    installBridge();
    render(
      <MemoryRouter>
        <SearchStatus
          error={null}
          noSites={false}
          status={{
            search: null,
            sources: [],
            progress: null,
            sourceRevision: 0,
            fitRunning: false,
            fitChecking: 4,
            fitRechecking: 0,
            fitWaitingOnApply: true,
          }}
        />
      </MemoryRouter>,
    );
    expect(
      screen.getByText("4 saved jobs waiting for fit while Apply finishes."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Judge fit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry fit" })).toBeNull();
  });

  it("updates only missing/stale Found jobs and continues partial sites from another tab or filtered selection without resetting filters or ticks", async () => {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 10);
    const sources = createSearchSourcesStore(store);
    sources.put(search.id, {
      sourceId: "7",
      label: "Partial Board",
      url: "https://partial.example.test/jobs",
      state: "partial",
      lane: "http",
      phase: null,
      cards: 100,
      related: 12,
      unrelated: 88,
      seen: 0,
      failedReads: 0,
      found: 12,
      added: 12,
      hidden: 0,
      message: "Quick stopped after 100 unrelated listings.",
    });
    const done = store.searches.finish(search.id, "done", null)!;

    const { added } = store.saveFoundJobs({
      searchId: search.id,
      jobs: Array.from({ length: 6 }, (_, i) => makeJob(i + 1)),
    });
    store.setFit(
      added.map((id) => ({
        id,
        score: 82,
        summary: "Good fit",
        reasons: [],
        gaps: [],
      })),
    );
    // Mark 2 Found jobs view-deferred stale (fit_stale = 4), keep 3 current in Found, move 1 to Shortlisted.
    store
      .sql("UPDATE jobs SET fit_stale = 4 WHERE id IN (?, ?)")
      .run(added[0]!, added[1]!);
    store.setStage([added[5]!], "shortlisted");

    searchStatus = {
      search: { ...done, sourcesDone: 10, added: 12 },
      ...sources.compact(search.id),
      sourceRevision: 1,
      fitRunning: false,
      fitChecking: 0,
      fitRechecking: 0,
      fitDeferred: 2,
    };
    const { calls } = installBridge();

    render(
      <MemoryRouter>
        <ToastProvider>
          <FindJobsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    // Filter Found and select one row.
    const filterInput = await screen.findByRole("textbox", {
      name: "Filter jobs",
    });
    fireEvent.change(filterInput, { target: { value: "Platform Engineer 3" } });
    const checkbox = await screen.findByRole("checkbox", {
      name: "Select Platform Engineer 3",
    });
    fireEvent.click(checkbox);
    expect(screen.getByText("1 selected")).toBeTruthy();

    // Even while filtered to a scored row with a checked selection, Update 2 stale and Continue reading 1 site are obvious.
    expect(
      screen.getByRole("button", { name: "Continue reading 1 site" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update 2 stale" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Re-score saved jobs",
    });
    expect(
      within(dialog)
        .getByRole("button", { name: "Missing & stale" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(await within(dialog).findByText("2 jobs")).toBeTruthy();
    expect(within(dialog).getByText("2 with an earlier score")).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Score 2 jobs" }),
    );
    await waitFor(() =>
      expect(calls).toContainEqual([
        "rescore_saved_jobs",
        { scope: "missing_and_stale" },
      ]),
    );
    // Filter and checked selection are preserved!
    expect((filterInput as HTMLInputElement).value).toBe("Platform Engineer 3");
    expect(screen.getByText("1 selected")).toBeTruthy();

    // Clear text filter, switch to Shortlisted tab: partial coverage + Continue reading still works without switching away!
    fireEvent.change(filterInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Shortlisted/ }));
    await screen.findByRole("heading", { level: 2, name: "Platform Engineer 6" });
    fireEvent.click(
      screen.getByRole("button", { name: "Continue reading 1 site" }),
    );
    await waitFor(() => expect(calls).toContainEqual(["keep_reading", {}]));
    // Still on Shortlisted tab!
    expect(
      screen.getByRole("heading", { level: 2, name: "Platform Engineer 6" }),
    ).toBeTruthy();

    // Open "What each site found" and verify truthful partial coverage language.
    fireEvent.click(
      screen.getByRole("button", { name: "What each site found" }),
    );
    expect(
      await screen.findByText(/1 site unfinished — unseen listings may remain/),
    ).toBeTruthy();

    // Live status update switches to running seamlessly.
    act(() => {
      emitStatus({
        ...searchStatus,
        fitRunning: true,
        fitChecking: 2,
        fitDeferred: 0,
      });
    });
    expect(
      await screen.findByText("Checking fit for 2 saved jobs…"),
    ).toBeTruthy();
  });

  it("lets the person dismiss a transient search error in SearchStatus", () => {
    installBridge();
    const onDismissError = vi.fn();
    const view = render(
      <MemoryRouter>
        <SearchStatus
          error="Could not start search right now."
          noSites={false}
          onDismissError={onDismissError}
          status={searchStatus}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "Could not start search right now.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss search error" }),
    );
    expect(onDismissError).toHaveBeenCalledTimes(1);

    view.rerender(
      <MemoryRouter>
        <SearchStatus
          error={null}
          noSites={false}
          onDismissError={onDismissError}
          status={searchStatus}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText("No search yet. Choose your sites and press Search."),
    ).toBeTruthy();
  });

  it("dismisses only the currently displayed error source and preserves unseen independent fit errors", async () => {
    installBridge((name) => {
      if (name === "retry_fit") {
        return Promise.reject(new Error("Fit scoring service unavailable."));
      }
      return undefined;
    });
    const statusWithPendingFit: JobSearchStatus = {
      ...searchStatus,
      fitChecking: 3,
      fitRunning: false,
      fitError: null,
    };
    const onDismissError = vi.fn();
    const view = render(
      <MemoryRouter>
        <SearchStatus
          error="Could not start search right now."
          noSites={false}
          onDismissError={onDismissError}
          status={statusWithPendingFit}
        />
      </MemoryRouter>,
    );

    // Search error is currently displayed.
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not start search right now.",
    );

    // Trigger an independent Judge fit failure while the search error is still shown.
    fireEvent.click(screen.getByRole("button", { name: "Judge fit (3)" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Judge fit (3)" }).hasAttribute(
          "disabled",
        ),
      ).toBe(false),
    );

    // Dismissing the search error only invokes onDismissError and does not wipe fitError.
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss search error" }),
    );
    expect(onDismissError).toHaveBeenCalledTimes(1);

    // Parent clears the search error -> the unseen independent fit error now surfaces!
    view.rerender(
      <MemoryRouter>
        <SearchStatus
          error={null}
          noSites={false}
          onDismissError={onDismissError}
          status={statusWithPendingFit}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "Fit scoring service unavailable.",
    );

    // Dismissing the fit error now clears it cleanly and moves focus to the adjacent persistent button.
    const dismissButton = screen.getByRole("button", {
      name: "Dismiss search error",
    });
    dismissButton.focus();
    fireEvent.click(dismissButton);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Judge fit (3)" }),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("moves focus to the status container instead of document.body when dismissing the sole error without adjacent buttons", () => {
    installBridge();
    const onDismissError = vi.fn();
    const view = render(
      <MemoryRouter>
        <SearchStatus
          error="Could not start search right now."
          noSites={false}
          onDismissError={onDismissError}
          status={searchStatus}
        />
      </MemoryRouter>,
    );

    const dismissButton = screen.getByRole("button", {
      name: "Dismiss search error",
    });
    dismissButton.focus();
    expect(document.activeElement).toBe(dismissButton);

    fireEvent.click(dismissButton);
    view.rerender(
      <MemoryRouter>
        <SearchStatus
          error={null}
          noSites={false}
          onDismissError={onDismissError}
          status={searchStatus}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(
      document.querySelector("[data-search-status]"),
    );
  });
});
