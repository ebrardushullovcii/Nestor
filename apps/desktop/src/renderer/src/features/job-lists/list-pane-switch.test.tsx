// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "../job-finder/lib/kept-route-visibility";
import { EmptyPane, ListPane, ListRowFrame, NO_SELECTION } from "./index";
import { rowName } from "./list-pane";

const ROWS = [1, 2].map((id) => ({ id, title: `Designer ${id}` }));

function List(props: {
  label: string;
  rows: typeof ROWS;
  loading?: boolean;
  immediatePlaceholder?: boolean;
  activeId?: number;
  stale?: boolean;
}) {
  return (
    <ListPane
      activeId={props.activeId ?? null}
      stale={props.stale ?? false}
      immediatePlaceholder={props.immediatePlaceholder ?? false}
      empty={<p>No approved resumes yet</p>}
      hasMore={false}
      label={props.label}
      loading={props.loading ?? false}
      onLoadMore={() => undefined}
      onSelectionChange={() => undefined}
      renderRow={(row, state) => (
        <ListRowFrame
          {...state}
          id={row.id}
          meta="Acme"
          onActivate={() => undefined}
          onToggle={() => undefined}
          title={row.title}
        />
      )}
      rows={props.rows}
      selectedCount={0}
      selection={NO_SELECTION}
      total={props.rows.length}
      totalCapped={false}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(window, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("preserves a zero-result page while the next filter is loading", () => {
  const { rerender } = render(<List label="Jobs" rows={[]} />);
  const empty = screen.getByText("No approved resumes yet");
  rerender(<List label="Jobs" rows={[]} loading stale />);
  expect(empty.isConnected).toBe(true);
  expect(document.querySelector("[data-list-row-skeleton]")).toBeNull();
  rerender(<List label="Jobs" rows={[]} loading immediatePlaceholder />);
  expect(empty.isConnected).toBe(false);
  expect(document.querySelector("[data-list-row-skeleton]")).not.toBeNull();
});

it("keeps the list busy immediately and only paints placeholders for slower reads", () => {
  const { rerender } = render(<List label="Jobs" rows={[]} loading />);
  const bars = () => document.querySelectorAll("[data-list-row-skeleton]");
  expect(
    screen.getByRole("list", { name: "Jobs" }).getAttribute("aria-busy"),
  ).toBe("true");
  expect(screen.queryByText("No approved resumes yet")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(90);
  });
  expect(bars()).toHaveLength(0);
  rerender(<List label="Jobs" rows={ROWS} />);
  expect(screen.getByRole("button", { name: /Designer 1/ })).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(60);
  });
  expect(bars()).toHaveLength(0);
  rerender(<List label="Jobs" rows={[]} loading />);
  act(() => {
    vi.advanceTimersByTime(120);
  });
  expect(bars()).toHaveLength(8);
  rerender(<List label="Jobs" rows={ROWS} />);
  expect(bars()).toHaveLength(0);
  expect(screen.getByRole("button", { name: /Designer 1/ })).toBeTruthy();
});

it("paints a screen's first-read placeholders on the first frame, and keeps the wait for later switches", () => {
  const { rerender } = render(
    <List immediatePlaceholder label="Jobs" loading rows={[]} />,
  );
  const bars = () => document.querySelectorAll("[data-list-row-skeleton]");
  // No timer has run: the pane is never empty while its first read runs.
  expect(bars()).toHaveLength(8);
  expect(screen.getByRole("status", { name: "Loading jobs" })).toBeTruthy();
  expect(
    screen
      .getByRole("status", { name: "Loading jobs" })
      .querySelector(".skeleton"),
  ).toBeTruthy();
  rerender(<List immediatePlaceholder label="Jobs" rows={ROWS} />);
  expect(bars()).toHaveLength(0);
  expect(screen.getByRole("button", { name: /Designer 1/ })).toBeTruthy();
  // Counts known: another tab's read keeps the short wait.
  rerender(<List label="Approved" loading rows={[]} />);
  expect(bars()).toHaveLength(0);
  act(() => {
    vi.advanceTimersByTime(120);
  });
  expect(bars()).toHaveLength(8);
});

it("removes even the last row immediately under Reduce Motion", () => {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
  const { rerender } = render(<List label="Jobs" rows={ROWS} />);
  rerender(<List label="Jobs" rows={[]} />);
  expect(screen.getByText("No approved resumes yet")).toBeTruthy();
  expect(document.querySelector("[data-exiting]")).toBeNull();
});

it("shows another list's empty state at once: the last tab's rows do not fade out over it", () => {
  const { rerender } = render(<List label="Resumes to review" rows={ROWS} />);
  rerender(<List label="Approved resumes" rows={[]} />);
  // No timer has run: nothing is left fading.
  expect(screen.getByText("No approved resumes yet")).toBeTruthy();
  expect(document.querySelector("[data-exiting]")).toBeNull();
});

it("still fades out a row that leaves the same list", () => {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
  const { rerender } = render(<List label="Resumes to review" rows={ROWS} />);
  rerender(<List label="Resumes to review" rows={ROWS.slice(1)} />);
  expect(document.querySelector("[data-exiting]")).not.toBeNull();
});

it("reads each row as its parts, named from its data, not its drawn text", () => {
  render(<List label="Resumes to review" rows={ROWS} />);
  const row = screen.getByRole("button", { name: /^Designer 1/ });
  expect(row.getAttribute("aria-label")).toBe("Designer 1, Acme");
});

it("builds a row name with plain commas and no middle dots", () => {
  expect(
    rowName({
      title: "UX Engineer",
      badge: "86, Strong fit",
      meta: "Copperleaf Systems · Amsterdam",
      reason: "Matches your accessibility focus",
      trailing: "2 days ago",
    }),
  ).toBe(
    "UX Engineer, 86, Strong fit, Copperleaf Systems, Amsterdam, Matches your accessibility focus, 2 days ago",
  );
});

it("asks for nothing beside an empty or unread list", () => {
  render(
    <>
      <EmptyPane label="Resume" list="empty">
        Pick a job to see its resume.
      </EmptyPane>
      <EmptyPane id="other" label="Application details" list="failed">
        Pick an application to see where it stands.
      </EmptyPane>
    </>,
  );
  expect(screen.queryByText(/Pick a/)).toBeNull();
  expect(screen.getByText("Nothing to open here yet.")).toBeTruthy();
  expect(
    screen.getByText("Nothing to show until the list is read."),
  ).toBeTruthy();
});

it("reveals the first job on filter replacement even if its ID stays the same", () => {
  const page = (rows: typeof ROWS, stale = false) => (
    <List label="Found" activeId={1} rows={rows} stale={stale} loading={stale} />
  );
  const { rerender } = render(page(ROWS));
  const scroller = document.querySelector<HTMLElement>("[data-list-scroll-region]")!;
  scroller.scrollTop = 980;
  rerender(page([...ROWS]));
  expect(scroller.scrollTop).toBe(980);
  rerender(page(ROWS, true));
  expect(scroller.scrollTop).toBe(980);
  rerender(page(ROWS.slice(0, 1)));
  expect(scroller.scrollTop).toBe(0);
});

it("uses estimatedRowHeight for initial windowed sizing and re-measures when it changes", () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-locked-pane-scroll-region") ? 400 : 0;
    },
  );
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1,
    title: `Role ${i + 1}`,
  }));
  const renderWindowed = (estimatedRowHeight: number) => (
    <ListPane
      activeId={1}
      empty={<p>Empty</p>}
      estimatedRowHeight={estimatedRowHeight}
      hasMore={false}
      label="Applications"
      loading={false}
      onLoadMore={() => undefined}
      onSelectionChange={() => undefined}
      renderRow={(row, state) => (
        <ListRowFrame
          {...state}
          id={row.id}
          meta="Acme"
          onActivate={() => undefined}
          onToggle={() => undefined}
          title={row.title}
        />
      )}
      rows={rows}
      selectedCount={0}
      selection={NO_SELECTION}
      total={rows.length}
      totalCapped={false}
      windowed
    />
  );
  const { rerender } = render(renderWindowed(53));
  const list = screen.getByRole("list", { name: "Applications" });
  expect(list.style.height).toBe(`${20 * 53}px`);

  rerender(renderWindowed(65));
  expect(list.style.height).toBe(`${20 * 65}px`);
});

it("returns sidebar focus to the current row only when navigation left a row", () => {
  const visibility = createKeptRouteVisibility(false);
  const page = (activeId: number) => (
    <>
      <aside data-job-finder-sidebar>
        <button>Shortlisted</button>
      </aside>
      <input aria-label="Search" />
      <KeptRouteVisibilityContext.Provider value={visibility}>
        <List label="Jobs" rows={ROWS} activeId={activeId} />
      </KeptRouteVisibilityContext.Provider>
    </>
  );
  const { rerender } = render(page(1));
  const sidebar = screen.getByText("Shortlisted");
  screen.getByRole("button", { name: /^Designer 1/ }).focus();
  sidebar.focus();
  act(() => visibility.setHidden(true));
  rerender(page(2));
  expect(document.activeElement).toBe(sidebar);
  act(() => visibility.setHidden(false));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Designer 2/ }),
  );
  screen.getByLabelText("Search").focus();
  sidebar.focus();
  act(() => visibility.setHidden(true));
  act(() => visibility.setHidden(false));
  expect(document.activeElement).toBe(sidebar);
});
