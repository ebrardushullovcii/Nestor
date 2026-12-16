// @vitest-environment jsdom

import {
  JobSearchSettingsSchema,
  type JobListQueryInput,
  type JobSearchRecord,
  type JobSearchSettingsInput,
  type JobSearchStatus,
  type JobSiteListQuery,
} from "@nestor/contracts";
import {
  createJobSitesStore,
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
import { SearchPanel } from "./search-panel";
import {
  SEARCH_SITE_SELECTION_STORAGE_KEY,
  readStoredSearchSiteSelection,
  writeStoredSearchSiteSelection,
  type SiteSelectionStorage,
} from "./search-site-selection";

let store: JobStore;
let statusListeners: Set<(status: JobSearchStatus) => void>;

function emptyStatus(): JobSearchStatus {
  return {
    search: null,
    sources: [],
    progress: null,
    sourceRevision: 0,
  };
}

function statusWithSearch(search: JobSearchRecord | null): JobSearchStatus {
  return {
    search,
    sources: [],
    progress: null,
    sourceRevision: 1,
  };
}

function seedEnabledSites(count: number): {
  ids: number[];
  himalayasId: number;
} {
  const sites = createJobSitesStore(store);
  const urls = [
    "https://himalayas.app/jobs",
    ...Array.from(
      { length: Math.max(0, count - 1) },
      (_, index) => `https://board-${index + 2}.example.test/jobs`,
    ),
  ];
  sites.add({ text: urls.join("\n") });
  const rows = sites.list({ limit: 100 }).rows;
  const himalayas = rows.find((row) => row.url.includes("himalayas.app"));
  if (!himalayas) throw new Error("Expected Himalayas site to be seeded");
  sites.update({ id: himalayas.id, label: "Himalayas" });
  return {
    ids: rows.map((row) => row.id),
    himalayasId: himalayas.id,
  };
}

function recordSearch(
  settingsInput: JobSearchSettingsInput,
  state: "running" | "done" | "stopped" | "failed" = "done",
  sourcesTotal = 1,
): JobSearchRecord {
  const started = store.searches.start(
    JobSearchSettingsSchema.parse(settingsInput),
    sourcesTotal,
  );
  if (state === "running") return started;
  return store.searches.finish(started.id, state, null)!;
}

function installBridge(options?: {
  getSearchStatus?: () => Promise<JobSearchStatus>;
  onStartSearch?: (input: Record<string, unknown>) => Promise<JobSearchStatus>;
}) {
  const sites = createJobSitesStore(store);
  const sources = createSearchSourcesStore(store);
  const calls: [string, unknown][] = [];
  const run = vi.fn((name: string, input: Record<string, unknown> = {}) => {
    calls.push([name, input]);
    if (name === "list_sites")
      return Promise.resolve(sites.list(input as JobSiteListQuery));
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
    if (name === "search_status")
      return options?.getSearchStatus
        ? options.getSearchStatus()
        : Promise.resolve(emptyStatus());
    if (name === "list_search_sources")
      return Promise.resolve(sources.list(input));
    if (name === "start_search" && options?.onStartSearch)
      return options.onStartSearch(input);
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
  return { run, calls, sites };
}

function renderPanel(props: {
  status: JobSearchStatus;
  onStart?: (settings: ReturnType<typeof JobSearchSettingsSchema.parse>) => void;
  siteTotal?: number | null;
}) {
  const onStart = props.onStart ?? vi.fn();
  const onStop = vi.fn();
  const build = (status: JobSearchStatus) => (
    <MemoryRouter>
      <SearchPanel
        error={null}
        onStart={onStart}
        onStop={onStop}
        siteTotal={props.siteTotal ?? 23}
        starting={false}
        status={status}
      />
    </MemoryRouter>
  );
  const view = render(build(props.status));
  return {
    ...view,
    onStart,
    rerenderStatus: (next: JobSearchStatus) => view.rerender(build(next)),
  };
}

beforeEach(() => {
  store = openJobStore(":memory:");
  statusListeners = new Set();
  window.localStorage.clear();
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("search-site-selection storage helper", () => {
  it("validates stored selections with JobSiteSelectionSchema and rejects invalid or extra-field payloads", () => {
    const invalidPayloads = [
      "{",
      "null",
      "{}",
      JSON.stringify({ all: false, except: [] }),
      JSON.stringify({ all: true, except: [], note: "do not persist" }),
      JSON.stringify({ ids: ["1"] }),
      JSON.stringify({ ids: [0] }),
      JSON.stringify({ ids: [-3] }),
      JSON.stringify({ ids: [1.5] }),
      JSON.stringify({ all: true, except: [0] }),
      JSON.stringify({ all: true, except: [], ids: [1] }),
    ];

    for (const raw of invalidPayloads) {
      window.localStorage.setItem(SEARCH_SITE_SELECTION_STORAGE_KEY, raw);
      expect(readStoredSearchSiteSelection()).toBeNull();
    }

    // Valid omitted `except` normalizes through JobSiteSelectionSchema default.
    window.localStorage.setItem(
      SEARCH_SITE_SELECTION_STORAGE_KEY,
      JSON.stringify({ all: true }),
    );
    expect(readStoredSearchSiteSelection()).toEqual({ all: true, except: [] });

    // Valid explicit IDs and empty IDs round-trip cleanly.
    expect(writeStoredSearchSiteSelection({ ids: [4, 9] })).toBe(true);
    expect(readStoredSearchSiteSelection()).toEqual({ ids: [4, 9] });

    expect(writeStoredSearchSiteSelection({ ids: [] })).toBe(true);
    expect(readStoredSearchSiteSelection()).toEqual({ ids: [] });
  });

  it("handles unavailable or throwing storage without throwing", () => {
    const throwingStorage: SiteSelectionStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(readStoredSearchSiteSelection(throwingStorage)).toBeNull();
    expect(
      writeStoredSearchSiteSelection({ all: true, except: [] }, throwingStorage),
    ).toBe(false);
    expect(readStoredSearchSiteSelection(null)).toBeNull();
    expect(
      writeStoredSearchSiteSelection({ all: true, except: [] }, null),
    ).toBe(false);

    const originalDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "localStorage",
    );
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("localStorage unavailable");
      },
    });
    try {
      expect(readStoredSearchSiteSelection()).toBeNull();
      expect(writeStoredSearchSiteSelection({ all: true, except: [] })).toBe(
        false,
      );
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "localStorage", originalDescriptor);
      }
    }
  });

  it("rejects invalid writes without touching storage", () => {
    const setItem = vi.fn();
    const storage: SiteSelectionStorage = {
      getItem: () => null,
      setItem,
    };
    const invalidSelection = {
      all: true,
      except: [],
      note: "should never persist",
    } as unknown as Parameters<typeof writeStoredSearchSiteSelection>[0];
    expect(writeStoredSearchSiteSelection(invalidSelection, storage)).toBe(
      false,
    );
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("SearchPanel site-selection persistence", () => {
  it("preserves restoring All 23 enabled sites across reload and late-arriving Himalayas-only status without persisting notes or altering history/sites", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      {
        depth: "thorough",
        postedWithin: "week",
        picky: "strict",
        sites: { ids: [himalayasId] },
        note: "previous search note",
      },
      "done",
      1,
    );
    const { sites } = installBridge();

    // Initial mount without stored selection honors last-run fallback (Himalayas only).
    const firstMount = renderPanel({ status: emptyStatus() });
    firstMount.rerenderStatus(statusWithSearch(lastRun));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Anything specific for this search (optional)",
      }).value,
    ).toBe("");
    // Adopting last-run fallback must not write a stored preference yet.
    expect(
      window.localStorage.getItem(SEARCH_SITE_SELECTION_STORAGE_KEY),
    ).toBeNull();

    // Person restores All 23 enabled sites via SitePicker and types a transient note.
    fireEvent.click(screen.getByRole("button", { name: "1 of 23 sites" }));
    const dialog = screen.getByRole("dialog", { name: "Sites to search" });
    fireEvent.click(within(dialog).getByRole("button", { name: "All" }));
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Anything specific for this search (optional)",
      }),
      { target: { value: "remote staff role" } },
    );

    // Storage holds only the validated site selection, never notes.
    const rawStored = window.localStorage.getItem(
      SEARCH_SITE_SELECTION_STORAGE_KEY,
    );
    expect(rawStored).toBe(JSON.stringify({ all: true, except: [] }));
    expect(rawStored).not.toContain("remote staff role");
    expect(rawStored).not.toContain("note");

    // Search history and Profile's enabled sites remain untouched.
    expect(store.searches.get(lastRun.id)?.settings.sites).toEqual({
      ids: [himalayasId],
    });
    expect(sites.list({ filter: "enabled", limit: 1 }).enabledTotal).toBe(23);

    // Simulate reload: unmount, mount with null status first, then deliver late Himalayas status.
    firstMount.unmount();
    const onStart = vi.fn();
    const reloaded = renderPanel({ status: emptyStatus(), onStart });
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();

    reloaded.rerenderStatus(statusWithSearch(lastRun));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Thorough" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Anything specific for this search (optional)",
      }).value,
    ).toBe("");

    // Submitting Search sends All 23 sites with the adopted depth/posted/picky and empty note.
    fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
    expect(onStart).toHaveBeenCalledWith({
      depth: "thorough",
      postedWithin: "week",
      picky: "strict",
      sites: { all: true, except: [] },
      note: "",
    });
  });

  it("preserves explicit checkbox exclusion/subset selections and None across reload", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      { sites: { ids: [himalayasId] } },
      "done",
      1,
    );
    installBridge();

    // Start from stored All sites, then uncheck Himalayas -> { all: true, except: [himalayasId] }.
    writeStoredSearchSiteSelection({ all: true, except: [] });
    const first = renderPanel({ status: statusWithSearch(lastRun) });
    fireEvent.click(
      await screen.findByRole("button", { name: "All 23 sites" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Sites to search" });
    const himalayasCheckbox = await within(dialog).findByRole("checkbox", {
      name: "Himalayas",
    });
    fireEvent.click(himalayasCheckbox);
    expect(
      await screen.findByRole("button", { name: "22 of 23 sites" }),
    ).toBeTruthy();
    expect(readStoredSearchSiteSelection()).toEqual({
      all: true,
      except: [himalayasId],
    });

    first.unmount();
    const second = renderPanel({ status: emptyStatus() });
    second.rerenderStatus(statusWithSearch(lastRun));
    expect(
      await screen.findByRole("button", { name: "22 of 23 sites" }),
    ).toBeTruthy();

    // Choosing None persists { ids: [] } and keeps Search disabled after reload.
    fireEvent.click(screen.getByRole("button", { name: "22 of 23 sites" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Sites to search" }),
      ).getByRole("button", { name: "None" }),
    );
    expect(
      await screen.findByRole("button", { name: "0 of 23 sites" }),
    ).toBeTruthy();
    second.unmount();

    const third = renderPanel({ status: emptyStatus() });
    third.rerenderStatus(statusWithSearch(lastRun));
    expect(
      await screen.findByRole("button", { name: "0 of 23 sites" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /^Search$/ })
        .disabled,
    ).toBe(true);
  });

  it("keeps an explicit SitePicker change made before late status arrives", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      {
        depth: "thorough",
        postedWithin: "week",
        sites: { ids: [himalayasId] },
        note: "old note",
      },
      "done",
      1,
    );
    installBridge();

    const view = renderPanel({ status: emptyStatus() });
    fireEvent.click(
      await screen.findByRole("button", { name: "All 23 sites" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Sites to search" });
    fireEvent.click(within(dialog).getByRole("button", { name: "All" }));
    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Anything specific for this search (optional)",
      }),
      { target: { value: "keep my note" } },
    );

    // Late status arrives with Himalayas only: must not clobber explicit All or typed note.
    view.rerenderStatus(statusWithSearch(lastRun));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Thorough" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Anything specific for this search (optional)",
      }).value,
    ).toBe("keep my note");
    expect(
      window.localStorage.getItem(SEARCH_SITE_SELECTION_STORAGE_KEY),
    ).toBe(JSON.stringify({ all: true, except: [] }));
  });

  it("honors last-run fallback when no selection is stored (including when status is already present on mount)", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      {
        sites: { ids: [himalayasId] },
        note: "never carry over",
      },
      "done",
      1,
    );
    installBridge();

    renderPanel({ status: statusWithSearch(lastRun) });
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Anything specific for this search (optional)",
      }).value,
    ).toBe("");
    expect(
      window.localStorage.getItem(SEARCH_SITE_SELECTION_STORAGE_KEY),
    ).toBeNull();
  });

  it("does not let a running or completed Assistant / one-site retry override the person's chosen draft or stored selection", async () => {
    const { himalayasId } = seedEnabledSites(23);
    writeStoredSearchSiteSelection({ all: true, except: [] });
    installBridge();

    // Start idle on All 23 sites, then open SitePicker popover and start a running one-site retry.
    const view = renderPanel({ status: emptyStatus() });
    fireEvent.click(
      await screen.findByRole("button", { name: "All 23 sites" }),
    );
    const runningOneSite = recordSearch(
      {
        depth: "thorough",
        postedWithin: "week",
        sites: { ids: [himalayasId] },
      },
      "running",
      1,
    );
    view.rerenderStatus(statusWithSearch(runningOneSite));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();

    // Clicking inside an already-open portaled SitePicker while running must not mutate draft or storage.
    const openDialog = screen.queryByRole("dialog", { name: "Sites to search" });
    if (openDialog) {
      fireEvent.click(within(openDialog).getByRole("button", { name: "None" }));
    }
    expect(readStoredSearchSiteSelection()).toEqual({ all: true, except: [] });

    // Once the one-site run finishes, SearchPanel returns to All 23 sites.
    const finishedOneSite = store.searches.finish(
      runningOneSite.id,
      "done",
      null,
    )!;
    view.rerenderStatus(statusWithSearch(finishedOneSite));
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    expect(readStoredSearchSiteSelection()).toEqual({ all: true, except: [] });

    // Reloading while a one-site retry is running still restores All 23 sites when it finishes.
    view.unmount();
    const secondRun = recordSearch(
      { sites: { ids: [himalayasId] } },
      "running",
      1,
    );
    const reloaded = renderPanel({ status: emptyStatus() });
    reloaded.rerenderStatus(statusWithSearch(secondRun));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();
    reloaded.rerenderStatus(
      statusWithSearch(store.searches.finish(secondRun.id, "done", null)),
    );
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
  });

  it("does not let a running Assistant / one-site retry overwrite an unstored default draft when it finishes", async () => {
    const { himalayasId } = seedEnabledSites(23);
    installBridge();

    const view = renderPanel({ status: emptyStatus() });
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();

    const runningOneSite = recordSearch(
      { sites: { ids: [himalayasId] } },
      "running",
      1,
    );
    view.rerenderStatus(statusWithSearch(runningOneSite));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();

    const finishedOneSite = store.searches.finish(
      runningOneSite.id,
      "done",
      null,
    )!;
    view.rerenderStatus(statusWithSearch(finishedOneSite));
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    expect(
      window.localStorage.getItem(SEARCH_SITE_SELECTION_STORAGE_KEY),
    ).toBeNull();
  });

  it("preserves All 23 sites submitted from SearchPanel after a later one-site retry and reload", async () => {
    const { himalayasId } = seedEnabledSites(23);
    installBridge();

    const onStart = vi.fn();
    const first = renderPanel({ status: emptyStatus(), onStart });
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(readStoredSearchSiteSelection()).toEqual({ all: true, except: [] });

    first.unmount();

    // Later one-site retry becomes the latest search record in SQLite.
    const oneSiteRetry = recordSearch(
      { sites: { ids: [himalayasId] } },
      "done",
      1,
    );
    const reloaded = renderPanel({ status: emptyStatus() });
    reloaded.rerenderStatus(statusWithSearch(oneSiteRetry));
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
  });

  it("falls back cleanly to last-run sites when stored preference is corrupt or fails schema validation", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      { sites: { ids: [himalayasId] } },
      "done",
      1,
    );
    installBridge();

    window.localStorage.setItem(
      SEARCH_SITE_SELECTION_STORAGE_KEY,
      JSON.stringify({ all: true, except: [], note: "invalid extra field" }),
    );
    const view = renderPanel({ status: emptyStatus() });
    view.rerenderStatus(statusWithSearch(lastRun));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();
  });

  it("keeps working when localStorage is unavailable or throws on read/write", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      { sites: { ids: [himalayasId] } },
      "done",
      1,
    );
    installBridge();

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    const view = renderPanel({ status: emptyStatus() });
    view.rerenderStatus(statusWithSearch(lastRun));
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "1 of 23 sites" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Sites to search" }),
      ).getByRole("button", { name: "All" }),
    );
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
  });

  it("handles stored site IDs that were later disabled in Profile without changing enabled sites", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const { sites } = installBridge();
    sites.update({ id: himalayasId, enabled: false });
    writeStoredSearchSiteSelection({ ids: [himalayasId] });

    renderPanel({ status: emptyStatus(), siteTotal: 22 });
    expect(
      await screen.findByRole("button", { name: "0 of 22 sites" }),
    ).toBeTruthy();
    expect(sites.get(himalayasId)?.enabled).toBe(false);
    expect(sites.list({ filter: "enabled", limit: 1 }).enabledTotal).toBe(22);

    // Person can restore All 22 currently enabled sites from the picker.
    fireEvent.click(screen.getByRole("button", { name: "0 of 22 sites" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Sites to search" }),
      ).getByRole("button", { name: "All" }),
    );
    expect(
      await screen.findByRole("button", { name: "All 22 sites" }),
    ).toBeTruthy();
    expect(readStoredSearchSiteSelection()).toEqual({ all: true, except: [] });
  });

  it("keeps restored All 23 sites across a full FindJobsScreen reload with late-arriving search_status", async () => {
    const { himalayasId } = seedEnabledSites(23);
    const lastRun = recordSearch(
      {
        depth: "quick",
        postedWithin: "month",
        sites: { ids: [himalayasId] },
        note: "himalayas only run",
      },
      "done",
      1,
    );

    let resolveStatus!: (status: JobSearchStatus) => void;
    const makeDeferredStatus = () =>
      new Promise<JobSearchStatus>((resolve) => {
        resolveStatus = resolve;
      });
    let pendingStatus = makeDeferredStatus();
    installBridge({
      getSearchStatus: () => pendingStatus,
    });

    const first = render(
      <MemoryRouter>
        <ToastProvider>
          <FindJobsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    // First load resolves late with Himalayas-only last run (no stored preference yet).
    await act(async () => {
      resolveStatus(statusWithSearch(lastRun));
      await Promise.resolve();
    });
    expect(
      await screen.findByRole("button", { name: "1 of 23 sites" }),
    ).toBeTruthy();

    // Person restores All 23 enabled sites via SitePicker.
    fireEvent.click(screen.getByRole("button", { name: "1 of 23 sites" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Sites to search" }),
      ).getByRole("button", { name: "All" }),
    );
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();

    // Reload FindJobsScreen with a fresh deferred search_status IPC.
    first.unmount();
    pendingStatus = makeDeferredStatus();
    render(
      <MemoryRouter>
        <ToastProvider>
          <FindJobsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();

    await act(async () => {
      resolveStatus(statusWithSearch(lastRun));
      await Promise.resolve();
    });

    // Still All 23 sites after late-arriving Himalayas-only status!
    expect(
      await screen.findByRole("button", { name: "All 23 sites" }),
    ).toBeTruthy();
    expect(store.searches.get(lastRun.id)?.settings.sites).toEqual({
      ids: [himalayasId],
    });
  });
});
