import { createJobSitesStore, openJobStore, type JobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

const powerListeners = new Map<string, Set<() => void>>();
const activeBlockers = new Set<number>();
let nextBlockerId = 100;
let activeStore: JobStore | null = null;
let stopSearchCalls = 0;

vi.mock("electron", () => ({
  app: {
    isReady: () => true,
    whenReady: () => Promise.resolve(),
  },
  powerMonitor: {
    on: vi.fn((event: string, listener: () => void) => {
      let set = powerListeners.get(event);
      if (!set) {
        set = new Set();
        powerListeners.set(event, set);
      }
      set.add(listener);
    }),
    removeListener: vi.fn((event: string, listener: () => void) => {
      powerListeners.get(event)?.delete(listener);
    }),
  },
  powerSaveBlocker: {
    start: vi.fn(() => {
      const id = nextBlockerId++;
      activeBlockers.add(id);
      return id;
    }),
    isStarted: vi.fn((id: number) => activeBlockers.has(id)),
    stop: vi.fn((id: number) => {
      activeBlockers.delete(id);
    }),
  },
}));

vi.mock("./job-store", () => ({
  getJobStore: () => {
    if (!activeStore) {
      activeStore = openJobStore(":memory:");
    }
    return activeStore;
  },
}));

vi.mock("./job-finder/runtime", () => ({
  startJobFinderRuntime: vi.fn(() =>
    Promise.resolve({
      profileService: {
        setActivityControl: vi.fn(() => Promise.resolve()),
      },
    }),
  ),
  noteExplicitUserStart: vi.fn(),
}));

vi.mock("./applications", () => ({
  getApplicationService: vi.fn(() =>
    Promise.resolve({
      wake: vi.fn(),
      stopApplication: vi.fn(() => Promise.resolve(true)),
    }),
  ),
}));

vi.mock("./browser/load-embedded-browser", () => ({
  isEmbeddedBrowserClosedByPerson: vi.fn(() => Promise.resolve(false)),
}));

vi.mock("./job-commands", () => ({
  runJobCommand: vi.fn((name: string, input: unknown) => {
    if (name === "start_search" && activeStore) {
      const record = activeStore.searches.start(
        input as Parameters<JobStore["searches"]["start"]>[0],
        1,
      );
      return Promise.resolve({
        search: record,
        sources: [],
        progress: null,
        sourceRevision: 1,
      });
    }
    if (name === "stop_search") {
      stopSearchCalls += 1;
      return Promise.resolve({
        search: null,
        sources: [],
        progress: null,
        sourceRevision: 1,
      });
    }
    return Promise.resolve(null);
  }),
  getCurrentJobSearchStatus: () => ({
    search: activeStore?.searches.latest() ?? null,
    sources: [],
    progress: null,
    sourceRevision: 1,
  }),
  onJobSearchStatus: () => () => {},
}));

describe("Electron Daily run service lifecycle & clean quit", () => {
  afterEach(async () => {
    const { stopDailyRunScheduler, rearmDailyRunForStartup } = await import(
      "./daily-run"
    );
    stopDailyRunScheduler();
    rearmDailyRunForStartup();
    activeStore?.close();
    activeStore = null;
    powerListeners.clear();
    activeBlockers.clear();
    stopSearchCalls = 0;
  });

  it("holds powerSaveBlocker only during an active cycle and releases blocker, listeners, and startup timers synchronously on quit", async () => {
    const {
      rearmDailyRunForStartup,
      runDailyRunAction,
      scheduleDailyRunStartup,
      startDailyRunScheduler,
      stopDailyRunScheduler,
    } = await import("./daily-run");

    rearmDailyRunForStartup();
    activeStore = openJobStore(":memory:");
    createJobSitesStore(activeStore).add({
      text: "https://jobs.example.test",
    });

    // Startup timer can be cancelled cleanly before firing.
    scheduleDailyRunStartup(60_000);
    stopDailyRunScheduler();
    rearmDailyRunForStartup();

    startDailyRunScheduler();
    expect(activeBlockers.size).toBe(0);
    expect(powerListeners.get("suspend")?.size ?? 0).toBe(1);
    expect(powerListeners.get("resume")?.size ?? 0).toBe(1);
    expect(powerListeners.get("unlock-screen")?.size ?? 0).toBe(1);

    // Starting a cycle acquires exactly one powerSaveBlocker.
    await runDailyRunAction({ action: "run_now" });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(activeBlockers.size).toBe(1);

    // Synchronous quit teardown releases powerSaveBlocker, removes powerMonitor
    // listeners, and stops the active search so electron.exe exits cleanly.
    stopDailyRunScheduler();
    expect(activeBlockers.size).toBe(0);
    expect(powerListeners.get("suspend")?.size ?? 0).toBe(0);
    expect(powerListeners.get("resume")?.size ?? 0).toBe(0);
    expect(powerListeners.get("unlock-screen")?.size ?? 0).toBe(0);
    expect(stopSearchCalls).toBeGreaterThanOrEqual(1);
  });
});
