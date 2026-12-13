// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireJobFinderOverlay } from "../lib/job-finder-overlay-ownership";
import {
  JobFinderGlobalSearch,
  JobFinderGlobalSearchDialog,
  type JobFinderGlobalSearchMore,
} from "./job-finder-global-search";

const sampleEntries = [
  {
    href: "/job-finder/discovery?job=one",
    id: "one",
    kind: "job" as const,
    metadata: ["TypeScript", "remote"],
    subtitle: "Acme · Remote",
    title: "Platform Engineer",
  },
  {
    href: "/job-finder/discovery?job=two",
    id: "two",
    kind: "job" as const,
    metadata: ["TypeScript", "hybrid"],
    subtitle: "Globex · Hybrid",
    title: "Senior Platform Engineer",
  },
  {
    href: "/job-finder/settings?asset=resume",
    id: "resume",
    kind: "application" as const,
    metadata: ["resume"],
    subtitle: "PDF",
    title: "Elian CV",
  },
];

function typeQuery(query: string) {
  fireEvent.change(
    screen.getByRole("combobox", {
      name: "Search your workspace",
    }),
    {
      target: { value: query },
    },
  );
}

const scrollIntoViewMock = vi.fn();

beforeEach(() => {
  // jsdom does not implement scrolling; highlight-follow assertions inspect
  // this mock instead.
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoViewMock,
  });
});

afterEach(() => {
  scrollIntoViewMock.mockClear();
});

afterEach(cleanup);

describe("JobFinderGlobalSearchDialog", () => {
  let appRoot: HTMLDivElement;

  beforeEach(() => {
    class ResizeObserverMock {
      observe() {}
      disconnect() {}
      unobserve() {}
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(
      () => undefined,
    );
    appRoot = document.createElement("div");
    appRoot.id = "root";
    document.body.append(appRoot);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function DialogHarness(props: {
    onClose: ReturnType<typeof vi.fn>;
    onNavigate: ReturnType<typeof vi.fn>;
    startOpen?: boolean;
    searchMore?: JobFinderGlobalSearchMore;
  }) {
    const [open, setOpen] = useState(props.startOpen ?? true);
    return (
      <div>
        <button onClick={() => setOpen(true)} type="button">
          Open search
        </button>
        {open ? (
          <JobFinderGlobalSearchDialog
            entries={sampleEntries}
            focusRequest={1}
            {...(props.searchMore ? { searchMore: props.searchMore } : {})}
            onClose={(...args) => {
              props.onClose(...args);
              setOpen(false);
            }}
            onNavigate={props.onNavigate}
          />
        ) : null}
      </div>
    );
  }

  function renderDialog(
    overrides: Partial<{
      onClose: ReturnType<typeof vi.fn>;
      onNavigate: ReturnType<typeof vi.fn>;
      startOpen: boolean;
      searchMore: JobFinderGlobalSearchMore;
    }> = {},
  ) {
    const onClose = overrides.onClose ?? vi.fn();
    const onNavigate = overrides.onNavigate ?? vi.fn();

    const view = render(
      <DialogHarness
        onClose={onClose}
        onNavigate={onNavigate}
        {...overrides}
      />,
      { container: appRoot },
    );

    return { ...view, onClose, onNavigate };
  }

  it("renders an accessible modal that focuses and selects the search field", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", {
      name: "Search your workspace",
    });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", {
        name: "Search your workspace",
      }),
    );
    expect(
      screen.getByText("Everything saved on this device is searchable."),
    ).toBeTruthy();
    expect(appRoot.getAttribute("inert")).toBe("");
    expect(appRoot.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps modal results in normal flow so the dialog grows before it scrolls", () => {
    renderDialog();

    typeQuery("typescript");
    const results = document.querySelector<HTMLElement>(
      "[data-job-finder-global-search-results]",
    );

    expect(results?.className).toContain("relative");
    expect(results?.className).not.toContain("absolute");
    expect(screen.getByText("2 results")).toBeTruthy();
  });

  it("keeps Tab cycling inside the dialog", () => {
    renderDialog();

    typeQuery("typescript");
    const input = screen.getByRole("combobox", {
      name: "Search your workspace",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });

    expect(document.activeElement).not.toBe(document.body);
    const dialog = screen.getByRole("dialog", {
      name: "Search your workspace",
    });
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "Tab",
      shiftKey: true,
    });
    expect(
      screen
        .getByRole("dialog", { name: "Search your workspace" })
        .contains(document.activeElement),
    ).toBe(true);
  });

  it.each(["", "a", "platform", "no match"])(
    "dismisses the whole palette in one Escape with query %j and consumes the key",
    (query) => {
      const { onClose, onNavigate } = renderDialog({ startOpen: false });
      const opener = screen.getByRole("button", { name: "Open search" });
      opener.focus();
      fireEvent.click(opener);
      const input = screen.getByRole("combobox");
      const layer = screen.getByRole("dialog").parentElement;
      typeQuery(query);
      const outside = vi.fn();
      document.addEventListener("keydown", outside);
      try {
        expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
        expect(outside).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener("keydown", outside);
      }
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(layer?.isConnected).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(appRoot.hasAttribute("inert")).toBe(false);
      expect(appRoot.hasAttribute("aria-hidden")).toBe(false);
    },
  );

  it.each(["pending", "ready"])(
    "dismisses with one Escape while saved matches are %s",
    async (phase) => {
      const searchMore = vi.fn<JobFinderGlobalSearchMore>().mockResolvedValue({
        entries: [{ ...sampleEntries[0]!, subtitle: "Aster Studio · Remote" }],
        incomplete: false,
        failed: false,
      });
      const { onClose } = renderDialog({ searchMore });
      typeQuery("Aster Studio");
      const input = screen.getByRole("combobox");
      if (phase === "ready") {
        const option = await screen.findByRole("option", {
          name: /Aster Studio/,
        });
        expect(input.getAttribute("aria-activedescendant")).toBe(option.id);
        expect(document.activeElement).toBe(input);
      } else {
        // The read has not landed yet: no row for it and no count claimed.
        expect(screen.queryByRole("option", { name: /Aster/ })).toBeNull();
        expect(screen.getByRole("status").textContent).toBe("");
        typeQuery("Aster Studio Remote");
      }
      fireEvent.keyDown(input, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      expect(searchMore).toHaveBeenCalledTimes(1);
    },
  );

  it("leaves composition and a newer overlay in control without collapsing results", () => {
    const { onClose } = renderDialog();
    const input = screen.getByRole("combobox");
    // Chromium clears a native search field on Escape, even with the × hidden.
    expect(input.getAttribute("type")).toBe("text");
    typeQuery("platform");
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    const above = acquireJobFinderOverlay(vi.fn());
    try {
      expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByText("2 results")).toBeTruthy();
    } finally {
      above.release();
    }
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps typing, selection and activation in the palette while allowing the search shortcut", () => {
    const { onNavigate } = renderDialog();
    const input = screen.getByRole("combobox");
    typeQuery("platform");
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    try {
      fireEvent.keyDown(input, { key: "k", ctrlKey: true });
      expect(outside).toHaveBeenCalledTimes(1);
      outside.mockClear();
      fireEvent.keyDown(input, { key: "/" });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onNavigate).toHaveBeenCalledWith(sampleEntries[1]);
      expect(outside).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", outside);
    }
  });

  it("closes through a named control while restoring focus to the opener", async () => {
    const { onClose } = renderDialog({ startOpen: false });
    const opener = screen.getByRole("button", { name: "Open search" });
    opener.focus();
    fireEvent.click(opener);

    const closeButton = await screen.findByRole("button", {
      name: "Close search",
    });
    closeButton.focus();
    fireEvent.click(closeButton);

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Search your workspace",
        }),
      ).toBeNull(),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it("restores the exact root isolation attributes on unmount", () => {
    appRoot.setAttribute("inert", "persisted");
    appRoot.setAttribute("aria-hidden", "false");

    const { unmount } = renderDialog();
    expect(appRoot.getAttribute("inert")).toBe("");
    expect(appRoot.getAttribute("aria-hidden")).toBe("true");

    unmount();

    expect(appRoot.getAttribute("inert")).toBe("persisted");
    expect(appRoot.getAttribute("aria-hidden")).toBe("false");
  });

  it("closes after navigating so owners never stack overlays", () => {
    const onNavigate = vi.fn();
    const onClose = vi.fn();
    renderDialog({ onClose, onNavigate });

    typeQuery("resume");
    const resumeOption = screen.getAllByRole("option", { name: /Elian CV/ })[0];
    expect(resumeOption).toBeTruthy();
    fireEvent.click(resumeOption as HTMLElement);

    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ href: "/job-finder/settings?asset=resume" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", {
        name: "Search your workspace",
      }),
    ).toBeNull();
  });
});

describe("JobFinderGlobalSearch", () => {
  it("searches local metadata, groups results, and navigates through the owner callback", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={onNavigate} />,
    );

    typeQuery("typescript");
    expect(screen.getByText("2 results")).toBeTruthy();
    expect(
      document.querySelector<HTMLElement>(
        "[data-job-finder-global-search-results]",
      )?.className,
    ).toContain("absolute");
    fireEvent.click(
      screen.getByRole("option", { name: /Platform Engineer Acme/i }),
    );
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        href: "/job-finder/discovery?job=one",
        id: "one",
        kind: "job",
      }),
    );
  });

  it("supports arrow-key highlighting with Enter selection through the combobox pattern", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={onNavigate} />,
    );
    const input = screen.getByRole("combobox", {
      name: "Search your workspace",
    });

    typeQuery("platform engineer");
    expect(input.getAttribute("aria-expanded")).toBe("true");

    // The first result is highlighted before any key, so Enter's target shows.
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-option-0$/);
    expect(
      screen
        .getByRole("option", { name: /Platform Engineer Acme/i })
        .getAttribute("aria-selected"),
    ).toBe("true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-option-1$/);
    expect(
      screen
        .getByRole("option", { name: /Senior Platform Engineer/i })
        .getAttribute("aria-selected"),
    ).toBe("true");

    const results = screen
      .getByRole("listbox")
      .closest<HTMLElement>("[data-job-finder-global-search-results]")!;
    results.scrollTop = 65;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(results.scrollTop).toBe(0);
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-option-0$/);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        href: "/job-finder/discovery?job=one",
        id: "one",
      }),
    );
    expect((input as HTMLInputElement).value).toBe("");
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("dismisses the popup with Escape and reopens on the next query change", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={onNavigate} />,
    );
    const input = screen.getByRole("combobox", {
      name: "Search your workspace",
    });

    typeQuery("typescript");
    expect(screen.getByText("2 results")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByText("2 results")).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect((input as HTMLInputElement).value).toBe("typescript");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onNavigate).not.toHaveBeenCalled();

    typeQuery("typescript ");
    expect(screen.getByText("2 results")).toBeTruthy();
  });

  it("keeps result options out of the Tab order while staying click-selectable", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={onNavigate} />,
    );

    typeQuery("typescript");
    for (const option of screen.getAllByRole("option")) {
      expect(option.getAttribute("tabindex")).toBe("-1");
      expect(option.tagName).toBe("BUTTON");
    }
  });

  it("ignores navigation and selection keys during IME composition", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={onNavigate} />,
    );
    const input = screen.getByRole("combobox", {
      name: "Search your workspace",
    });

    typeQuery("typescript");

    // Composition-phase ArrowDown must not move the active option...
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-option-0$/);
    fireEvent.keyDown(input, {
      isComposing: true,
      key: "ArrowDown",
      keyCode: 229,
    });
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-option-0$/);

    // ...and a composing Enter must never commit a selection.
    fireEvent.keyDown(input, {
      isComposing: true,
      key: "Enter",
      keyCode: 229,
    });
    expect(onNavigate).not.toHaveBeenCalled();

    // A 229 keydown without the flag is still composition.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onNavigate).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("brings the keyboard-highlighted option into view with nearest scrolling", () => {
    render(
      <JobFinderGlobalSearch entries={sampleEntries} onNavigate={vi.fn()} />,
    );

    typeQuery("engineer");
    fireEvent.keyDown(
      screen.getByRole("combobox", {
        name: "Search your workspace",
      }),
      { key: "ArrowDown" },
    );
    fireEvent.keyDown(
      screen.getByRole("combobox", {
        name: "Search your workspace",
      }),
      { key: "ArrowDown" },
    );

    const secondOption = screen.getByRole("option", {
      name: /Senior Platform Engineer/,
    });
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollIntoViewMock.mock.contexts).toContain(secondOption);
  });

  it("shows a zero-results state for queries without matches", () => {
    render(<JobFinderGlobalSearch entries={[]} onNavigate={vi.fn()} />);

    typeQuery("zzzz");
    expect(screen.getByText("0 results")).toBeTruthy();
    expect(screen.getByText("No results for “zzzz”")).toBeTruthy();
    expect(screen.getByText(/Try a company, a job title/)).toBeTruthy();
  });

  it("adds the saved jobs the store finds, and says it is searching once the read is slow", async () => {
    let answer: (found: {
      entries: typeof sampleEntries;
      incomplete: boolean;
      failed: boolean;
    }) => void = () => undefined;
    const searchMore = vi.fn(
      () =>
        new Promise<{
          entries: typeof sampleEntries;
          incomplete: boolean;
          failed: boolean;
        }>((resolve) => {
          answer = resolve;
        }),
    );
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );
    typeQuery("platform");
    await waitFor(() => expect(searchMore).toHaveBeenCalledWith("platform"));
    // A quick read lands silently; only a slow one is announced.
    expect(screen.getByRole("combobox").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("Searching your saved jobs…")).toBeNull();
    expect(await screen.findByText("Searching your saved jobs…")).toBeTruthy();
    expect(screen.queryByText(/^No results for/)).toBeNull();
    answer({ entries: [sampleEntries[0]!], incomplete: false, failed: false });
    expect(
      await screen.findByRole("option", { name: /Platform Engineer/ }),
    ).toBeTruthy();
    expect(screen.getByRole("combobox").getAttribute("aria-busy")).toBe(
      "false",
    );
    expect(screen.getByText("1 result")).toBeTruthy();
  });

  it("says the saved jobs could not be searched when the store fails, and tries again", async () => {
    const searchMore = vi
      .fn()
      .mockRejectedValueOnce(new Error("database is locked"))
      .mockResolvedValue({
        entries: [sampleEntries[0]!],
        incomplete: false,
        failed: false,
      });
    const settings = {
      href: "/job-finder/settings",
      id: "screen:settings",
      kind: "screen" as const,
      metadata: [],
      subtitle: "Applying, AI, appearance",
      title: "Settings",
    };
    render(
      <JobFinderGlobalSearch
        entries={[settings]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );
    typeQuery("settings");
    // A screen still matches; the banner speaks only for the saved jobs.
    expect(
      await screen.findByText("Your saved jobs could not be searched."),
    ).toBeTruthy();
    expect(screen.getByRole("option", { name: /Settings/ })).toBeTruthy();
    expect(screen.queryByText("Searching your saved jobs…")).toBeNull();

    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
    await waitFor(() => expect(searchMore).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole("option", { name: /Platform Engineer/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows no count over a failed search with nothing to show", async () => {
    const searchMore = vi.fn(() =>
      Promise.reject(new Error("database is locked")),
    );
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );
    typeQuery("platform");
    await screen.findByText("Your saved jobs could not be searched.");
    expect(screen.queryByText("0 results")).toBeNull();
    expect(screen.queryByText(/^No results for/)).toBeNull();
  });

  it("shows what came back when part of the search fails", async () => {
    const searchMore = vi.fn(() =>
      Promise.resolve({
        entries: [sampleEntries[0]!],
        incomplete: true,
        failed: false,
      }),
    );
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );
    typeQuery("platform");
    expect(
      await screen.findByRole("option", { name: /Platform Engineer/ }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Some of your saved jobs could not be searched/),
    ).toBeTruthy();
  });

  it("dispatches searchMore immediately on input and coalesces rapid bursts to the latest query", async () => {
    const resolvers: Array<
      (found: {
        entries: typeof sampleEntries;
        incomplete: boolean;
        failed: boolean;
      }) => void
    > = [];
    const searchMore = vi.fn(
      () =>
        new Promise<{
          entries: typeof sampleEntries;
          incomplete: boolean;
          failed: boolean;
        }>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );

    typeQuery("En");
    expect(searchMore).toHaveBeenCalledTimes(1);
    expect(searchMore).toHaveBeenLastCalledWith("En");

    // Rapid typing while "En" is in flight coalesces intermediate prefixes.
    typeQuery("Eng");
    typeQuery("Engi");
    typeQuery("Engineer");
    expect(searchMore).toHaveBeenCalledTimes(1);

    // Stale "En" resolves: its entries are ignored and only "Engineer" fires next.
    resolvers[0]!({
      entries: [sampleEntries[1]!],
      incomplete: false,
      failed: false,
    });
    await waitFor(() => expect(searchMore).toHaveBeenCalledTimes(2));
    expect(searchMore).toHaveBeenLastCalledWith("Engineer");
    expect(await screen.findByText("Searching your saved jobs…")).toBeTruthy();

    resolvers[1]!({
      entries: [sampleEntries[0]!],
      incomplete: false,
      failed: false,
    });
    expect(
      await screen.findByRole("option", { name: /Platform Engineer Acme/ }),
    ).toBeTruthy();
    expect(screen.getByText("1 result")).toBeTruthy();
  });

  it.each(["initial", "keyboard", "pointer"])(
    "keeps the %s choice when a saved job arrives above it",
    async (choice) => {
      const onNavigate = vi.fn();
      const searchMore = vi.fn(() =>
        Promise.resolve({
          entries: [sampleEntries[0]!],
          incomplete: false,
          failed: false,
        }),
      );
      render(
        <JobFinderGlobalSearch
          entries={[
            ...(choice === "initial" ? [] : [sampleEntries[1]!]),
            { ...sampleEntries[2]!, metadata: ["platform"] },
          ]}
          onNavigate={onNavigate}
          searchMore={searchMore}
        />,
      );
      const input = screen.getByRole("combobox");
      typeQuery("platform");
      const chosen = screen.getByRole("option", { name: /Elian/ });
      if (choice === "keyboard") fireEvent.keyDown(input, { key: "ArrowDown" });
      if (choice === "pointer") fireEvent.mouseMove(chosen);
      expect(chosen.getAttribute("aria-selected")).toBe("true");
      await screen.findByRole("option", { name: /Acme/ });
      expect(chosen.getAttribute("aria-selected")).toBe("true");
      expect(input.getAttribute("aria-activedescendant")).toBe(chosen.id);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onNavigate).toHaveBeenCalledWith(
        expect.objectContaining({ id: "resume" }),
      );
    },
  );

  it("ignores a superseded request even if the person types the same words again", async () => {
    const answers: Array<
      (value: Awaited<ReturnType<JobFinderGlobalSearchMore>>) => void
    > = [];
    const searchMore = vi.fn<JobFinderGlobalSearchMore>(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={onNavigate}
        searchMore={searchMore}
      />,
    );
    typeQuery("Aster Studio");
    typeQuery("Aster");
    typeQuery("Aster Studio");
    answers[0]!({
      entries: [sampleEntries[0]!],
      incomplete: false,
      failed: false,
    });
    await waitFor(() => expect(searchMore).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
    answers[1]!({
      entries: [sampleEntries[1]!],
      incomplete: false,
      failed: false,
    });
    expect(await screen.findByRole("option", { name: /Globex/ })).toBeTruthy();
    typeQuery("Aster");
    typeQuery("Aster Studio");
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("keeps a matching saved job in place while a longer query is read, and opens it as the latest answer has it", async () => {
    const answers: Array<
      (value: Awaited<ReturnType<JobFinderGlobalSearchMore>>) => void
    > = [];
    const searchMore = vi.fn<JobFinderGlobalSearchMore>(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const onNavigate = vi.fn();
    const aster = {
      ...sampleEntries[0]!,
      id: "job:7",
      subtitle: "Aster Studio · Remote",
    };
    const other = {
      ...sampleEntries[1]!,
      id: "job:8",
      subtitle: "Globex · Hybrid",
    };
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={onNavigate}
        searchMore={searchMore}
      />,
    );
    const input = screen.getByRole("combobox");
    typeQuery("platform");
    answers[0]!({
      entries: [aster, other],
      incomplete: false,
      failed: false,
    });
    await screen.findByRole("option", { name: /Aster Studio/ });
    expect(screen.getByText("2 results")).toBeTruthy();

    const results = screen
      .getByRole("listbox")
      .closest<HTMLElement>("[data-job-finder-global-search-results]")!;
    results.scrollTop = 65;
    typeQuery("platform aster");
    expect(results.scrollTop).toBe(0);
    expect(input.getAttribute("aria-busy")).toBe("true");
    // The row that still matches never leaves; the one that does not goes.
    const kept = screen.getByRole("option", { name: /Aster Studio/ });
    expect(screen.queryByRole("option", { name: /Globex/ })).toBeNull();
    expect(kept.getAttribute("aria-selected")).toBe("true");
    // The count does not flash to "Searching" for a quick read.
    expect(screen.getByRole("status").textContent).toBe("2 results");

    // Enter before the latest answer waits for it instead of opening the
    // earlier answer's copy of the job.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
    answers[1]!({
      entries: [{ ...aster, subtitle: "Aster Studio · Remote · Shortlisted" }],
      incomplete: false,
      failed: false,
    });
    await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1));
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "job:7",
        subtitle: "Aster Studio · Remote · Shortlisted",
      }),
    );
  });

  it("opens nothing when the job chosen early is not in the latest answer", async () => {
    const answers: Array<
      (value: Awaited<ReturnType<JobFinderGlobalSearchMore>>) => void
    > = [];
    const searchMore = vi.fn<JobFinderGlobalSearchMore>(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const onNavigate = vi.fn();
    const stale = { ...sampleEntries[0]!, id: "job:7" };
    const current = { ...sampleEntries[1]!, id: "job:9" };
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={onNavigate}
        searchMore={searchMore}
      />,
    );
    const input = screen.getByRole("combobox");
    typeQuery("platform");
    answers[0]!({ entries: [stale], incomplete: false, failed: false });
    await screen.findByRole("option", { name: /Acme/ });
    typeQuery("platform eng");
    fireEvent.keyDown(input, { key: "Enter" });
    answers[1]!({ entries: [current], incomplete: false, failed: false });
    await screen.findByRole("option", { name: /Globex/ });
    expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
    // The latest answer's own rows open at once.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job:9" }),
    );
  });

  it("says a capped list is not every match", async () => {
    const searchMore = vi.fn<JobFinderGlobalSearchMore>(() =>
      Promise.resolve({
        entries: [sampleEntries[0]!, sampleEntries[1]!],
        incomplete: false,
        failed: false,
        limited: true,
      }),
    );
    render(
      <JobFinderGlobalSearch
        entries={[]}
        onNavigate={vi.fn()}
        searchMore={searchMore}
      />,
    );
    typeQuery("platform");
    expect(
      await screen.findByText("Showing 2 matches · keep typing to narrow"),
    ).toBeTruthy();
    expect(screen.queryByText("2 results")).toBeNull();
  });

  it("does not search on one noisy character", () => {
    render(<JobFinderGlobalSearch entries={[]} onNavigate={vi.fn()} />);
    typeQuery("a");
    expect(screen.queryByText(/local records match/i)).toBeNull();
  });

  it("wraps long result labels and exposes their complete names", () => {
    const longTitle = "ApplicationTitleWithoutAnyWordBreaksAtAll";
    const longSubtitle = "CompanyWithoutAnyWordBreaks · RemoteWithoutBreaks";
    render(
      <JobFinderGlobalSearch
        entries={[
          {
            href: "/job-finder/applications/one",
            id: "one",
            kind: "application",
            metadata: ["long"],
            subtitle: longSubtitle,
            title: longTitle,
          },
        ]}
        onNavigate={vi.fn()}
      />,
    );

    typeQuery("long");
    const result = screen.getByRole("option", {
      name: /ApplicationTitleWithoutAnyWordBreaksAtAll/,
    });
    const title = result.querySelector("strong");
    const subtitle = result.querySelector("span");
    expect(result.className).toContain("min-w-0");
    expect(title?.className).toContain("break-words");
    expect(title?.getAttribute("title")).toBe(longTitle);
    expect(subtitle?.className).toContain("break-words");
    expect(subtitle?.getAttribute("title")).toBe(longSubtitle);
  });
});

describe("JobFinderGlobalSearch recent items", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  it("offers what was opened lately while nothing is typed", () => {
    const onNavigate = vi.fn();
    render(
      <JobFinderGlobalSearch
        entries={sampleEntries}
        onNavigate={onNavigate}
        resultsLayout="in-flow"
      />,
    );
    // Nothing opened yet: no Recent list.
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();

    typeQuery("Globex");
    fireEvent.click(
      screen.getByRole("option", { name: /Senior Platform Engineer/ }),
    );
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // The box empties after opening; the job is now one press away.
    const recent = screen.getByRole("region", { name: "Recent" });
    fireEvent.click(
      within(recent).getByRole("button", { name: /Senior Platform Engineer/ }),
    );
    expect(onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "two" }),
    );
  });
});
