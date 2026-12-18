// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { JobChange, JobListQuery } from "@nestor/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useJobList, type JobListFilter } from "./use-job-list";
import { useStageCounts } from "./use-stage-counts";
import { HOLD_MS, useStoreList } from "./use-store-list";
import { affectsTracker } from "../applications/tracker-format";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as { nestor?: unknown }).nestor;
});

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    wait,
    release: () => {
      release();
      return wait;
    },
  };
}

// Snapshot each IPC result before delaying delivery. The cursor is the last
// job id, so reordering the prefix can also change the next page's cursor.
function install(size: number) {
  const rows = Array.from({ length: size }, (_, index) => ({
    id: index + 1,
    title: `Role ${index + 1}`,
  }));
  const counts = {
    found: size,
    hidden: 0,
    shortlisted: 0,
    resume: 0,
    applied: 0,
  };
  let notify!: (change: JobChange) => void;
  let gate: ReturnType<typeof deferred> | undefined;
  let inFlight = 0;
  let peak = 0;
  const pages: Array<{ cursor: string | null; limit: number }> = [];
  const texts: Array<string | undefined> = [];
  const load = async ({
    cursor,
    limit,
    text,
  }: Pick<JobListQuery, "cursor" | "limit"> & { text?: string }) => {
    pages.push({ cursor, limit });
    texts.push(text);
    peak = Math.max(peak, ++inFlight);
    const start =
      cursor === null
        ? 0
        : rows.findIndex((row) => row.id === Number(cursor)) + 1;
    const batch = rows.slice(start, start + limit).map((row) => ({ ...row }));
    const result = {
      rows: batch,
      counts: { ...counts },
      total: rows.length,
      totalCapped: false,
      nextCursor: start + limit < rows.length ? String(batch.at(-1)!.id) : null,
    };
    const held = gate;
    gate = undefined;
    if (held) await held.wait;
    inFlight--;
    return result;
  };
  const loadCounts = vi.fn(() => Promise.resolve({ ...counts }));
  Object.assign(window, {
    nestor: {
      jobs: {
        run: (name: string, query: JobListQuery) =>
          name === "stage_counts" ? loadCounts() : load(query),
        onChange: (listener: typeof notify) => {
          notify = listener;
          return () => undefined;
        },
      },
    },
  });
  return {
    load,
    rows,
    counts,
    pages,
    texts,
    loadCounts,
    peak: () => peak,
    hold: () => {
      gate = deferred();
      return gate.release;
    },
    change: (cause: JobChange["cause"], stages: JobChange["stages"]) =>
      notify({ cause, stages, searchId: null, ids: null }),
  };
}

async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

it("coalesces stage badge reads during writes and skips scoring-only events", async () => {
  const source = install(50);
  const delayed = deferred();
  const initial = { ...source.counts };
  source.loadCounts.mockImplementationOnce(async () => {
    await delayed.wait;
    return initial;
  });
  const { result } = renderHook(() => useStageCounts());
  source.counts.found++;
  for (let i = 0; i < 100; i++) source.change("found", ["found"]);
  expect(source.loadCounts).toHaveBeenCalledTimes(1);
  await act(delayed.release);
  for (let i = 0; i < 100; i++) source.change("fit", ["found"]);
  await tick();
  expect(source.loadCounts).toHaveBeenCalledTimes(2);
  expect(result.current?.found).toBe(51);
});

it("debounces rapid found bursts in useStageCounts and keeps the same counts object when values do not change", async () => {
  const source = install(50);
  const { result } = renderHook(() => useStageCounts());
  await tick();
  expect(source.loadCounts).toHaveBeenCalledTimes(1);
  const firstCounts = result.current;
  expect(firstCounts?.found).toBe(50);

  // Rapid found bursts after initial load coalesce into a single fetch.
  for (let i = 0; i < 20; i++) source.change("found", ["found"]);
  expect(source.loadCounts).toHaveBeenCalledTimes(1);
  await tick();
  expect(source.loadCounts).toHaveBeenCalledTimes(2);
  // Identical counts preserve object reference so parent shells skip re-render.
  expect(result.current).toBe(firstCounts);

  // Changing counts updates immediately on interactive moves.
  source.counts.shortlisted = 1;
  source.change("move", ["found", "shortlisted"]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(source.loadCounts).toHaveBeenCalledTimes(3);
  expect(result.current).not.toBe(firstCounts);
  expect(result.current?.shortlisted).toBe(1);
});

it("keeps 2,000 rows ordered with one active and one trailing refresh over a sustained burst", async () => {
  const source = install(2000);
  const { result } = renderHook(() =>
    useJobList({ stage: "found", sort: "best_fit" }),
  );
  await tick();
  await act(async () => {
    for (let page = 1; page < 40; page++) await result.current.loadMore();
  });
  expect(source.pages).toHaveLength(40);
  expect(result.current.rows).toHaveLength(2000);
  const before = result.current.rows;
  const deep = before[1700]!;
  source.pages.length = 0;

  for (let i = 0; i < 100; i++) source.change("fit", ["hidden"]);
  await tick();
  expect(source.loadCounts).not.toHaveBeenCalled();
  source.counts.hidden = 10;
  for (let i = 0; i < 100; i++)
    source.change("move", ["shortlisted", "hidden"]);
  await tick();
  expect(source.pages).toHaveLength(0);
  expect(source.loadCounts).toHaveBeenCalledTimes(1);
  expect(result.current.rows).toBe(before);
  expect(result.current.counts.hidden).toBe(10);

  const finish = source.hold();
  source.rows.unshift(source.rows.pop()!);
  source.change("fit", ["found"]);
  await tick();
  source.rows[0]!.title = "Updated while reading";
  for (let interval = 0; interval < 8; interval++) {
    for (let i = 0; i < 25; i++) source.change("fit", ["found"]);
    await tick();
  }
  expect(source.pages).toHaveLength(1);
  await act(finish);
  await tick();
  expect(source.peak()).toBe(1);
  expect(source.pages).toHaveLength(20);
  expect(source.pages.filter((page) => !page.cursor)).toHaveLength(2);
  expect(source.pages.every((page) => page.limit === 200)).toBe(true);
  expect(result.current.rows).toEqual(source.rows);
  expect(result.current.rows[1701]).toBe(deep);
  expect(result.current.nextCursor).toBeNull();
});

it("serializes scroll and refresh in both orders and promotes a count update to a cross-stage move", async () => {
  const source = install(180);
  const { result } = renderHook(() => useJobList({ stage: "found" }));
  await tick();
  source.pages.length = 0;
  const finishRefresh = source.hold();
  source.rows.shift();
  source.counts.found--;
  source.counts.hidden++;
  source.change("move", ["shortlisted", "hidden"]);
  source.change("move", ["found", "hidden"]);
  await tick();
  void result.current.loadMore();
  void result.current.loadMore();
  expect(source.pages).toHaveLength(1);
  await act(finishRefresh);
  expect(source.loadCounts).not.toHaveBeenCalled();
  expect(source.pages).toEqual([
    { cursor: null, limit: 50 },
    { cursor: "51", limit: 50 },
  ]);
  expect(result.current.rows).toEqual(source.rows.slice(0, 100));

  const finishPage = source.hold();
  void result.current.loadMore();
  source.rows.unshift({ id: 1, title: "Back" });
  source.counts.found++;
  source.counts.hidden--;
  source.change("undo", ["hidden", "found"]);
  await tick();
  expect(source.pages).toHaveLength(3);
  await act(finishPage);
  expect(source.pages.at(-1)).toEqual({ cursor: null, limit: 150 });
  expect(result.current.rows).toEqual(source.rows.slice(0, 150));
  expect(result.current.counts).toEqual(source.counts);
  expect(result.current.nextCursor).toBe("150");
  expect(source.peak()).toBe(1);
});

it("refreshes changes and Undo in the same view without waiting for a background read", async () => {
  const source = install(60);
  const { result } = renderHook(() =>
    useStoreList({
      key: "tracker",
      load: source.load,
      refreshOn: affectsTracker,
    }),
  );
  await tick();
  const immediate = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  source.rows[0]!.title = "Rejected";
  source.change("tracker", ["applied"]);
  await immediate();
  expect(result.current.rows[0]!.title).toBe("Rejected");
  // This refresh is throttled, but should not delay a manual undo.
  source.change("application", ["applied"]);
  source.rows[0]!.title = "Applied";
  source.change("tracker", ["applied"]);
  await immediate();
  expect(result.current.rows[0]!.title).toBe("Applied");
  expect(source.pages).toHaveLength(3);
  await tick();
  expect(source.pages).toHaveLength(3);
  const release = source.hold();
  source.rows[0]!.title = "Replied";
  source.change("tracker", ["applied"]);
  await immediate();
  source.rows[0]!.title = "Interview";
  source.change("tracker", ["applied"]);
  await act(release);
  expect(result.current.rows[0]!.title).toBe("Interview");
  expect(source.peak()).toBe(1);
});

it("starts a new query at 50 and ignores the stale cursor, queued work and late result", async () => {
  const source = install(400);
  const { result, rerender } = renderHook(
    (key: string) => useStoreList({ key, load: source.load }),
    { initialProps: "old" },
  );
  await tick();
  await act(() => result.current.loadMore());
  const finishOld = source.hold();
  void result.current.refresh();
  void result.current.loadMore();
  source.change("fit", ["found"]);
  source.rows.reverse();
  rerender("new");
  await tick();
  expect(result.current.rows).toEqual(source.rows.slice(0, 50));
  const finishNew = source.hold();
  void result.current.loadMore();
  await act(finishOld);
  void result.current.loadMore();
  await act(finishNew);
  await tick();
  expect(source.pages.slice(2)).toEqual([
    { cursor: null, limit: 100 },
    { cursor: null, limit: 50 },
    { cursor: "351", limit: 50 },
  ]);
  expect(result.current.rows).toEqual(source.rows.slice(0, 100));
});

it("fences optimistic removals and holds changes during editing until one resuming read", async () => {
  const source = install(90);
  const { result, rerender } = renderHook(
    (pauseUpdates: boolean) =>
      useStoreList({ key: "held", load: source.load, pauseUpdates }),
    { initialProps: false },
  );
  await tick();
  const finish = source.hold();
  void result.current.refresh();
  act(() => result.current.removeRows((id) => id === 1));
  await act(finish);
  expect(result.current.rows[0]?.id).toBe(2);
  rerender(true);
  source.rows.shift();
  source.rows[0]!.title = "Updated";
  source.change("move", ["found", "hidden"]);
  source.change("fit", ["found"]);
  await tick();
  expect(source.pages).toHaveLength(2);
  rerender(false);
  await tick();
  expect(source.pages).toHaveLength(3);
  expect(result.current.rows).toEqual(source.rows.slice(0, 50));
});

it("refreshes when sources, work mode, shortlist status or the posting boundary change", async () => {
  const source = install(4);
  const { rerender } = renderHook(
    (query: JobListFilter) => useJobList(query),
    { initialProps: { stage: "found" } as JobListFilter },
  );
  await tick();
  const boundary = "2026-12-14T00:00:00.000Z";
  const changes: JobListFilter[] = [
    { stage: "found", sourceIds: [] },
    { stage: "found", workModes: ["remote"] },
    { stage: "found", workModes: ["hybrid"] },
    { stage: "shortlisted", shortlistStatus: "can_apply" },
    { stage: "shortlisted", shortlistStatus: "applying" },
    { stage: "found", posted: { since: boundary } },
    { stage: "found", posted: { before: boundary } },
  ];
  for (const [i, query] of changes.entries()) {
    rerender(query);
    await tick();
    expect(source.pages).toHaveLength(i + 2);
    rerender({ ...query });
    await tick();
    expect(source.pages).toHaveLength(i + 2);
  }
});

it("skips redundant review scans on trailing/repeated spaces and resets debounce on mid-phrase space", async () => {
  const source = install(60);
  const { result, rerender } = renderHook(
    (text: string) =>
      useJobList({ stage: "found", review: "all", sort: "best_fit", text }),
    { initialProps: "" },
  );
  await tick();
  expect(source.texts).toEqual([""]);
  const initialRows = result.current.rows;

  // Whitespace-only input keeps the exact same query key and rows.
  rerender("   ");
  await tick();
  expect(source.texts).toEqual([""]);
  expect(result.current.rows).toBe(initialRows);

  // Typing pauses updates until 180ms settle; pressing space mid-phrase resets the timer.
  rerender("React");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(source.texts).toEqual([""]);
  rerender("React ");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(source.texts).toEqual([""]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60);
  });
  expect(source.texts).toEqual(["", "React"]);
  expect(result.current.loading).toBe(false);
  const reactRows = result.current.rows;

  // Once settled, adding or removing trailing/leading/extra spaces triggers zero IPC and keeps rows.
  rerender("React  ");
  await tick();
  rerender("  React ");
  await tick();
  rerender("React");
  await tick();
  expect(source.texts).toEqual(["", "React"]);
  expect(result.current.rows).toBe(reactRows);
  expect(result.current.loading).toBe(false);

  // Adding a second term debounces normally and sends collapsed whitespace.
  rerender("React   TypeScript");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180);
  });
  expect(source.texts).toEqual(["", "React", "React TypeScript"]);

  // Clearing text reloads immediately without waiting for the 180ms debounce.
  rerender("");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(source.texts).toEqual(["", "React", "React TypeScript", ""]);
});

it("reads a smaller page size for the first page and each page after it", async () => {
  const source = install(203);
  const { result } = renderHook(() =>
    useStoreList({ key: "column", load: source.load, pageSize: 30 }),
  );
  await tick();
  // One read of 30: the first page is not topped up to the default 50.
  expect(source.pages).toEqual([{ cursor: null, limit: 30 }]);
  expect(result.current.rows).toHaveLength(30);
  await act(() => result.current.loadMore());
  expect(source.pages.at(-1)).toEqual({ cursor: "30", limit: 30 });
  expect(result.current.rows).toHaveLength(60);
});

it("keeps the shown page, marked stale, while another filter in the same list loads, and lets a slow read go after HOLD_MS", async () => {
  const source = install(120);
  const { result, rerender } = renderHook(
    ({ key, holdKey }: { key: string; holdKey?: string }) =>
      useStoreList({ key, holdKey, load: source.load }),
    { initialProps: { key: "any-fit", holdKey: "found" } },
  );
  await tick();
  await act(() => result.current.loadMore());
  expect(result.current.rows).toHaveLength(100);
  const shown = result.current.rows;

  // Every commit while the next filter loads still has the previous rows.
  const finish = source.hold();
  source.rows.splice(0, 110);
  rerender({ key: "strong", holdKey: "found" });
  expect(result.current).toMatchObject({
    rows: shown,
    total: 120,
    loading: true,
    stale: true,
    holdExpired: false,
  });
  // A held page is another query's: no next page of it, and the new query
  // reads one first page, not the held page's length.
  void result.current.loadMore();
  await act(finish);
  expect(result.current).toMatchObject({
    rows: source.rows,
    total: 10,
    loading: false,
    stale: false,
  });
  expect(source.pages.at(-1)).toEqual({ cursor: null, limit: 50 });

  // A read slower than HOLD_MS lets the held rows go, placeholder first.
  const slow = source.hold();
  rerender({ key: "good", holdKey: "found" });
  expect(result.current.stale).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOLD_MS);
  });
  expect(result.current).toMatchObject({
    rows: [],
    loading: true,
    stale: false,
    holdExpired: true,
  });
  await act(slow);
  expect(result.current).toMatchObject({ loading: false, holdExpired: false });

  // Another list (a different tab) starts over at once.
  rerender({ key: "shortlisted", holdKey: "shortlisted" });
  expect(result.current).toMatchObject({ rows: [], stale: false, loading: true });
});
