// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";

import {
  DetailSheetBack,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  countSelected,
  toggleSelection,
  useDetailSheet,
  useListDetailRegionId,
  useListKeys,
  type ListSelection,
} from "./index";

const ROWS = [1, 2, 3, 4].map((id) => ({ id, title: `Designer ${id}` }));

/**
 * The stacked layout without Tailwind: beside a docked assistant (jsdom is
 * 1024 wide, under the 1280 a docked split needs) an open sheet lies over the
 * list, a closed one is not drawn.
 */
const STACKED_CSS = `
html[data-assistant-sidebar="docked"] [data-detail-sheet="open"] > [data-detail-sheet-panel] { position: absolute; }
html[data-assistant-sidebar="docked"] [data-detail-sheet="closed"] > [data-detail-sheet-panel] { display: none; }
html:not([data-assistant-sidebar="docked"]) [data-detail-sheet-back] { display: none; }
`;

/** Ends the slow detail read of a `<Screen slow />`. */
let finishRead: () => void = () => undefined;

function DetailRegion(props: {
  label: string;
  activeId: number | null;
  onBack: () => void;
}) {
  const detailId = useListDetailRegionId();
  return (
    <section aria-label={`${props.label} details`} id={detailId}>
      <DetailSheetBack onBack={props.onBack} />
      <h2>Designer {props.activeId}</h2>
      <button type="button">Open the listing</button>
    </section>
  );
}

function Screen(props: {
  label?: string;
  startOpen?: boolean;
  /** The details are read slowly: a loading pane first, then the details. */
  slow?: "no-back" | "own-back";
}) {
  const label = props.label ?? "Found jobs";
  const [read, setRead] = useState(!props.slow);
  finishRead = () => setRead(true);
  const [activeId, setActiveId] = useState<number | null>(1);
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const sheet = useDetailSheet();
  const { setOpen } = sheet;
  useEffect(() => {
    if (props.startOpen) setOpen(true);
  }, [props.startOpen, setOpen]);
  const toggle = (id: number, shiftKey: boolean) =>
    setSelection((current) => toggleSelection(current, id, shiftKey, ROWS));
  useListKeys({
    rows: ROWS,
    activeId,
    setActiveId,
    toggle,
    selectAll: () => undefined,
    clearSelection: () => setSelection(NO_SELECTION),
  });
  return (
    <ListDetailLayout
      detail={
        !read ? (
          <section
            aria-busy="true"
            aria-label={`${label} details`}
            key="loading"
          >
            {props.slow === "own-back" ? (
              <DetailSheetBack onBack={sheet.close} />
            ) : null}
          </section>
        ) : (
          <DetailRegion
            activeId={activeId}
            key="read"
            label={label}
            onBack={sheet.close}
          />
        )
      }
      list={
        <ListPane
          activeId={activeId}
          empty={<p>Nothing</p>}
          hasMore={false}
          label={label}
          loading={false}
          onLoadMore={() => undefined}
          onSelectionChange={setSelection}
          renderRow={(row, state) => (
            <ListRowFrame
              {...state}
              id={row.id}
              meta="Acme"
              onActivate={(id) => {
                setActiveId(id);
                sheet.openIfStacked();
              }}
              onToggle={toggle}
              title={row.title}
            />
          )}
          rows={ROWS}
          selectedCount={countSelected(selection, ROWS.length)}
          selection={selection}
          total={ROWS.length}
          totalCapped={false}
        />
      }
      sheet={{ open: sheet.open && activeId !== null, onClose: sheet.close }}
    />
  );
}

function rowButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

function layoutOf(element: HTMLElement): HTMLElement {
  const root = element.closest<HTMLElement>("[data-detail-sheet]");
  if (!root) throw new Error("no list and details layout");
  return root;
}

function listOf(element: HTMLElement): HTMLElement {
  const list = element.closest<HTMLElement>("[data-detail-sheet-list]");
  if (!list) throw new Error("no list wrapper");
  return list;
}

let style: HTMLStyleElement;

beforeEach(() => {
  Object.assign(window, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  style = document.createElement("style");
  style.textContent = STACKED_CSS;
  document.head.append(style);
  document.documentElement.setAttribute("data-assistant-sidebar", "docked");
});

afterEach(() => {
  cleanup();
  style.remove();
  document.documentElement.removeAttribute("data-assistant-sidebar");
});

describe("details sheet", () => {
  it("covers the list while stacked and focuses its way back", () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 2"));
    const row = rowButton("Designer 2");
    expect(layoutOf(row).dataset.detailSheet).toBe("open");
    expect(listOf(row).inert).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to the list" }),
    );
  });

  it.each(["page", "row"])("focuses Back when the details arrive with focus still on the %s", async (initial) => {
    render(<Screen slow="no-back" />);
    const row = rowButton("Designer 2");
    if (initial === "row") row.focus();
    fireEvent.click(row);
    act(() => finishRead());
    await act(() => Promise.resolve());
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to the list" }),
    );
  });

  it("leaves focus outside the sheet when the person moves on during loading", async () => {
    render(<><button>Elsewhere</button><Screen slow="no-back" /></>);
    const row = rowButton("Designer 2");
    row.focus();
    fireEvent.click(row);
    const other = screen.getByRole("button", { name: "Elsewhere" });
    other.focus();
    act(() => finishRead());
    await act(() => Promise.resolve());
    expect(document.activeElement).toBe(other);
  });

  it("keeps focus on Back when the loading pane's Back gives way to the details' own", async () => {
    render(<Screen slow="own-back" />);
    fireEvent.click(rowButton("Designer 2"));
    const loadingBack = screen.getByRole("button", {
      name: "Back to the list",
    });
    expect(document.activeElement).toBe(loadingBack);
    act(() => finishRead());
    await act(() => Promise.resolve());
    const back = screen.getByRole("button", { name: "Back to the list" });
    expect(back).not.toBe(loadingBack);
    expect(document.activeElement).toBe(back);
  });

  it("puts itself away when the layout leaves sheet mode, so the list takes clicks again", async () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 2"));
    const listing = screen.getByRole("button", { name: "Open the listing" });
    listing.focus();
    // The assistant undocks: the details sit beside the list again.
    await act(async () => {
      document.documentElement.removeAttribute("data-assistant-sidebar");
      await Promise.resolve();
    });
    const row = rowButton("Designer 2");
    expect(layoutOf(row).dataset.detailSheet).toBe("closed");
    expect(listOf(row).inert).toBe(false);
    // The details are still shown, so focus stays in them.
    expect(document.activeElement).toBe(listing);
    // And the list is live: another row opens.
    fireEvent.click(rowButton("Designer 3"));
    expect(screen.getByRole("heading", { name: "Designer 3" })).toBeTruthy();
  });

  it("hands focus on its Back button, which goes with the sheet, to the open row", async () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 2"));
    expect(document.activeElement?.textContent).toBe("Back to the list");
    await act(async () => {
      document.documentElement.removeAttribute("data-assistant-sidebar");
      await Promise.resolve();
    });
    expect(layoutOf(rowButton("Designer 2")).dataset.detailSheet).toBe(
      "closed",
    );
    expect(document.activeElement).toBe(rowButton("Designer 2"));
  });

  it("closes on Escape from any control inside it and returns focus to the open row", () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 2"));
    const listing = screen.getByRole("button", { name: "Open the listing" });
    listing.focus();
    fireEvent.keyDown(listing, { key: "Escape" });
    const row = rowButton("Designer 2");
    expect(layoutOf(row).dataset.detailSheet).toBe("closed");
    expect(listOf(row).inert).toBe(false);
    expect(document.activeElement).toBe(row);
  });

  it("answers Escape in its own sheet when another screen's sheet comes first in the page", () => {
    // A kept screen, hidden behind this one, left its own sheet open.
    render(
      <>
        <div style={{ display: "none" }}>
          <Screen label="Kept jobs" startOpen />
        </div>
        <Screen label="Shortlisted" />
      </>,
    );
    const shortlisted = screen.getByRole("region", { name: "Shortlisted" });
    const row = shortlisted.querySelector<HTMLElement>(
      '[data-list-row-id="2"] [aria-controls]',
    );
    if (!row) throw new Error("no row");
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    fireEvent.click(row);
    expect(layoutOf(row).dataset.detailSheet).toBe("open");
    const details = screen.getByRole("region", { name: "Shortlisted details" });
    // Both layouts keep distinct detail region ids so aria-controls resolves to
    // the visible screen's own detail panel rather than the hidden one.
    const controlId = row.getAttribute("aria-controls");
    expect(controlId).toBeTruthy();
    expect(document.getElementById(controlId!)).toBe(details);
    const listing = [...details.querySelectorAll("button")].find(
      (button) => button.textContent === "Open the listing",
    );
    if (!listing) throw new Error("no listing button");
    listing.focus();
    fireEvent.keyDown(listing, { key: "Escape" });
    expect(layoutOf(row).dataset.detailSheet).toBe("closed");
    expect(document.activeElement).toBe(row);
  });

  it("ignores Escape and focus changes for a kept-route sheet hidden with content-visibility: hidden", () => {
    const hiddenVisibility = createKeptRouteVisibility(false);
    const view = render(
      <>
        <div data-kept-route="shown" data-testid="kept-wrapper">
          <KeptRouteVisibilityContext.Provider value={hiddenVisibility}>
            <Screen label="Kept shortlisted" startOpen />
          </KeptRouteVisibilityContext.Provider>
        </div>
        <div data-kept-route="shown" data-testid="visible-wrapper">
          <Screen label="Find jobs" />
        </div>
      </>,
    );
    const keptWrapper = screen.getByTestId("kept-wrapper");
    const keptPanel = keptWrapper.querySelector<HTMLElement>(
      "[data-detail-sheet-panel]",
    )!;
    // Mirror Chromium's content-visibility: hidden behavior where getClientRects()
    // stays non-empty even though the route is hidden.
    keptPanel.getClientRects = () =>
      [{ height: 500, width: 800 }] as unknown as DOMRectList;

    // Hide the first kept route while its sheet is open.
    act(() => {
      keptWrapper.setAttribute("data-kept-route", "hidden");
      keptWrapper.inert = true;
      hiddenVisibility.setHidden(true);
    });
    const keptLayout = keptWrapper.querySelector<HTMLElement>(
      "[data-detail-sheet]",
    )!;
    expect(keptLayout.dataset.detailSheet).toBe("open");

    // Tick a row on the visible Find jobs screen, then dispatch a loose Escape
    // on document.body: Find jobs must leave select mode while the hidden kept
    // sheet neither intercepts Escape nor closes itself.
    const visibleWrapper = screen.getByTestId("visible-wrapper");
    fireEvent.keyDown(document.body, { key: "x" });
    expect(visibleWrapper.textContent).toContain("1 selected");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(visibleWrapper.textContent).not.toContain("1 selected");
    expect(keptLayout.dataset.detailSheet).toBe("open");

    // Returning to the kept route restores inert on its list and focuses its Back button.
    act(() => {
      keptWrapper.setAttribute("data-kept-route", "shown");
      keptWrapper.inert = false;
      hiddenVisibility.setHidden(false);
    });
    const keptList = keptWrapper.querySelector<HTMLElement>(
      "[data-detail-sheet-list]",
    )!;
    const keptBack = keptWrapper.querySelector<HTMLElement>(
      "[data-detail-sheet-back] button",
    )!;
    expect(keptList.inert).toBe(true);
    expect(document.activeElement).toBe(keptBack);
    view.unmount();
  });

  it("leaves Escape in a field to the field first", () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 2"));
    const field = document.createElement("input");
    screen.getByRole("region", { name: "Found jobs details" }).append(field);
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(layoutOf(rowButton("Designer 2")).dataset.detailSheet).toBe("open");
    field.remove();
  });
});

describe("keyboard focus follows the open row", () => {
  beforeEach(() => {
    // Side by side: no sheet in the way.
    document.documentElement.removeAttribute("data-assistant-sidebar");
  });

  it("moves with J/K, and X ticks the row that has focus", () => {
    render(<Screen />);
    fireEvent.click(rowButton("Designer 1"));
    rowButton("Designer 1").focus();
    for (const key of ["j", "j", "k"])
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
    const second = rowButton("Designer 2");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(second);
    expect(second.tabIndex).toBe(0);
    fireEvent.keyDown(second, { key: "x" });
    fireEvent.keyDown(second, { key: "j" });
    const third = rowButton("Designer 3");
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: "x" });
    expect(screen.getByText("2 selected")).toBeTruthy();
    const ticked = ROWS.filter(
      (row) => rowButton(row.title).dataset.checked === "true",
    ).map((row) => row.id);
    expect(ticked).toEqual([2, 3]);
    // Escape leaves select mode; Tab would go on from the open row.
    fireEvent.keyDown(third, { key: "Escape" });
    expect(document.activeElement).toBe(third);
  });

  it("leaves focus outside the list where it is", () => {
    render(<Screen />);
    const listing = screen.getByRole("button", { name: "Open the listing" });
    listing.focus();
    fireEvent.keyDown(listing, { key: "j" });
    expect(rowButton("Designer 2").getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(listing);
  });
});
