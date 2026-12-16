// @vitest-environment jsdom

import type { JobRow } from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  ListPane,
  NO_SELECTION,
  prepareListRowTransition,
  toggleSelection,
  useListKeys,
  type ListSelection,
} from "@renderer/features/job-lists";

import type * as JobFormat from "@renderer/features/job-lists/job-format";

import { FindJobsRow } from "./find-jobs-list";

// Every FindJobsRow render describes its fit once: count them.
const renders = vi.hoisted(() => ({ count: 0 }));
vi.mock("@renderer/features/job-lists/job-format", async (importOriginal) => {
  const actual = await importOriginal<typeof JobFormat>();
  return {
    ...actual,
    describeFit: (...args: Parameters<typeof actual.describeFit>) => {
      renders.count += 1;
      return actual.describeFit(...args);
    },
  };
});

function row(id: number): JobRow {
  return {
    id,
    stage: "found",
    stageChangedAt: "2026-10-27T00:00:00.000Z",
    stageNote: null,
    title: `Designer ${id}`,
    company: "Acme",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: 70,
    fitSummary: "Close to the brief",
    postedAt: null,
    foundAt: "2026-10-27T00:00:00.000Z",
    searchId: null,
    sourceLabel: "Board",
    sourceCount: 1,
  };
}

/** The Find jobs list as the screen wires it: stable handlers, J/K keys. */
function FoundJobs(props: {
  rows: readonly JobRow[];
  onVisibleRows?: (rows: readonly JobRow[]) => void;
}) {
  const [activeId, setActiveId] = useState<number | null>(
    props.rows[0]?.id ?? null,
  );
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const activate = useCallback((id: number) => setActiveId(id), []);
  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, props.rows),
      ),
    [props.rows],
  );
  useListKeys({
    rows: props.rows,
    activeId,
    setActiveId,
    toggle,
    selectAll: () => undefined,
    clearSelection: () => setSelection(NO_SELECTION),
  });
  return (
    <ListPane
      activeId={activeId}
      empty={null}
      hasMore={false}
      label="Found jobs"
      loading={false}
      onLoadMore={() => undefined}
      {...(props.onVisibleRows ? { onVisibleRows: props.onVisibleRows } : {})}
      onSelectionChange={setSelection}
      renderRow={(job, state) => (
        <FindJobsRow
          {...state}
          onActivate={activate}
          onToggle={toggle}
          row={job}
        />
      )}
      rows={props.rows}
      selectedCount={selection.ids.size}
      selection={selection}
      total={props.rows.length}
      totalCapped={false}
      windowed
    />
  );
}

/** The list's scroll box is this tall; jsdom lays nothing out. */
const VIEW_HEIGHT = 640;

beforeEach(() => {
  renders.count = 0;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-locked-pane-scroll-region")
        ? VIEW_HEIGHT
        : 0;
    },
  );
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const items = () => document.querySelectorAll("li");
const rowNamed = (title: string) =>
  screen.getByRole("checkbox", { name: `Select ${title}` }).closest("li")!;

it("draws only the rows in view of 2,000, and a J press re-renders at most two", () => {
  const rows = Array.from({ length: 2000 }, (_, i) => row(i + 1));
  render(<FoundJobs rows={rows} />);
  expect(items().length).toBeGreaterThan(0);
  expect(items().length).toBeLessThan(40);
  const list = screen.getByRole("list", { name: "Found jobs" });
  // The list keeps its full height, so the scrollbar is the whole list's.
  expect(list.style.height).toBe(`${2000 * 92}px`);
  expect(rowNamed("Designer 1").getAttribute("aria-setsize")).toBe("2000");
  expect(rowNamed("Designer 1").getAttribute("aria-posinset")).toBe("1");

  renders.count = 0;
  act(() => {
    fireEvent.keyDown(window, { key: "j" });
  });
  // Two fit reads per row drawn (its mark and its accessible name): at
  // most two rows re-render.
  expect(renders.count).toBeLessThanOrEqual(4);
  expect(items().length).toBeLessThan(40);
  expect(
    rowNamed("Designer 2")
      .querySelector("[aria-controls]")
      ?.getAttribute("tabindex"),
  ).toBe("0");

  // Ticking one row updates its selection without recomputing row fit content.
  renders.count = 0;
  act(() => {
    fireEvent.keyDown(window, { key: "x" });
  });
  expect(
    screen
      .getByRole("checkbox", { name: "Select Designer 2" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(renders.count).toBe(0);
});

it("keeps a slide running when the store refreshes the same rows or fills the page", () => {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
  const rows = Array.from({ length: 30 }, (_, i) => row(i + 1));
  const { rerender } = render(<FoundJobs rows={rows} />);
  const movement = () => rowNamed("Designer 3").getAttribute("data-row-moving");
  const remaining = rows.slice(1);
  rerender(<FoundJobs rows={remaining} />);
  const first = movement();
  expect(first).toBeTruthy();
  const refreshed = remaining.map((job) => ({ ...job, fitScore: 81 }));
  rerender(<FoundJobs rows={refreshed} />);
  expect(movement()).toBe(first);
  rerender(<FoundJobs rows={[...refreshed, row(31)]} />);
  expect(movement()).toBe(first);

  // A second removal still starts a new slide, and sorting ends it.
  rerender(<FoundJobs rows={[...refreshed.slice(1), row(31)]} />);
  expect(movement()).toBeTruthy();
  expect(movement()).not.toBe(first);
  rerender(<FoundJobs rows={[row(4), row(3), ...refreshed.slice(3), row(31)]} />);
  expect(movement()).toBeNull();
});

it("keeps the open row drawn when the person scrolls far from it", () => {
  const rows = Array.from({ length: 2000 }, (_, i) => row(i + 1));
  const onVisibleRows = vi.fn<(rows: readonly JobRow[]) => void>();
  render(<FoundJobs rows={rows} onVisibleRows={onVisibleRows} />);
  const scroller = document.querySelector<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  )!;
  act(() => {
    scroller.scrollTop = 1500 * 92;
    fireEvent.scroll(scroller);
  });
  expect(screen.getByText("Designer 1500")).toBeTruthy();
  expect(rowNamed("Designer 1").getAttribute("aria-posinset")).toBe("1");
  expect(items().length).toBeLessThan(40);
  // The pinned row and the render overscan don't become the visible range.
  expect(onVisibleRows.mock.lastCall?.[0].map(({ id }) => id)).toEqual([
    1501, 1502, 1503, 1504, 1505, 1506, 1507,
  ]);
});

it("shows the employer batch limit beside unresolved eligibility", () => {
  const job = { ...row(1), eligibilityUnconfirmed: true, employerPacing: { used: 2, limit: 2 } };
  render(<FoundJobs rows={[job]} />);
  const item = rowNamed("Designer 1");
  expect(item.textContent).toContain("Weekly batch limit reached (2/2)");
  expect(item.textContent).toContain("Eligibility unclear");
});

it("labels a retained score as earlier and clears that label with the new score", () => {
  const earlier = { ...row(1), fitScore: 39, fitStale: true };
  const { rerender } = render(<FoundJobs rows={[earlier]} />);
  const item = rowNamed("Designer 1");
  expect(item.querySelector("[data-fit]")?.textContent).toBe(
    "39, Earlier score",
  );
  expect(
    item.querySelector("[aria-controls]")?.getAttribute("aria-label"),
  ).toContain("39, Earlier score");
  rerender(
    <FoundJobs rows={[{ ...earlier, fitScore: 82, fitStale: false }]} />,
  );
  expect(item.querySelector("[data-fit]")?.textContent).toBe("82, Good fit");
});

it("lays mixed-height rows out at the tallest, so none overlaps the next", () => {
  // A row with an empty line was shorter. The height used to come from the
  // first drawn row, here the short open row, so every taller row spilled
  // into the next one. While scrolling it also flipped between heights and
  // moved the window each time, until React stopped (error #185).
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      const id = Number(this.getAttribute("data-list-row-id"));
      return id > 0 ? (id % 2 ? 98 : 100) : 0;
    },
  );
  const rows = Array.from({ length: 2000 }, (_, i) => row(i + 1));
  render(<FoundJobs rows={rows} />);
  const scroller = document.querySelector<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  )!;
  for (const top of [5000, 5098, 12000, 12345, 30000]) {
    act(() => {
      scroller.scrollTop = top;
      fireEvent.scroll(scroller);
    });
  }
  const list = screen.getByRole("list", { name: "Found jobs" });
  expect(list.style.height).toBe(`${2000 * 100}px`);
  expect(items().length).toBeLessThan(40);
});

it("skips scrolling when J moves within view, scrolls scrollTop directly past the viewport edge, and slides surviving rows without recomputing fit", () => {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
  const initialRows = Array.from({ length: 30 }, (_, i) => row(i + 1));
  const scrollToSpy = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: scrollToSpy,
  });

  function TriageList() {
    const [listRows, setListRows] = useState<readonly JobRow[]>(initialRows);
    const [activeId, setActiveId] = useState<number | null>(initialRows[0]!.id);
    const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
    const activate = useCallback((id: number) => setActiveId(id), []);
    const toggle = useCallback(
      (id: number, shiftKey: boolean) =>
        setSelection((current) => toggleSelection(current, id, shiftKey, listRows)),
      [listRows],
    );
    const removeFirst = useCallback(() => {
      setListRows((current) => {
        const next = current.slice(1);
        setActiveId(next[0]?.id ?? null);
        return next;
      });
    }, []);
    useListKeys({
      rows: listRows,
      activeId,
      setActiveId,
      toggle,
      selectAll: () => undefined,
      clearSelection: () => setSelection(NO_SELECTION),
      actions: { h: removeFirst },
    });
    return (
      <ListPane
        activeId={activeId}
        empty={null}
        hasMore={false}
        label="Found jobs"
        loading={false}
        onLoadMore={() => undefined}
        onSelectionChange={setSelection}
        renderRow={(job, state) => (
          <FindJobsRow
            {...state}
            onActivate={activate}
            onToggle={toggle}
            row={job}
          />
        )}
        rows={listRows}
        selectedCount={selection.ids.size}
        selection={selection}
        total={listRows.length}
        totalCapped={false}
        windowed
      />
    );
  }

  render(<TriageList />);
  const scroller = document.querySelector<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  )!;
  const firstRowButton = rowNamed("Designer 1").querySelector<HTMLElement>(
    "[aria-controls]",
  )!;
  firstRowButton.focus();
  scrollToSpy.mockClear();

  // Moving within the 640px viewport (row 2 ends at 184px <= 640px) neither
  // calls scrollTo nor changes scrollTop, while moving focus and aria-current.
  act(() => {
    fireEvent.keyDown(window, { key: "j" });
  });
  expect(scrollToSpy).not.toHaveBeenCalled();
  expect(scroller.scrollTop).toBe(0);
  const secondRowButton = rowNamed("Designer 2").querySelector<HTMLElement>(
    "[aria-controls]",
  )!;
  expect(secondRowButton.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(secondRowButton);

  // Moving past the 640px viewport edge (row 8 ends at 736px > 640px) updates
  // scrollTop directly without triggering virtualizer.scrollToIndex's scrollTo.
  for (let step = 0; step < 6; step += 1) {
    act(() => {
      fireEvent.keyDown(window, { key: "j" });
    });
  }
  expect(scrollToSpy).not.toHaveBeenCalled();
  expect(scroller.scrollTop).toBe(8 * 92 - VIEW_HEIGHT);
  const eighthRowButton = rowNamed("Designer 8").querySelector<HTMLElement>(
    "[aria-controls]",
  )!;
  expect(eighthRowButton.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(eighthRowButton);

  // Reset to top and remove row 1 via 'h': surviving rows slide via
  // data-row-moving, and only newly mounted bottom overscan rows compute fit.
  act(() => {
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
  });
  renders.count = 0;
  act(() => {
    fireEvent.keyDown(window, { key: "h" });
  });
  const shifted = rowNamed("Designer 2");
  expect(shifted.getAttribute("data-row-moving")).toBeTruthy();
  expect(shifted.style.getPropertyValue("--row-from")).toBe("92px");
  // At most 1 newly entering bottom overscan row computes fit (2 calls).
  expect(renders.count).toBeLessThanOrEqual(2);
});

it("pre-moves focus and roving tabindex before row removal, skips off-screen motion, and keeps lightweight row checkboxes", () => {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
  const initialRows = Array.from({ length: 30 }, (_, i) => row(i + 1));

  function TriageWithPreFocus() {
    const [listRows, setListRows] = useState<readonly JobRow[]>(initialRows);
    const [activeId, setActiveId] = useState<number | null>(initialRows[0]!.id);
    const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
    const activate = useCallback((id: number) => setActiveId(id), []);
    const toggle = useCallback(
      (id: number, shiftKey: boolean) =>
        setSelection((current) => toggleSelection(current, id, shiftKey, listRows)),
      [listRows],
    );
    const removeFirst = useCallback(() => {
      setListRows((current) => {
        const next = current.slice(1);
        prepareListRowTransition(next[0]?.id ?? null, { skipScroll: true });
        setActiveId(next[0]?.id ?? null);
        return next;
      });
    }, []);
    useListKeys({
      rows: listRows,
      activeId,
      setActiveId,
      toggle,
      selectAll: () => undefined,
      clearSelection: () => setSelection(NO_SELECTION),
      actions: { h: removeFirst },
    });
    return (
      <>
        <button data-testid="outside-btn" type="button">
          Outside
        </button>
        <ListPane
          activeId={activeId}
          empty={null}
          hasMore={false}
          label="Found jobs"
          loading={false}
          onLoadMore={() => undefined}
          onSelectionChange={setSelection}
          renderRow={(job, state) => (
            <FindJobsRow
              {...state}
              onActivate={activate}
              onToggle={toggle}
              row={job}
            />
          )}
          rows={listRows}
          selectedCount={selection.ids.size}
          selection={selection}
          total={listRows.length}
          totalCapped={false}
          windowed
        />
      </>
    );
  }

  render(<TriageWithPreFocus />);
  // Lightweight row checkbox avoids hidden form <input> nodes per row.
  expect(
    document.querySelectorAll("[data-list-row-check] input").length,
  ).toBe(0);

  const scrollFrame = document.querySelector<HTMLElement>(
    "[data-list-scroll-frame]",
  )!;
  const firstRowButton = rowNamed("Designer 1").querySelector<HTMLElement>(
    "[aria-controls]",
  )!;
  firstRowButton.focus();

  // Removing the focused row must keep focus inside the scroll frame throughout
  // (never dropping focusout with relatedTarget === null).
  const droppedFocusOuts: FocusEvent[] = [];
  scrollFrame.addEventListener("focusout", (event) => {
    if (event.relatedTarget === null) droppedFocusOuts.push(event);
  });

  act(() => {
    fireEvent.keyDown(window, { key: "h" });
  });

  const nextRowButton = rowNamed("Designer 2").querySelector<HTMLElement>(
    "[aria-controls]",
  )!;
  expect(document.activeElement).toBe(nextRowButton);
  expect(nextRowButton.getAttribute("tabindex")).toBe("0");
  expect(droppedFocusOuts).toHaveLength(0);

  // Visible surviving rows animate; off-screen overscan rows (> visible viewport)
  // do not receive unnecessary CSS slide animations.
  expect(rowNamed("Designer 2").getAttribute("data-row-moving")).toBeTruthy();
  const offscreen = rowNamed("Designer 12");
  expect(offscreen.getAttribute("data-row-moving")).toBeNull();

  // When focus is outside the list, J/K must leave focus where it is.
  const outside = screen.getByTestId("outside-btn");
  outside.focus();
  act(() => {
    fireEvent.keyDown(window, { key: "j" });
  });
  expect(document.activeElement).toBe(outside);
  expect(
    rowNamed("Designer 3")
      .querySelector("[aria-controls]")
      ?.getAttribute("tabindex"),
  ).toBe("0");
});

it("renders a distinct auto-hidden explanation for ineligible_listing rows in Hidden", () => {
  const ineligibleRow: JobRow = {
    ...row(1),
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: Requires US work authorization without sponsorship.",
    fitScore: 15,
  };
  const closedRow: JobRow = {
    ...row(2),
    stage: "hidden",
    hideOwner: "closed_listing",
    stageNote: "Closed: this vacancy is no longer accepting applications.",
    fitScore: 0,
  };
  render(<FoundJobs rows={[ineligibleRow, closedRow]} />);
  expect(
    rowNamed("Designer 1").textContent,
  ).toContain(
    "Hidden automatically · Not eligible: Requires US work authorization without sponsorship.",
  );
  expect(
    rowNamed("Designer 2").textContent,
  ).toContain(
    "Hidden by the search: Closed: this vacancy is no longer accepting applications.",
  );
});
