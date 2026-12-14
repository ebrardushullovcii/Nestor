// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  type ListSelection,
} from "./index";

const globalsCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../styles/globals.css"),
  "utf8",
).replace(/\r\n/g, "\n");

interface SimpleRow {
  id: number;
  title: string;
  meta: string;
}

function makeRows(count: number): SimpleRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    title: `Role ${index + 1}`,
    meta: `Company ${index + 1} · Remote`,
  }));
}

function renderList(props: {
  rows: readonly SimpleRow[];
  activeId?: number | null;
  columnHeaders?: boolean;
  endNote?: string;
  hasMore?: boolean;
  onRowRender?: () => void;
}) {
  const selection: ListSelection = NO_SELECTION;
  return render(
    <ListPane
      activeId={props.activeId ?? props.rows[0]?.id ?? null}
      columnHeaders={
        props.columnHeaders ? (
          <div data-testid="headers">Company · Role</div>
        ) : undefined
      }
      empty={<p>Empty</p>}
      endNote={props.endNote}
      hasMore={props.hasMore ?? false}
      label="Test list"
      loading={false}
      onLoadMore={() => undefined}
      onSelectionChange={() => undefined}
      renderRow={(row, state) => {
        props.onRowRender?.();
        return (
          <ListRowFrame
            {...state}
            id={row.id}
            meta={row.meta}
            onActivate={() => undefined}
            onToggle={() => undefined}
            title={row.title}
          />
        );
      }}
      rows={props.rows}
      selectedCount={0}
      selection={selection}
      total={props.rows.length}
      totalCapped={false}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ListPane full-bleed scroll region and overlay scrollbar", () => {
  it("preserves global scrollbar-gutter: stable while exempting data-scroll-gutter=none on locked panes", () => {
    expect(globalsCss).toMatch(
      /\[data-locked-pane-scroll-region\]:not\(\[data-scroll-gutter="none"\]\),\n\[data-locked-screen-scroll-area\]:not\(\[data-scroll-gutter="none"\]\),[\s\S]*?scrollbar-gutter:\s*stable;/,
    );
    expect(globalsCss).toMatch(
      /\[data-list-scroll-region\]::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/,
    );
    expect(globalsCss).toMatch(
      /\[data-list-scroll-region\] \[data-slot="selectable-row"\]:focus-visible\s*\{\s*outline-offset:\s*-2px;\s*\}/,
    );
  });

  it("hides the overlay scrollbar on short lists and marks the last row flush when no trailing content follows", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-list-scroll-region") ? 400 : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-list-scroll-region") ? 120 : 0;
      },
    );

    renderList({ rows: makeRows(1), columnHeaders: true });

    const scroller = document.querySelector<HTMLElement>(
      "[data-list-scroll-region]",
    )!;
    const frame = document.querySelector<HTMLElement>(
      "[data-list-scroll-frame]",
    )!;
    const track = document.querySelector<HTMLElement>("[data-list-scrollbar]")!;
    const list = screen.getByRole("list", { name: "Test list" });

    expect(scroller.hasAttribute("data-locked-pane-scroll-region")).toBe(true);
    expect(scroller.getAttribute("data-scroll-gutter")).toBe("none");
    expect(track.getAttribute("aria-hidden")).toBe("true");
    expect(track.getAttribute("data-scrollable")).toBe("false");
    expect(frame.getAttribute("data-scrollable")).toBe("false");
    expect(list.hasAttribute("data-list-flush-end")).toBe(true);
    expect(
      list
        .querySelector('[data-list-row-id="1"]')
        ?.hasAttribute("data-list-last-row"),
    ).toBe(true);
  });

  it("keeps the last row divider when an endNote or more rows follow", () => {
    renderList({
      rows: makeRows(2),
      endNote: "More items appear here.",
    });
    const list = screen.getByRole("list", { name: "Test list" });
    expect(list.hasAttribute("data-list-flush-end")).toBe(false);
    expect(
      list
        .querySelector('[data-list-row-id="1"]')
        ?.hasAttribute("data-list-last-row"),
    ).toBe(false);
    expect(
      list
        .querySelector('[data-list-row-id="2"]')
        ?.hasAttribute("data-list-last-row"),
    ).toBe(true);
  });

  it("gives the virtualizer the full row viewport below pinned column headers", () => {
    renderList({ rows: makeRows(20), columnHeaders: true });
    const header = document.querySelector("[data-list-column-headers]")!;
    expect(header).toBeTruthy();
    const frame = document.querySelector("[data-list-scroll-frame]");
    expect(frame?.previousElementSibling).toBe(header);
    expect(frame?.contains(header)).toBe(false);
    expect(frame?.querySelector("[data-list-scroll-region] > ul")).toBeTruthy();
  });

  it("sizes and positions the overlay thumb below column headers on overflowing lists without re-rendering rows on scroll", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-list-scroll-region") ? 300 : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-list-scroll-region") ? 1300 : 0;
      },
    );

    let rowRenders = 0;
    renderList({
      rows: makeRows(20),
      columnHeaders: true,
      onRowRender: () => {
        rowRenders += 1;
      },
    });

    const scroller = document.querySelector<HTMLElement>(
      "[data-list-scroll-region]",
    )!;
    const track = document.querySelector<HTMLElement>("[data-list-scrollbar]")!;
    const thumb = document.querySelector<HTMLElement>(
      "[data-list-scrollbar-thumb]",
    )!;

    expect(track.getAttribute("data-scrollable")).toBe("true");
    // The 300px track covers only rows, below the pinned header.
    expect(thumb.style.height).toBe("69px");
    expect(thumb.style.transform).toBe("translate3d(0, 0px, 0)");

    rowRenders = 0;
    scroller.scrollTop = 500;
    fireEvent.scroll(scroller);

    expect(thumb.style.transform).toBe("translate3d(0, 116px, 0)");
    expect(rowRenders).toBe(0);

    // Dragging the thumb scrolls the native container cleanly without stealing focus.
    const rowButton = screen.getByRole("button", { name: /^Role 1,/i });
    rowButton.focus();
    const pointer = (type: string, clientY: number) =>
      Object.assign(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientY }),
        { pointerId: 1 },
      );
    fireEvent(thumb, pointer("pointerdown", 150));
    expect(track.getAttribute("data-dragging")).toBe("true");
    expect(document.activeElement).toBe(rowButton);

    fireEvent(track, pointer("pointermove", 266));
    expect(Math.round(scroller.scrollTop)).toBe(1000);

    fireEvent(track, pointer("pointerup", 266));
    expect(track.hasAttribute("data-dragging")).toBe(false);
  });

  it("defers syncKey layout reads to rAF when ResizeObserver is available and lets ResizeObserver cancel pending rAF work", () => {
    let scrollReads = 0;
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-list-scroll-region") ? 300 : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-list-scroll-region")) {
          scrollReads += 1;
          return 1300;
        }
        return 0;
      },
    );

    const resizeCallbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const rafCallbacks: FrameRequestCallback[] = [];
    const cancelledFrames: number[] = [];
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return nextFrameId++;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      cancelledFrames.push(id);
    });

    try {
      const rows = makeRows(20);
      const { rerender } = renderList({ rows });
      // Initial mount with ResizeObserver schedules rAF instead of reading
      // scrollHeight synchronously on commit.
      expect(scrollReads).toBe(0);
      expect(rafCallbacks.length).toBeGreaterThan(0);

      // ResizeObserver firing cancels the pending rAF and updates thumb metrics.
      for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
      expect(scrollReads).toBe(1);
      expect(cancelledFrames.length).toBeGreaterThan(0);
      const thumb = document.querySelector<HTMLElement>(
        "[data-list-scrollbar-thumb]",
      )!;
      expect(thumb.style.height).toBe("69px");

      // Changing rows schedules rAF rather than synchronously reading layout.
      scrollReads = 0;
      rerender(
        <ListPane
          activeId={rows[1]!.id}
          empty={<p>Empty</p>}
          hasMore={false}
          label="Test list"
          loading={false}
          onLoadMore={() => undefined}
          onSelectionChange={() => undefined}
          renderRow={(row, state) => (
            <ListRowFrame
              {...state}
              id={row.id}
              meta={row.meta}
              onActivate={() => undefined}
              onToggle={() => undefined}
              title={row.title}
            />
          )}
          rows={rows.slice(1)}
          selectedCount={0}
          selection={NO_SELECTION}
          total={rows.length - 1}
          totalCapped={false}
        />,
      );
      expect(scrollReads).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
