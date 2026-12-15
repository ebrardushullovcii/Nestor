// @vitest-environment jsdom

import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  JobSearchSettingsSchema,
  MoveJobsInputSchema,
  SelectedFitPreviewSchema,
  SelectedFitIdsSchema,
  type JobSearchStatus,
  type FoundJob,
  type JobListQueryInput,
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
import { Profiler } from "react";
import { Link, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { sourceReviewHref } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";

import { FindJobsScreen } from "./find-jobs-screen";
import { requestFirstSearch, takeFirstSearchRequest } from "./first-search";

let store: JobStore;
let ids: number[];
let searchStatus: JobSearchStatus;
let fitViews: number[][];
/** Holds `count_jobs` until a test lets it answer. */
let countGate: Promise<void>;

function job(n: number): FoundJob {
  return {
    title: `Supply Chain Analyst ${n}`,
    company: `Spool ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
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

/** The side chat moves a job the way `move_jobs` does: a stage change and its event. */
/** A finished search, so the list's fit floor follows its pickiness. */
function pastSearch() {
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  searchStatus = {
    ...searchStatus,
    search: store.searches.finish(search.id, "done"),
  };
}

function hideFromChat(jobId: number) {
  store.setStage([jobId], "hidden");
}

beforeEach(() => {
  store = openJobStore(":memory:");
  searchStatus = {
    search: null,
    sources: [],
    progress: null,
    sourceRevision: 0,
  };
  ({ added: ids } = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3)],
  }));
  countGate = Promise.resolve();
  fitViews = [];
  store.setFit(
    ids.map((id) => ({
      id,
      score: 80,
      summary: "Assessed fit",
      reasons: [],
      gaps: [],
    })),
  );
  const run = (
    name: string,
    input: JobListQueryInput & { id?: number; ids?: number[] },
  ) => {
    if (name === "list_jobs") return Promise.resolve(store.listJobs(input));
    if (name === "count_jobs")
      return countGate.then(() => ({ total: store.countJobs(input) }));
    if (name === "move_jobs")
      return Promise.resolve(store.moveJobs(MoveJobsInputSchema.parse(input)));
    if (name === "stage_counts") return Promise.resolve(store.stageCounts());
    if (name === "get_job") return Promise.resolve(store.getJob(input.id!));
    if (name === "fit_summary")
      return Promise.resolve(store.fitSummary(input.minFit!));
    if (name === "fit_history")
      return Promise.resolve(store.fitHistory(input.id!));
    if (name === "prioritize_fit") {
      fitViews.push(input.ids!);
      return Promise.resolve(null);
    }
    if (name === "search_status") return Promise.resolve(searchStatus);
    if (name === "list_search_sources")
      return Promise.resolve(createSearchSourcesStore(store).list(input));
    // The site picker is not part of this test.
    return Promise.reject(new Error(`${name} is not stubbed`));
  };
  Object.assign(window, {
    nestor: {
      jobs: {
        run,
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        onSearchStatus: () => () => undefined,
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
  takeFirstSearchRequest();
  window.localStorage.clear();
  store.close();
  vi.unstubAllGlobals();
});

const openTitle = () =>
  screen.queryByRole("heading", { level: 2, name: /Supply Chain Analyst/ })
    ?.textContent ?? null;

it("restores a filtered job and falls back to the first remaining match after a move", async () => {
  pastSearch();
  const view = renderScreen();
  const input = await screen.findByRole("textbox", { name: "Filter jobs" });
  fireEvent.change(input, { target: { value: "Analyst" } });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 3"));
  fireEvent.click(screen.getByText("Supply Chain Analyst 2"));
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  view.unmount();
  const reopened = renderScreen();
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  expect(screen.getByDisplayValue("Analyst")).toBeTruthy();
  reopened.unmount();
  store.setStage([ids[1]!], "hidden");
  renderScreen();
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 3"));
  expect(screen.queryByText("Supply Chain Analyst 2")).toBeNull();
});

it("commits the first populated list with its first row active and details loading", async () => {
  pastSearch();
  const frames: boolean[] = [];
  render(
    <MemoryRouter>
      <ToastProvider>
        <Profiler
          id="find-jobs"
          onRender={() => {
            const first = document.querySelector("[data-list-row-id]");
            if (first)
              frames.push(
                Boolean(first.querySelector('[aria-controls][tabindex="0"]')) &&
                  !document.querySelector("[data-empty-pane]"),
              );
          }}
        >
          <FindJobsScreen />
        </Profiler>
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(openTitle()).not.toBeNull());
  expect(frames[0]).toBe(true);
});

it("reads Found once with the actual search floor, without flashing a provisional list", async () => {
  let resolveStatus!: (status: JobSearchStatus) => void;
  const status = new Promise<JobSearchStatus>((resolve) => {
    resolveStatus = resolve;
  });
  const run = window.nestor.jobs.run.bind(window.nestor.jobs);
  const requests = vi.spyOn(window.nestor.jobs, "run").mockImplementation(
    (command, input) =>
      command === "search_status" ? status : run(command, input),
  );
  const reads = () =>
    requests.mock.calls.filter(([command]) => command === "list_jobs");
  renderScreen();
  await act(async () => {});
  expect(reads()).toHaveLength(0);
  expect(document.querySelector("[data-list-row-skeleton]")).toBeTruthy();
  await act(() => {
    resolveStatus(searchStatus);
    return status.then(() => undefined);
  });
  await waitFor(() => expect(openTitle()).not.toBeNull());
  expect(reads()).toHaveLength(1);
  expect(reads()[0]?.[1]).toMatchObject({ stage: "found", minFit: null });
});

it("opens populated on a first visit: placeholder rows, details and action slots before the first read lands", async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  // The first frame, before any read has answered: no empty panes.
  expect(document.querySelectorAll("[data-list-row-skeleton]")).toHaveLength(8);
  expect(
    document.querySelector("[data-job-detail-skeleton] .skeleton"),
  ).toBeTruthy();
  expect(
    document.querySelectorAll("[data-header-action-placeholder]"),
  ).toHaveLength(2);
  expect(document.querySelector("[data-site-picker-placeholder]")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Your sites" })).toBeTruthy();

  await waitFor(() => expect(openTitle()).not.toBeNull());
  expect(document.querySelector("[data-header-action-placeholder]")).toBeNull();
  expect(screen.getByRole("button", { name: "Re-score saved jobs" })).toBeTruthy();
  expect(document.querySelector("[data-list-row-skeleton]")).toBeNull();

  // A warm tab switch keeps the short wait: no placeholder flash.
  fireEvent.click(screen.getByRole("button", { name: /^Shortlisted, / }));
  expect(
    screen
      .getByRole("button", { name: /^Shortlisted, / })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(document.querySelector("[data-list-row-skeleton]")).toBeNull();
  expect(document.querySelector("[data-header-action-placeholder]")).toBeNull();
});

it("paints the details placeholder at once for a job opened by link on a first visit", async () => {
  const id = ids[1]!;
  render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${id}`]}>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(
    document.querySelector("[data-job-detail-skeleton] .skeleton"),
  ).toBeTruthy();
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  expect(document.querySelector("[data-job-detail-skeleton]")).toBeNull();
});

it("drops the held action slots when the first read fails", async () => {
  const jobs = window.nestor.jobs as unknown as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  const run = jobs.run.bind(jobs);
  Object.assign(jobs, {
    run: (name: string, input: unknown) =>
      name === "list_jobs"
        ? Promise.reject(new Error("store busy"))
        : run(name, input),
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(
    document.querySelectorAll("[data-header-action-placeholder]"),
  ).toHaveLength(2);
  await waitFor(() =>
    expect(
      document.querySelector("[data-header-action-placeholder]"),
    ).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Re-score saved jobs" })).toBeNull();
});

it("opens a direct link on the loaded page and releases it when a new text filter is entered", async () => {
  const id = ids[0]!;
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 81 }, (_, i) => job(4 + i)),
  });
  store.setFit(added.map((jobId) => ({
    id: jobId,
    score: 90,
    summary: "Higher score",
    reasons: [],
    gaps: [],
  })));
  render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${id}`]}>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 1"));
  await waitFor(() =>
    expect(document.querySelector(`[data-list-row-id="${id}"]`)).toBeTruthy(),
  );
  fireEvent.change(screen.getByLabelText("Filter jobs"), {
    target: { value: "Analyst 52" },
  });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 52"));
});

it("requests an open job outside the filtered list and clears fit priority when the route is hidden", async () => {
  const id = ids[0]!;
  const visibility = createKeptRouteVisibility(false);
  pastSearch();
  store.setFit([
    { id, score: 39, summary: "Earlier verdict", reasons: [], gaps: [] },
  ]);
  store.syncFitContext("new scorer");
  render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${id}`]}>
      <ToastProvider>
        <KeptRouteVisibilityContext.Provider value={visibility}>
          <FindJobsScreen />
        </KeptRouteVisibilityContext.Provider>
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Good+" }));
  await waitFor(() => {
    expect(
      screen.queryByRole("checkbox", { name: "Select Supply Chain Analyst 1" }),
    ).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Job details" })).getByText(
        "Earlier score",
      ),
    ).toBeTruthy();
    expect(fitViews.at(-1)?.[0]).toBe(id);
  });
  act(() => visibility.setHidden(true));
  expect(fitViews.at(-1)).toEqual([]);
  act(() => visibility.setHidden(false));
  expect(fitViews.at(-1)?.[0]).toBe(id);
});

it("keeps Clear filter visible through every render when the next fit floor is also empty", async () => {
  pastSearch();
  const frames: boolean[] = [];
  render(
    <MemoryRouter>
      <ToastProvider>
        <Profiler
          id="zero-results"
          onRender={() => frames.push(Boolean(screen.queryByText("Clear filter")))}
        >
          <FindJobsScreen />
        </Profiler>
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.change(await screen.findByLabelText("Filter jobs"), {
    target: { value: "no-such-role-429" },
  });
  const clear = await screen.findByRole("button", { name: "Clear filter" });
  const strong = screen.getByRole("button", { name: "Strong" });
  frames.length = 0;
  fireEvent.click(strong);
  await waitFor(() => {
    expect(strong.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-list-summary][aria-busy="true"]')).toBeNull();
  });
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every(Boolean)).toBe(true);
  expect(clear.isConnected).toBe(true);
  fireEvent.click(clear);
  expect(screen.getByLabelText<HTMLInputElement>("Filter jobs").value).toBe("");
});

it("keeps the pressed fit, summary and rows together on every render through rapid switches", async () => {
  pastSearch();
  const strong = ids[0]!;
  // One job under the Good+ floor, so the summary names the floor.
  const { added } = store.saveFoundJobs({ searchId: null, jobs: [job(4)] });
  store.setFit([
    { id: strong, score: 90, summary: "Strong fit", reasons: [], gaps: [] },
    { id: added[0]!, score: 50, summary: "Stretch", reasons: [], gaps: [] },
  ]);
  const jobs = window.nestor.jobs as unknown as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  const run = jobs.run.bind(jobs);
  const releases: (() => void)[] = [];
  let holdReads = false;
  Object.assign(jobs, {
    run: (name: string, input: unknown) =>
      name === "list_jobs" && holdReads
        ? new Promise((resolve) => {
            releases.push(() => resolve(run(name, input)));
          })
        : run(name, input),
  });
  const frame = () => ({
    pressed: Array.from(
      document.querySelectorAll('[data-find-jobs-fit-floor] [aria-pressed="true"]'),
      (button) => button.textContent,
    ),
    rows: document.querySelectorAll("[data-list-row-id]").length,
    summary:
      document.querySelector("[data-list-summary] [data-list-scope]")
        ?.textContent ?? "",
    detail: openTitle(),
  });
  const commits: ReturnType<typeof frame>[] = [];
  render(
    <MemoryRouter>
      <ToastProvider>
        <Profiler id="find-jobs" onRender={() => commits.push(frame())}>
          <FindJobsScreen />
        </Profiler>
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(frame().rows).toBe(3);
    expect(frame().summary).toBe("3 of 4 jobs · 1 below good fit · Show all");
    expect(openTitle()).toBe(store.getJob(strong)!.title);
  });
  const good = screen.getByRole("button", { name: "Good+" });
  const strongButton = screen.getByRole("button", { name: "Strong" });
  const before = frame();
  expect(before.pressed).toEqual(["Good+"]);

  holdReads = true;
  commits.length = 0;
  fireEvent.click(strongButton);
  await act(async () => {});
  expect(releases).toHaveLength(1);
  expect(strongButton.closest('[role="group"]')?.getAttribute("aria-busy")).toBe("true");
  // The read is still out: the previous rows, summary and job stay drawn,
  // the list marked busy, nothing blank in between.
  expect(frame()).toEqual(before);
  expect(
    document.querySelector('ul[aria-label="Found jobs"]')?.getAttribute("aria-busy"),
  ).toBe("true");
  expect(document.querySelector("[data-list-row-skeleton]")).toBeNull();
  expect(document.querySelector("[data-job-detail-skeleton]")).toBeNull();

  // Pressing the still-selected floor cancels the pending choice. The
  // superseded answer must not take over, even when it arrives last.
  fireEvent.click(good);
  expect(releases).toHaveLength(2);
  await act(() => {
    releases[1]!();
    releases[0]!();
    return Promise.resolve();
  });
  expect(frame()).toEqual(before);
  expect(document.querySelector('[data-list-summary][aria-busy="true"]')).toBeNull();

  fireEvent.click(strongButton);
  expect(releases).toHaveLength(3);
  holdReads = false;
  await act(() => {
    releases[2]!();
    return Promise.resolve();
  });
  await waitFor(() => expect(frame().rows).toBe(1));
  const after = frame();
  expect(after.pressed).toEqual(["Strong"]);
  expect(strongButton.closest('[role="group"]')?.hasAttribute("aria-busy")).toBe(false);
  expect(after.summary).toBe("1 of 4 jobs · 3 below strong fit · Show all");
  expect(openTitle()).toBe(store.getJob(strong)!.title);
  expect(
    document.querySelector('ul[aria-label="Found jobs"]')?.getAttribute("aria-busy"),
  ).toBeNull();
  expect(commits.length).toBeGreaterThan(0);
  // Every commit shows either the previous answer or the new one, whole:
  // never a blank list, summary or pane, nor new wording over old numbers.
  for (const commit of commits) {
    expect([before, after]).toContainEqual(commit);
  }
});

it("replaces Any fit counts when Good+ filters out the open unscored job", async () => {
  store.saveFoundJobs({ searchId: null, jobs: [job(4)] });
  renderScreen();
  const scope = () => document.querySelector("[data-list-scope]")?.textContent;
  await waitFor(() => expect(scope()).toBe("4 jobs"));
  fireEvent.click(screen.getByRole("button", { name: /Supply Chain Analyst 4,/ }));
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 4"));

  fireEvent.click(screen.getByRole("button", { name: "Good+" }));
  await waitFor(() => {
    expect(scope()).toContain("3 of 4 jobs · 1 not scored yet");
    expect(document.querySelectorAll("[data-list-row-id]")).toHaveLength(3);
    expect(openTitle()).toMatch(/Supply Chain Analyst [123]$/);
  });
});

it("keeps the previous fit and open job together until the new first detail is ready", async () => {
  pastSearch();
  const { added } = store.saveFoundJobs({ searchId: null, jobs: [job(4)] });
  store.setFit([
    { id: added[0]!, score: 50, summary: "Stretch", reasons: [], gaps: [] },
  ]);
  const jobs = window.nestor.jobs as unknown as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  const run = jobs.run.bind(jobs);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const getDetail = vi.fn();
  Object.assign(jobs, {
    run: (name: string, input: { id?: number }) => {
      if (name === "get_job" && input.id === added[0]) {
        getDetail();
        return gate.then(() => store.getJob(added[0]!));
      }
      return run(name, input);
    },
  });
  const frames: string[] = [];
  render(
    <MemoryRouter>
      <ToastProvider>
        <Profiler id="fit-detail" onRender={() => {
          const pressed = document.querySelector(
            '[data-find-jobs-fit-floor] [aria-pressed="true"]',
          );
          const detail = document.querySelector("[data-job-detail-id]");
          frames.push(pressed?.textContent + "/" + detail?.getAttribute("data-job-detail-id"));
        }}>
          <FindJobsScreen />
        </Profiler>
      </ToastProvider>
    </MemoryRouter>,
  );
  const sort = await screen.findByLabelText<HTMLSelectElement>("Sort");
  const previousSort = sort.value;
  fireEvent.change(sort, { target: { value: "newest" } });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 3"));
  const before = frames.at(-1);
  expect(before).toBe(`Good+/${ids[2]}`);
  frames.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "Any fit" }));
  await act(async () => {});
  expect(getDetail).toHaveBeenCalledOnce();
  expect(frames.at(-1)).toBe(before);
  await act(() => {
    release();
    return gate;
  });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 4"));
  const after = `Any fit/${added[0]}`;
  expect(frames.at(-1)).toBe(after);
  expect(new Set(frames)).toEqual(new Set([before, after]));
  expect(getDetail).toHaveBeenCalledOnce();
  // The screen remembers sort across mounts.
  fireEvent.change(sort, { target: { value: previousSort } });
  await act(async () => {});
});

it("opens the next found job when the chat moves the open one, and says all caught up when Found empties", async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const order = store
    .listJobs({ stage: "found", sort: "best_fit", limit: 50 })
    .rows.map((row) => row.id);
  // A job remembered from before stays open while the list's first read
  // settles on its fit floor; then the list's first job opens.
  const first = order[0]!;
  const second = order[1]!;
  await waitFor(() => expect(openTitle()).toBe(store.getJob(first)!.title));

  hideFromChat(first);
  await waitFor(() => expect(openTitle()).toBe(store.getJob(second)!.title));

  hideFromChat(ids[0]!);
  hideFromChat(ids[1]!);
  hideFromChat(ids[2]!);
  await waitFor(() => expect(openTitle()).toBeNull());
  // The last rows fade out first; then the list says why it is empty.
  expect(await screen.findByText("All caught up")).toBeTruthy();
  expect(screen.queryByText("No jobs yet")).toBeNull();
});

it("names the open job's moves by their words, with the key as a shortcut", async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(openTitle()).not.toBeNull());
  // "Shortlist", not "ShortlistS": the keycap is decoration.
  const shortlist = await screen.findByRole("button", {
    name: "Shortlist",
  });
  expect(shortlist.getAttribute("aria-keyshortcuts")).toBe("S");
  expect(shortlist.querySelector("kbd")?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  expect(
    screen
      .getByRole("button", { name: "Hide" })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("H");
});

it("shows failed sites and recovery advice instead of a successful empty search", async () => {
  store.sql("DELETE FROM jobs").run();
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 4);
  const sources = createSearchSourcesStore(store);
  for (let id = 1; id <= 4; id++)
    sources.put(search.id, {
      sourceId: String(id),
      label: `Unreadable site ${id}`,
      url: `https://site-${id}.example/vacancy`,
      state: "failed",
      lane: "http",
      phase: null,
      cards: 1,
      related: 1,
      unrelated: 0,
      seen: 0,
      failedReads: 1,
      found: 0,
      added: 0,
      hidden: 0,
      message: "The listing's title or hiring employer could not be read.",
    });
  searchStatus = {
    search: store.searches.finish(
      search.id,
      "failed",
      "4 sites could not be read",
    ),
    ...sources.compact(search.id),
    sourceRevision: 1,
  };
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByText("Some sites could not be read");
  expect(screen.getByText(/4 of 4 sites could not be read/)).toBeTruthy();
  // The site report opens over the list, on the failed sites.
  fireEvent.click(screen.getByRole("button", { name: "What each site found" }));
  await screen.findByText("Unreadable site 4");
  expect(screen.queryByText(/nothing new/i)).toBeNull();
  expect(screen.queryByText("No jobs yet")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Continue site" })).toHaveLength(
    4,
  );
  expect(
    screen.getAllByText(
      "The vacancy title or hiring employer could not be identified on this page.",
    ),
  ).toHaveLength(4);
  expect(screen.getAllByText("Technical details")).toHaveLength(4);
  expect(
    document.querySelector<HTMLDetailsElement>(
      "[data-site-result] details details",
    )?.open,
  ).toBe(false);
  expect(
    document.querySelector<HTMLDetailsElement>("[data-site-result] details")
      ?.open,
  ).toBe(true);
});

it("sends an all-sign-in-blocked search to Needs you rather than failed-site URL advice", async () => {
  store.sql("DELETE FROM jobs").run();
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  const sources = createSearchSourcesStore(store);
  sources.put(search.id, {
    sourceId: "1",
    label: "Sign-in board",
    url: "https://signin.example/",
    state: "needs_you",
    lane: "browser",
    phase: null,
    cards: 0,
    related: 0,
    unrelated: 0,
    seen: 0,
    failedReads: 0,
    found: 0,
    added: 0,
    hidden: 0,
    message: "Sign in to read this site.",
  });
  searchStatus = {
    search: store.searches.finish(search.id, "failed", "1 site needs sign-in"),
    ...sources.compact(search.id),
    sourceRevision: 1,
  };
  render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByText("Some sites need you");
  expect(screen.getByText(/1 site needs you/)).toBeTruthy();
  expect(screen.queryByText("Some sites could not be read")).toBeNull();
  expect(screen.queryByText(/nothing new/i)).toBeNull();
});

function renderScreen() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
}

it("opens source reviews without scoring and keeps text, selection and Back scoped to the right sites", async () => {
  const second = { id: "12", label: "Second Board" };
  const third = { id: "13", label: "Third Board" };
  store.saveFoundJobs({
    searchId: "later",
    jobs: [second, third].map(({ id, label }, index) => ({
      ...job(index + 1),
      url: `https://board-${id}.example.test/jobs/${index + 1}`,
      sourceId: id,
      sourceLabel: label,
    })),
  });
  function Navigation() {
    const navigate = useNavigate();
    return (
      <>
        <Link to={sourceReviewHref([third])}>Next board</Link>
        <button onClick={() => void navigate(-1)}>History back</button>
      </>
    );
  }
  render(
    <MemoryRouter initialEntries={[sourceReviewHref([second])]}>
      <ToastProvider>
        <Navigation />
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 1"));
  expect(screen.getByText("All dates · Second Board")).toBeTruthy();
  const detail = within(screen.getByRole("region", { name: "Job details" }));
  expect(detail.getByText("Second Board")).toBeTruthy();
  expect(detail.getByText("Example Board")).toBeTruthy();
  expect(
    detail.getByText(/In site filter/).closest("li")?.textContent,
  ).toContain("Second Board");
  expect(
    screen.getByRole("list", { name: "Found jobs" }).textContent,
  ).toContain("Via Second Board");
  fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
  await screen.findByRole("button", { name: "Re-score 1 selected job" });
  fireEvent.click(screen.getByText("Next board"));
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  expect(
    screen.queryByRole("button", { name: /Re-score 1 selected/ }),
  ).toBeNull();
  // A new filter clears the ticks but keeps Select mode until Escape.
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(screen.getByText("History back"));
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 1"));
  const input = screen.getByRole("textbox", { name: "Search saved jobs" });
  fireEvent.change(input, { target: { value: "Listing" } });
  await waitFor(() =>
    expect(document.querySelector("[data-list-scope]")?.textContent).toBe(
      "1 job",
    ),
  );
  fireEvent.click(screen.getByText("Clear site filter"));
  await waitFor(() =>
    expect(document.querySelector("[data-list-scope]")?.textContent).toBe(
      "3 jobs",
    ),
  );
  expect(screen.getByDisplayValue("Listing")).toBeTruthy();
  expect(fitViews.flat()).toEqual([]);
  fireEvent.click(screen.getByText("Back to Found"));
  expect(await screen.findByLabelText("Filter jobs")).toBeTruthy();
  expect(screen.queryByText("Clear site filter")).toBeNull();
});

it("starts the first search when the already-mounted Find jobs screen is shown and retries there", async () => {
  searchStatus = { ...searchStatus, search: null };
  const run = window.nestor.jobs.run.bind(window.nestor.jobs);
  const start = vi
    .fn<() => Promise<JobSearchStatus>>()
    .mockRejectedValueOnce(
      new Error("Search service is temporarily unavailable."),
    )
    .mockResolvedValue(searchStatus);
  vi.spyOn(window.nestor.jobs, "run").mockImplementation((command, input) =>
    command === "start_search" ? start() : run(command, input),
  );
  const visibility = createKeptRouteVisibility(false);
  render(
    <MemoryRouter>
      <ToastProvider>
        <KeptRouteVisibilityContext.Provider value={visibility}>
          <FindJobsScreen />
        </KeptRouteVisibilityContext.Provider>
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByText("Supply Chain Analyst 1");
  act(() => visibility.setHidden(true));
  requestFirstSearch();
  expect(start).not.toHaveBeenCalled();
  act(() => visibility.setHidden(false));
  expect(
    await screen.findByText("Search service is temporarily unavailable."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(
    screen.queryByText("Search service is temporarily unavailable."),
  ).toBeNull();
});

it("offers Search when the initial status read fails after setup", async () => {
  const run = window.nestor.jobs.run.bind(window.nestor.jobs);
  const start = vi.fn(() => Promise.resolve(searchStatus));
  vi.spyOn(window.nestor.jobs, "run").mockImplementation((command, input) => {
    if (command === "search_status")
      return Promise.reject(new Error("Read failed"));
    if (command === "start_search") return start();
    return run(command, input);
  });
  requestFirstSearch();
  renderScreen();
  expect(await screen.findByText(/Couldn’t load search status/)).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
});

it("counts every match before select all acts on a list counted past 1,000", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 1005 }, (_, i) => job(i + 10)),
  });
  store.setFit(
    added.map((id) => ({
      id,
      score: 80,
      summary: "Assessed fit",
      reasons: [],
      gaps: [],
    })),
  );
  let answer = () => undefined as void;
  countGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  pastSearch();
  renderScreen();
  // The search's fit floor filters the list, so its count stops at 1,000.
  const list = await screen.findByRole("region", { name: "Found jobs" });
  fireEvent.click(await within(list).findByRole("button", { name: "Select" }));
  // The box takes the 50 rows shown; the bar offers every match, then counts.
  fireEvent.click(
    within(list).getByRole("checkbox", { name: "Select all 50 shown jobs" }),
  );
  expect(within(list).getByText("50 selected")).toBeTruthy();
  fireEvent.click(
    within(list).getByRole("button", { name: "Select all matching" }),
  );
  expect(await within(list).findByText("Counting…")).toBeTruthy();
  expect(
    within(list).getByRole<HTMLButtonElement>("button", { name: /^Hide/ })
      .disabled,
  ).toBe(true);
  answer();
  expect(await within(list).findByText("1,008 selected")).toBeTruthy();
  // The bulk button names its exact scope for assistive tech.
  fireEvent.click(
    within(list).getByRole("button", { name: "Hide 1,008 jobs" }),
  );
  await waitFor(() => expect(store.stageCounts().hidden).toBe(1008));
});

it("distinguishes first discoveries, recent postings and undated jobs without changing search settings", async () => {
  pastSearch();
  const search = searchStatus.search!;
  const { added } = store.saveFoundJobs({
    searchId: search.id,
    jobs: [
      { ...job(4), postedAt: new Date().toISOString() },
      { ...job(5), postedAt: new Date(Date.now() - 90 * 86400000).toISOString() },
      {
        ...job(6),
        facts: {
          postingDateEvidence: {
            card: { text: "Just posted", observedAt: "2026-12-01T12:00:00.000Z" },
            detail: { text: "Reposted 4 days ago", observedAt: "2026-12-03T12:00:00.000Z" },
          },
        },
      },
    ],
  });
  store.setFit(added.map((id) => ({ id, score: 85, summary: "Assessed fit", reasons: [], gaps: [] })));
  renderScreen();
  const latest = await screen.findByRole("button", { name: "New in latest search" });
  const date = screen.getByRole("combobox", { name: "Filter by posting date" });
  const scope = () => document.querySelector("[data-list-scope]")?.textContent;
  await waitFor(() => expect(scope()).toBe("6 jobs"));
  fireEvent.click(latest);
  await waitFor(() => expect(scope()).toBe("3 jobs"));
  fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
  await screen.findByRole("button", { name: "Hide 3 jobs" });
  fireEvent.change(date, { target: { value: "month" } });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 4"));
  expect(screen.queryByRole("button", { name: "Hide 3 jobs" })).toBeNull();
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(scope()).toBe("1 job"));
  fireEvent.change(date, { target: { value: "older" } });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 5"));
  fireEvent.change(date, { target: { value: "undated" } });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 6"));
  const evidence = await screen.findByLabelText("Posting dates");
  expect(evidence.textContent).toContain("Just posted");
  expect(evidence.textContent).toContain("Reposted 4 days ago");
  expect(Array.from(evidence.querySelectorAll("time"), (t) => t.dateTime)).toEqual([
    "2026-12-01T12:00:00.000Z",
    "2026-12-03T12:00:00.000Z",
  ]);
  expect(document.querySelector("[data-row-age]")?.textContent).toBe("Found today");
  expect(scope()).toBe("1 job");
  fireEvent.click(screen.getByRole("button", { name: /Latest search only/ }));
  await waitFor(() => expect(scope()).toBe("4 jobs"));
  expect(searchStatus.search?.settings).toEqual(search.settings);
  fireEvent.change(date, { target: { value: "all" } });
  await waitFor(() => expect(scope()).toBe("6 jobs"));
});

it("keeps the fit floor choice across a restart and counts below it with the text filter", async () => {
  store.setFit(
    ids.map((id, i) => ({
      id,
      score: [90, 20, 30][i]!,
      summary: "",
      reasons: [],
      gaps: [],
    })),
  );
  pastSearch();
  const first = renderScreen();
  // One fit control on the screen: the list's "Show fit", on Good+.
  const showFit = await screen.findByRole("group", { name: "Show fit" });
  const goodPlus = within(showFit).getByRole("button", { name: "Good+" });
  expect(goodPlus.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("group", { name: "How picky" })).toBeNull();
  const scope = () =>
    document.querySelector("[data-list-scope]")?.textContent ?? "";
  // The list says its scope plainly: how many show, of how many, and why.
  await waitFor(() =>
    expect(scope()).toBe("1 of 3 jobs · 2 below good fit · Show all"),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Filter jobs" }), {
    target: { value: "Analyst 2" },
  });
  // Only the matching job counts: the floor hides one of them.
  await waitFor(() =>
    expect(scope()).toBe("0 jobs · 1 below good fit · Show all"),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Filter jobs" }), {
    target: { value: "Analyst 1" },
  });
  // Nothing under the floor: no count at all.
  await waitFor(() => expect(scope()).toBe("1 job"));
  expect(goodPlus.isConnected).toBe(true);
  const anyFit = within(showFit).getByRole("button", { name: "Any fit" });
  fireEvent.click(anyFit);
  await waitFor(() => expect(anyFit.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.change(screen.getByRole("textbox", { name: "Filter jobs" }), {
    target: { value: "" },
  });
  first.unmount();

  renderScreen();
  const restored = await screen.findByRole("group", { name: "Show fit" });
  expect(
    within(restored)
      .getByRole("button", { name: "Any fit" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(await screen.findByText("Supply Chain Analyst 2")).toBeTruthy();
});

it.each(["partial", "failed"] as const)(
  "can continue a %s site while the search is checking fit",
  async (state) => {
    const { SearchStatus } = await import("./search-panel");
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 2);
    const progress = createSearchSourcesStore(store).compact(
      search.id,
    ).progress;
    progress[state] = 1;
    const status = {
      ...searchStatus,
      search: { ...search, sourcesDone: 2, added: 1 },
      progress,
      fitChecking: 1,
      fitRunning: true,
    };
    const run = vi.spyOn(window.nestor.jobs, "run").mockResolvedValue(status);
    const panel = (value: JobSearchStatus) => (
      <MemoryRouter>
        <SearchStatus status={value} error={null} noSites={false} />
      </MemoryRouter>
    );
    const view = render(panel(status));
    expect(
      screen.getByText(/Checking fit · 1 site unfinished · 1 new job/),
    ).toBeTruthy();
    expect(screen.queryByText(/2 sites read/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Continue unfinished sites" }),
    );
    await waitFor(() => expect(run).toHaveBeenCalledWith("keep_reading", {}));
    expect(run).toHaveBeenCalledTimes(1);
    view.rerender(panel({ ...status, progress: { ...progress, [state]: 0 } }));
    expect(
      screen.queryByRole("button", { name: "Continue unfinished sites" }),
    ).toBeNull();
    expect(screen.getByText(/Checking fit · 2 sites read/)).toBeTruthy();
  },
);

it("keeps AI setup and Retry fit reachable after all site reads finish", async () => {
  const { SearchStatus } = await import("./search-panel");
  const run = vi.spyOn(window.nestor.jobs, "run").mockResolvedValue(searchStatus);
  pastSearch();
  function Destination() {
    const { pathname, hash } = useLocation();
    return <output>{pathname + hash}</output>;
  }
  render(
    <MemoryRouter>
      <SearchStatus
        status={{
          ...searchStatus,
          fitChecking: 2,
          fitError: AI_MODEL_NOT_CONFIGURED_MESSAGE,
        }}
        error={null}
        noSites={false}
      />
      <Destination />
    </MemoryRouter>,
  );
  expect(screen.queryByText(/Search failed/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Set up AI" }));
  expect(screen.getByText("/job-finder/settings#settings-ai-behavior")).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry fit" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("retry_fit", {}));
  expect(run).toHaveBeenCalledTimes(1);
});

it("offers Retry fit for retained unfinished jobs and Stop fit only while running", async () => {
  const { SearchStatus } = await import("./search-panel");
  const run = vi
    .spyOn(window.nestor.jobs, "run")
    .mockResolvedValue(searchStatus);
  const status = {
    ...searchStatus,
    fitChecking: 2,
    fitRunning: false,
    fitError: "Model output was incomplete",
  };
  const view = render(
    <MemoryRouter>
      <SearchStatus
        status={{ ...status, fitError: null, fitChecking: 5137 }}
        error={null}
        noSites={false}
      />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("button", { name: "Retry fit" })).toBeNull();
  expect(screen.queryByText(/Retry fit continues/)).toBeNull();
  view.rerender(
    <MemoryRouter>
      <SearchStatus status={status} error={null} noSites={false} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry fit" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("retry_fit", {}));
  expect(run).not.toHaveBeenCalledWith("start_search", expect.anything());
  view.rerender(
    <MemoryRouter>
      <SearchStatus
        status={{ ...status, fitRunning: true }}
        error={null}
        noSites={false}
      />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("button", { name: "Retry fit" })).toBeNull();
  expect(screen.getByText("Checking fit for 2 saved jobs…")).toBeTruthy();
  view.rerender(
    <MemoryRouter>
      <SearchStatus
        status={{ ...status, fitRunning: true, fitChecking: 0 }}
        error={null}
        noSites={false}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText("Updating saved matches…")).toBeTruthy();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Stop fit" }).getAttribute("disabled"),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Stop fit" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("stop_search", {}));
});

it.each([false, true])(
  "offers Try again when a search is paused (existing jobs: %s)",
  async (hasJobs) => {
    if (!hasJobs) {
      store.close();
      store = openJobStore(":memory:");
    }
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    searchStatus = {
      ...searchStatus,
      search,
      parked: {
        owner: "nestor",
        requestRejected: true,
        message: "Nestor sent an invalid request to the AI provider.",
        providerMessage: null,
      },
    };
    type Run = (name: string, input: unknown) => Promise<unknown>;
    const jobs = (window as unknown as { nestor: { jobs: { run: Run } } })
      .nestor.jobs;
    const run = jobs.run;
    const resumed: unknown[] = [];
    jobs.run = (name: string, input: unknown) => {
      if (name === "keep_reading") {
        resumed.push(input);
        return Promise.resolve(search);
      }
      return run(name, input);
    };
    render(
      <MemoryRouter>
        <ToastProvider>
          <FindJobsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    if (hasJobs) {
      // Equal scores sort newest first. A different test's open job
      // must not be needed to populate a paused search.
      await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 3"));
    } else {
      expect(
        await screen.findByText(
          "Search paused: Nestor sent an invalid AI request",
        ),
      ).toBeTruthy();
      expect(screen.getByText(/tries again when Nestor restarts/)).toBeTruthy();
    }
    const controls = within(screen.getByRole("region", { name: "Search" }));
    expect(controls.getByRole("button", { name: "Stop search" })).toBeTruthy();
    fireEvent.click(controls.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(resumed).toEqual([{}]));
  },
);

it("keeps Show all and Re-checking fit legible without single-line truncation in the summary bar", async () => {
  store.setFit(
    ids.map((id, i) => ({
      id,
      score: [90, 20, 30][i]!,
      summary: "",
      reasons: [],
      gaps: [],
    })),
  );
  pastSearch();
  searchStatus = {
    ...searchStatus,
    fitChecking: 5,
    fitRechecking: 5,
    fitRunning: true,
  };
  renderScreen();

  const scope = () =>
    document.querySelector("[data-list-scope]")?.textContent ?? "";
  await waitFor(() =>
    expect(scope()).toBe(
      "1 of 3 jobs · 2 below good fit · Show all · Re-checking fit for 5 jobs",
    ),
  );

  const summaryContainer = document.querySelector<HTMLElement>(
    "[data-list-summary]",
  );
  expect(summaryContainer).toBeTruthy();
  expect(summaryContainer!.closest("[data-list-status]")?.classList).toContain(
    "min-h-13",
  );
  expect(summaryContainer!.classList).toContain("self-start");
  expect(summaryContainer!.className).not.toContain("truncate");

  const showAll = within(summaryContainer!).getByRole("button", {
    name: "Show all",
  });
  expect(showAll.className).toContain("shrink-0");
  expect(showAll.className).toContain("whitespace-nowrap");

  const rechecking = within(summaryContainer!).getByRole("status");
  expect(rechecking.textContent).toBe("Re-checking fit for 5 jobs");
  expect(rechecking.className).toContain("inline-block");
});

it("limits prioritize_fit to a viewport-sized window of 36 visible rows", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 60 }, (_, index) => job(index + 10)),
  });
  store.setFit(
    added.map((id) => ({
      id,
      score: 85,
      summary: "Assessed fit",
      reasons: [],
      gaps: [],
    })),
  );
  renderScreen();
  await waitFor(() => {
    const latest = fitViews.at(-1);
    expect(latest).toBeDefined();
    expect(latest!.length).toBe(36);
  });
});

it("offers Re-score saved jobs in the header, previews before running and keeps list keys quiet while it is open", async () => {
  type Run = (name: string, input: unknown) => Promise<unknown>;
  const jobs = (window as unknown as { nestor: { jobs: { run: Run } } }).nestor
    .jobs;
  const base = jobs.run;
  const rescoreCalls: [string, unknown][] = [];
  const moves: unknown[] = [];
  jobs.run = (name: string, input: unknown) => {
    if (name === "rescore_saved_preview") {
      rescoreCalls.push([name, input]);
      return Promise.resolve({
        scope: "found",
        rowCount: 3,
        foundCount: 3,
        hiddenCount: 0,
        cachedCount: 3,
        deferredCount: 0,
        alreadyQueuedCount: 0,
        estimatedBatches: 1,
        estimatedInputTokens: 4000,
        estimatedCachedInputTokens: 0,
        estimatedOutputTokens: 600,
        estimatedListCostUsd: 0.002,
        estimatedAllowanceUsd: 0.001,
        modelLabel: "deepseek-v4.1-flash",
      });
    }
    if (name === "rescore_saved_jobs") rescoreCalls.push([name, input]);
    if (name === "move_jobs") moves.push(input);
    return base(name, input);
  };
  renderScreen();
  await waitFor(() => expect(openTitle()).not.toBeNull());
  const header = document.querySelector<HTMLElement>(
    "[data-page-header-actions]",
  )!;
  fireEvent.click(
    within(header).getByRole("button", { name: "Re-score saved jobs" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Re-score saved jobs" });
  expect(await within(dialog).findByText("3 jobs")).toBeTruthy();
  expect(within(dialog).getByText("<$0.01 OpenCode Go allowance")).toBeTruthy();
  // A list shortcut pressed with the preview open moves nothing.
  fireEvent.keyDown(document.body, { key: "s" });
  fireEvent.keyDown(document.body, { key: "h" });
  await act(() => Promise.resolve());
  expect(moves).toEqual([]);
  expect(rescoreCalls).toEqual([["rescore_saved_preview", { scope: "found" }]]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Re-score saved jobs" }),
    ).toBeNull(),
  );
  expect(rescoreCalls.map(([name]) => name)).not.toContain(
    "rescore_saved_jobs",
  );
  // Closed, the same key works again.
  fireEvent.keyDown(document.body, { key: "s" });
  await waitFor(() => expect(moves).toHaveLength(1));
});

it("does not offer Re-score saved jobs when nothing is saved in Found or Hidden", async () => {
  store.close();
  store = openJobStore(":memory:");
  renderScreen();
  expect(await screen.findByText("No jobs yet")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Re-score saved jobs" }),
  ).toBeNull();
});

it("opens the specific saved location of a similar role without merging postings", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: ["Lisbon", "Oslo"].map((location, index) => ({
      ...job(index + 4),
      title: job(1).title,
      company: job(1).company,
      location,
    })),
  });
  expect(added).toHaveLength(2);
  const [hidden, shortlisted] = added as [number, number];
  store.setStage([hidden], "hidden");
  store.setStage([shortlisted], "shortlisted");
  store.setFit([
    { id: hidden, score: 0, summary: "Saved", reasons: [], gaps: [] },
  ]);
  render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${ids[0]}`]}>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByText("2 similar postings at this employer"),
  );
  const link = await screen.findByRole("link", {
    name: /Lisbon.*Hidden.*Last score 0/,
  });
  expect(link.getAttribute("href")).toBe(`/job-finder/discovery?job=${hidden}`);
  expect(
    screen
      .getByRole("link", { name: /Oslo.*Shortlisted/ })
      .getAttribute("href"),
  ).toBe(`/job-finder/review-queue?jobId=${shortlisted}`);
  fireEvent.click(link);
  await waitFor(() => {
    expect(fitViews.at(-1)?.[0]).toBe(hidden);
    expect(screen.queryByRole("link", { name: /Lisbon.*Hidden/ })).toBeNull();
  });
  fireEvent.click(
    await screen.findByText("2 similar postings at this employer"),
  );
  fireEvent.click(await screen.findByRole("link", { name: /Remote.*Found/ }));
  await waitFor(() => expect(fitViews.at(-1)?.[0]).toBe(ids[0]));
});

it("shows a prior application under another title before expanding similar postings", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: ["former", "new"].map((slug, i) => ({
      ...job(i + 4),
      company: "Spool",
      title: i === 0 ? "Platform Engineer" : "Product Engineer",
      url: `https://board.example.test/jobs/550011-${slug}`,
      sourceJobId: null,
    })),
  });
  expect(added).toHaveLength(2);
  const [previous, current] = added as [number, number];
  store.sql("INSERT INTO job_keys (key, job_id) VALUES (?, ?)").run("id:board:550011", previous);
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(previous);
  render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${current}`]}>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByText("You already applied to this posting"));
  expect(await screen.findByRole("link", {
    name: /Platform Engineer.*Same board posting 550011.*Applied/,
  })).toBeTruthy();
});

it("keeps the employer with the eligibility warning when the list narrows", async ({
  onTestFinished,
}) => {
  const width = vi
    .spyOn(Element.prototype, "clientWidth", "get")
    .mockReturnValue(320);
  const measure = vi
    .spyOn(Element.prototype, "scrollWidth", "get")
    .mockImplementation(function (this: Element) {
      return (this.getAttribute("data-text") ?? "").length * 7;
    });
  onTestFinished(() => {
    width.mockRestore();
    measure.mockRestore();
  });
  pastSearch();
  store.setFit([
    {
      id: ids[0]!,
      score: 68,
      summary: "Check summer hours",
      reasons: [],
      gaps: [],
      limit: { kind: "eligibility_unconfirmed", countries: ["US"] },
    },
  ]);
  renderScreen();
  const row = await screen.findByRole("button", {
    name: /Eligibility unclear, Spool 1, Remote, Check summer hours/,
  });
  const label = within(row).getByText("Eligibility unclear · Spool 1");
  expect(label.closest("[data-fit-overflow]")).not.toBeNull();
  expect(label.closest("[data-fit-none],.sr-only")).toBeNull();
});

it("opens unresolved eligibility from an empty list and keeps a known restriction separate", async () => {
  pastSearch();
  store.setFit(
    ids.map((id, index) => ({
      id,
      score: 28 + index,
      summary: "Saved assessment",
      eligibility: {
        assessment: "review" as const,
        explanation: "The board says remote but the employer only lists Canada.",
        quote: "Canada",
        countries: ["CA"],
        kind: "country_remote" as const,
      },
      reasons: [],
      gaps: [],
      limit: {
        kind:
          index === 0
            ? ("eligibility_unconfirmed" as const)
            : ("eligibility" as const),
        countries: ["US"],
      },
    })),
  );
  renderScreen();
  fireEvent.click(
    await screen.findByRole("button", { name: "Review unclear eligibility" }),
  );
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 1"));
  expect(
    await screen.findByRole("heading", { name: "Eligibility unclear" }),
  ).toBeTruthy();
  expect(screen.getByText(/^Eligibility unclear · /)).toBeTruthy();
  expect(screen.getByText("Saved location · Remote")).toBeTruthy();
  expect(screen.getByText("The board says remote but the employer only lists Canada.")).toBeTruthy();
  expect(screen.queryByText("Supply Chain Analyst 2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to Found" }));
  expect(
    await screen.findByRole("button", { name: "Review unclear eligibility" }),
  ).toBeTruthy();
});

it("reviews every fit locally, compares old reasons and confirms only the previewed IDs after matches change", async () => {
  const [a, b] = ids as [number, number];
  store.setFit([
    {
      id: a,
      score: 40,
      summary: "Earlier C++ gap",
      short: "Earlier short reason",
      reasons: [],
      gaps: ["Win32"],
    },
    { id: b, score: 35, summary: "Lower score", reasons: [], gaps: [] },
  ]);
  store.setFit([
    {
      id: a,
      score: 67,
      summary: "Current assessment",
      reasons: ["Transferable experience"],
      gaps: [],
    },
  ]);
  store
    .sql("UPDATE job_details SET description=? WHERE job_id=?")
    .run("Looking for C++ and .NET", b);
  store.syncFitContext("new-profile");
  pastSearch();
  const jobs = window.nestor.jobs;
  const base = jobs.run.bind(jobs);
  const confirm = vi.fn();
  Object.assign(jobs, {
    run: (
      name: Parameters<typeof base>[0],
      input: Parameters<typeof base>[1],
    ) => {
      if (
        name === "fit_history" &&
        "id" in input &&
        typeof input.id === "number"
      )
        return Promise.resolve(store.fitHistory(input.id));
      if (name === "rescore_selected_preview")
        return Promise.resolve(
          store.previewSelectedFits(SelectedFitPreviewSchema.parse(input)),
        );
      if (name === "rescore_selected_jobs") {
        const { ids } = SelectedFitIdsSchema.parse(input);
        confirm(ids);
        return Promise.resolve({
          queued: store.queueSelectedFits(ids).length,
          status: searchStatus,
        });
      }
      return base(name, input);
    },
  });
  renderScreen();
  fireEvent.click(await screen.findByRole("button", { name: "Good+" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Review saved jobs" }),
  );
  await waitFor(() => expect(fitViews.at(-1)).toEqual([]));
  fitViews.length = 0;
  fireEvent.change(screen.getByRole("textbox", { name: "Search saved jobs" }), {
    target: { value: "C++" },
  });
  const scope = () => document.querySelector("[data-list-scope]")?.textContent;
  await waitFor(() => expect(scope()).toBe("2 jobs"));
  fireEvent.keyDown(document.body, { key: "j" });
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  expect(await screen.findByText("Description")).toBeTruthy();
  const search = screen.getByRole("textbox", { name: "Search saved jobs" });
  fireEvent.change(search, { target: { value: ".NET C++ C+" } });
  await waitFor(() => expect(scope()).toBe("1 job"));
  const excerpt = screen.getByText("Description").nextElementSibling!;
  expect(excerpt.textContent).toBe("Looking for C++ and .NET");
  expect(
    [...excerpt.querySelectorAll("mark")].map((m) => m.textContent),
  ).toEqual(["C++", ".NET"]);
  fireEvent.change(search, { target: { value: "C++" } });
  await waitFor(() => expect(scope()).toBe("2 jobs"));
  fireEvent.click(screen.getByRole("button", { name: "Newly Good" }));
  await waitFor(() => expect(scope()).toBe("1 job"));
  const comparison = await screen.findByText("40 → 67");
  fireEvent.click(comparison);
  expect(
    within(comparison.closest("details")!).getByText("Earlier C++ gap"),
  ).toBeTruthy();
  expect(
    within(comparison.closest("details")!).getByText("Earlier short reason"),
  ).toBeTruthy();
  expect(screen.getByText("After · 67")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "All fits" }));
  await waitFor(() => expect(scope()).toBe("2 jobs"));
  fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Re-score 2 selected jobs" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Re-score selected jobs",
  });
  const submit = await within(dialog).findByRole("button", {
    name: "Re-score 2 jobs",
  });
  expect(within(dialog).getByText("Estimated cost")).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  act(() => {
    store.setStage([a], "hidden");
    store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...job(99), description: "C++" }],
    });
  });
  fireEvent.click(submit);
  await waitFor(() => expect(confirm).toHaveBeenCalledWith([a, b]));
  expect(store.getJobForFit(b)?.fitForceRescore).toBe(true);
  expect(fitViews).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Back to Found" }));
  expect(screen.getByLabelText<HTMLInputElement>("Filter jobs").value).toBe("");
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Good+" })
        .getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  await waitFor(() => expect(fitViews.some((view) => view.length)).toBe(true));
  expect(fitViews.flat()).not.toContain(b);
});

it("reopens Newly Good without a viewport request and previews a single job without queuing it", async () => {
  const id = ids[0]!;
  store.setFit([{ id, score: 56, summary: "Previous", reasons: [], gaps: [] }]);
  store.setFit([{ id, score: 70, summary: "Revised", reasons: [], gaps: [] }]);
  // Leave a different job pinned in normal Found before remounting the screen.
  const previous = render(
    <MemoryRouter initialEntries={[`/job-finder/discovery?job=${ids[1]}`]}>
      <ToastProvider>
        <FindJobsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(openTitle()).toBe("Supply Chain Analyst 2"));
  previous.unmount();
  fitViews.length = 0;
  window.localStorage.setItem("nestor.find-jobs.saved-review", "new_good");
  const jobs = window.nestor.jobs;
  const base = jobs.run.bind(jobs);
  const calls = vi.fn();
  Object.assign(jobs, {
    run: (
      name: Parameters<typeof base>[0],
      input: Parameters<typeof base>[1],
    ) => {
      if (
        name === "fit_history" &&
        "id" in input &&
        typeof input.id === "number"
      )
        return Promise.resolve(store.fitHistory(input.id));
      if (name.startsWith("rescore_")) calls(name, input);
      if (name === "rescore_selected_preview")
        return Promise.resolve(
          store.previewSelectedFits(SelectedFitPreviewSchema.parse(input)),
        );
      return base(name, input);
    },
  });
  renderScreen();
  expect(
    (await screen.findByRole("button", { name: "Newly Good" })).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  fireEvent.click(
    await screen.findByRole("button", { name: "Re-score this job" }),
  );
  expect(openTitle()).toBe("Supply Chain Analyst 1");
  const dialog = await screen.findByRole("dialog", {
    name: "Re-score selected jobs",
  });
  expect(await within(dialog).findByText("1 job")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(calls).toHaveBeenCalledExactlyOnceWith("rescore_selected_preview", {
    ids: [id],
  });
  expect(fitViews).toEqual([]);
  expect(
    screen.queryByRole("button", { name: "Re-score saved jobs" }),
  ).toBeNull();
});

it("shows an auto-hidden ineligible job clearly in Hidden and moves it back to Found on Show again", async () => {
  const [blockedId] = ids as [number];
  const initialFound = store.stageCounts().found;
  store.setFit([
    {
      id: blockedId,
      score: 14,
      summary: "Strong match, but requires US work authorization.",
      reasons: ["Role fit"],
      gaps: ["US work authorization"],
      limit: { kind: "eligibility", countries: ["US"] },
      eligibility: {
        assessment: "blocked",
        explanation: "Requires US work authorization without sponsorship.",
        quote: "US work authorization required",
        kind: "country_remote",
        countries: ["US"],
      },
    },
  ]);
  expect(store.stageCounts()).toMatchObject({
    found: initialFound - 1,
    hidden: 1,
  });
  pastSearch();
  renderScreen();

  fireEvent.click(await screen.findByRole("button", { name: /^Hidden,/u }));
  expect(
    await screen.findByText(
      "Hidden automatically: Not eligible: Requires US work authorization without sponsorship.",
    ),
  ).toBeTruthy();

  fireEvent.click(await screen.findByRole("button", { name: /Show again/u }));
  await waitFor(() =>
    expect(store.stageCounts()).toMatchObject({
      found: initialFound,
      hidden: 0,
    }),
  );
  expect(store.getJob(blockedId)).toMatchObject({
    stage: "found",
    stageNote: null,
  });
  expect(store.getJob(blockedId)?.hideOwner).toBeUndefined();
});
