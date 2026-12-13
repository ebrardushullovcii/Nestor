// @vitest-environment jsdom

import type {
  JobSearchStatus,
  RescoreSavedJobsPreview,
  RescoreSavedScope,
} from "@nestor/contracts";
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import {
  hasOpenJobFinderOverlays,
  resetJobFinderOverlaysForTests,
} from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { useJobFinderShellShortcuts } from "@renderer/features/job-finder/lib/use-job-finder-shell-shortcuts";

import {
  RescoreSavedJobs,
  formatEstimateUsd,
  type RescoreSelection,
} from "./rescore-saved-jobs";

const STATUS: JobSearchStatus = {
  search: null,
  sources: [],
  progress: null,
  sourceRevision: 0,
};

const FLASH_ASSUMPTION =
  "Estimated from off-peak OpenCode Go Flash rates ($0.15/1M uncached in, $0.003/1M cached in, $0.60/1M out, 0.6× allowance); peak or plan multipliers may differ.";
const BASELINE_ASSUMPTION =
  "Estimated using OpenCode Go Flash baseline rates; your configured scorer (claude-sonnet-5-5) may bill at different rates.";

function preview(
  scope: RescoreSavedScope,
  overrides: Partial<RescoreSavedJobsPreview> = {},
): RescoreSavedJobsPreview {
  return {
    scope,
    rowCount: 8033,
    foundCount: 8033,
    hiddenCount: 0,
    cachedCount: 7000,
    deferredCount: 1000,
    alreadyQueuedCount: 33,
    estimatedBatches: 402,
    estimatedInputTokens: 12_000_000,
    estimatedCachedInputTokens: 800_000,
    estimatedOutputTokens: 1_600_000,
    estimatedListCostUsd: 5.68,
    estimatedAllowanceUsd: 2.84,
    modelLabel: "deepseek-v4.1-flash",
    pricingAssumption: FLASH_ASSUMPTION,
    usesBaselinePricing: false,
    ...overrides,
  };
}

const PREVIEWS: Record<RescoreSavedScope, RescoreSavedJobsPreview> = {
  missing_and_stale: preview("missing_and_stale", {
    rowCount: 1033,
    foundCount: 1033,
    hiddenCount: 0,
    cachedCount: 0,
    deferredCount: 1000,
    alreadyQueuedCount: 33,
    unscoredCount: 12,
    estimatedBatches: 52,
    estimatedListCostUsd: 0.72,
    estimatedAllowanceUsd: 0.36,
  }),
  found: preview("found"),
  found_and_hidden: preview("found_and_hidden", {
    rowCount: 9245,
    foundCount: 8033,
    hiddenCount: 1212,
    cachedCount: 8000,
    deferredCount: 1212,
    alreadyQueuedCount: 33,
    estimatedBatches: 463,
    estimatedListCostUsd: 6.54,
    estimatedAllowanceUsd: 3.27,
  }),
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let run: ReturnType<typeof vi.fn>;

function stubRun(
  impl: (name: string, input: { scope?: RescoreSavedScope }) => unknown,
) {
  run = vi.fn((name: string, input: { scope?: RescoreSavedScope }) =>
    Promise.resolve().then(() => impl(name, input)),
  );
  Object.assign(window, { nestor: { jobs: { run } } });
}

function calls(name: string) {
  return run.mock.calls.filter(([called]) => called === name);
}

function renderAction(available = true, onOpenAiSettings = vi.fn()) {
  return render(
    <ToastProvider>
      <RescoreSavedJobs available={available} onOpenAiSettings={onOpenAiSettings} />
    </ToastProvider>,
  );
}

const dialog = () =>
  screen.getByRole("dialog", { name: "Re-score saved jobs" });

beforeEach(() => {
  stubRun((name, input) => {
    if (name === "rescore_saved_preview")
      return PREVIEWS[input.scope ?? "found"];
    if (name === "rescore_saved_jobs")
      return {
        queued: PREVIEWS[input.scope ?? "found"].rowCount,
        status: STATUS,
      };
    throw new Error(`${name} is not stubbed`);
  });
});

afterEach(() => {
  cleanup();
  resetJobFinderOverlaysForTests();
});

function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Re-score saved jobs" }));
  return within(dialog());
}

function queryDialog() {
  return screen.queryByRole("dialog", { name: "Re-score saved jobs" });
}

/** Holds every `rescore_saved_jobs` call open until the test settles it. */
function gateRescores() {
  const pending: Deferred<{ queued: number; status: JobSearchStatus }>[] = [];
  stubRun((name, input) => {
    if (name === "rescore_saved_preview")
      return PREVIEWS[input.scope ?? "found"];
    if (name === "rescore_saved_jobs") {
      const gate = deferred<{ queued: number; status: JobSearchStatus }>();
      pending.push(gate);
      return gate.promise;
    }
    throw new Error(`${name} is not stubbed`);
  });
  return pending;
}

describe("formatEstimateUsd", () => {
  it("reads $0.00 for nothing, <$0.01 when tiny and ~$ otherwise", () => {
    expect(formatEstimateUsd(0)).toBe("$0.00");
    expect(formatEstimateUsd(0.004)).toBe("<$0.01");
    expect(formatEstimateUsd(2.84)).toBe("~$2.84");
    expect(formatEstimateUsd(1234.5)).toBe("~$1,234.50");
  });
});

describe("RescoreSavedJobs", () => {
  it("keeps an empty selected preview local even if a previous broad preview resolves late", async () => {
    const broad = deferred<RescoreSavedJobsPreview>();
    stubRun((name) => {
      if (name === "rescore_saved_preview") return broad.promise;
      if (name === "rescore_selected_preview")
        return {
          ...preview("found", {
            rowCount: 0,
            foundCount: 0,
            cachedCount: 0,
            deferredCount: 0,
            alreadyQueuedCount: 0,
          }),
          ids: [],
        };
      throw new Error(name);
    });
    const select = createRef<RescoreSelection>();
    render(
      <ToastProvider>
        <RescoreSavedJobs ref={select} available />
      </ToastProvider>,
    );
    const view = openDialog();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    act(() => select.current?.({ ids: [1] }));
    const empty = await screen.findByRole("button", {
      name: "Nothing to re-score",
    });
    await act(async () => {
      broad.resolve(PREVIEWS.found);
      await broad.promise;
    });
    expect(empty.hasAttribute("disabled")).toBe(true);
    fireEvent.click(empty);
    expect(calls("rescore_selected_jobs")).toEqual([]);
    expect(calls("rescore_saved_jobs")).toEqual([]);
    expect(screen.getByRole("dialog").textContent).not.toContain("8,033");
  });

  it("is not offered without saved jobs", () => {
    renderAction(false);
    expect(
      screen.queryByRole("button", { name: "Re-score saved jobs" }),
    ).toBeNull();
  });

  it("opens a preview with scope, exact row count and allowance without starting a re-score", async () => {
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );

    const view = within(dialog());
    expect(
      view
        .getByRole("button", { name: "Found jobs" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(view.getByText("Every open job in Found.")).toBeTruthy();
    expect(
      view.getByText(/Applied and closed listings are left out/),
    ).toBeTruthy();
    expect(await view.findByText("8,033 jobs")).toBeTruthy();
    expect(
      view.getByText(
        "7,000 with a current score · 1,000 with an earlier score · 33 already waiting for a score",
      ),
    ).toBeTruthy();
    expect(view.getByText("~$2.84 OpenCode Go allowance")).toBeTruthy();
    expect(
      view.getByText(
        "~$5.68 at list price · deepseek-v4.1-flash · 402 batches",
      ),
    ).toBeTruthy();
    expect(
      view
        .getByRole("button", { name: "Re-score 8,033 jobs" })
        .hasAttribute("disabled"),
    ).toBe(false);

    expect(calls("rescore_saved_preview")).toEqual([
      ["rescore_saved_preview", { scope: "found" }],
    ]);
    expect(calls("rescore_saved_jobs")).toEqual([]);
  });

  it("re-fetches the preview when the scope changes and updates count and allowance", async () => {
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    await view.findByText("8,033 jobs");

    fireEvent.click(view.getByRole("button", { name: "Found & hidden jobs" }));
    expect(
      view.getByText("Every open job in Found and in Hidden."),
    ).toBeTruthy();
    expect(await view.findByText("9,245 jobs")).toBeTruthy();
    expect(view.getByText(/^8,033 found · 1,212 hidden · /)).toBeTruthy();
    expect(view.getByText("~$3.27 OpenCode Go allowance")).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Re-score 9,245 jobs" }),
    ).toBeTruthy();

    expect(calls("rescore_saved_preview")).toEqual([
      ["rescore_saved_preview", { scope: "found" }],
      ["rescore_saved_preview", { scope: "found_and_hidden" }],
    ]);
    expect(calls("rescore_saved_jobs")).toEqual([]);
  });

  it("ignores a stale preview that answers after a newer scope", async () => {
    const pending: Record<
      RescoreSavedScope,
      Deferred<RescoreSavedJobsPreview>[]
    > = { missing_and_stale: [], found: [], found_and_hidden: [] };
    stubRun((name, input) => {
      if (name !== "rescore_saved_preview") throw new Error(name);
      const gate = deferred<RescoreSavedJobsPreview>();
      pending[input.scope ?? "found"].push(gate);
      return gate.promise;
    });
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    await waitFor(() => expect(pending.found).toHaveLength(1));
    expect(view.getByText("Counting…")).toBeTruthy();
    expect(
      view
        .getByRole("button", { name: "Re-score jobs" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(view.getByRole("button", { name: "Found & hidden jobs" }));
    await waitFor(() => expect(pending.found_and_hidden).toHaveLength(1));
    await act(async () => {
      pending.found_and_hidden[0]!.resolve(PREVIEWS.found_and_hidden);
      await pending.found_and_hidden[0]!.promise;
    });
    expect(await view.findByText("9,245 jobs")).toBeTruthy();

    // The older "found" answer arrives last and must not replace it.
    await act(async () => {
      pending.found[0]!.resolve(PREVIEWS.found);
      await pending.found[0]!.promise;
    });
    expect(view.getByText("9,245 jobs")).toBeTruthy();
    expect(view.queryByText("8,033 jobs")).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Found & hidden jobs" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("closes on Cancel without starting a re-score", async () => {
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    await view.findByText("8,033 jobs");
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Re-score saved jobs" }),
      ).toBeNull(),
    );
    expect(calls("rescore_saved_jobs")).toEqual([]);
  });

  it("confirms with the chosen scope, closes and says it started", async () => {
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    await view.findByText("8,033 jobs");
    fireEvent.click(view.getByRole("button", { name: "Found & hidden jobs" }));
    fireEvent.click(
      await view.findByRole("button", { name: "Re-score 9,245 jobs" }),
    );

    await waitFor(() =>
      expect(calls("rescore_saved_jobs")).toEqual([
        ["rescore_saved_jobs", { scope: "found_and_hidden" }],
      ]),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Re-score saved jobs" }),
      ).toBeNull(),
    );
    expect(await screen.findByText("Re-scoring 9,245 saved jobs")).toBeTruthy();
    expect(
      screen.getByText(
        "Current scores stay in the list until each new one arrives.",
      ),
    ).toBeTruthy();
  });

  it("keeps the dialog open with the reason when starting fails", async () => {
    stubRun((name, input) => {
      if (name === "rescore_saved_preview")
        return PREVIEWS[input.scope ?? "found"];
      throw new Error(
        "Error invoking remote method 'jobs:run': Error: Fit scoring is busy",
      );
    });
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    fireEvent.click(
      await view.findByRole("button", { name: "Re-score 8,033 jobs" }),
    );
    expect((await view.findByRole("alert")).textContent).toBe(
      "Fit scoring is busy",
    );
    expect(dialog()).toBeTruthy();
    expect(calls("rescore_saved_jobs")).toHaveLength(1);
  });

  it("opens provider settings after a failed start without retrying the batch", async () => {
    const settings = vi.fn();
    stubRun((name) => {
      if (name === "rescore_saved_preview") return PREVIEWS.found;
      throw new Error("No AI provider is configured.");
    });
    renderAction(true, settings);
    fireEvent.click(screen.getByRole("button", { name: "Re-score saved jobs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Re-score 8,033 jobs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open AI settings" }));
    expect(settings).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("rescore_saved_jobs")).toHaveLength(1);
  });

  it("disables confirming when nothing is in scope", async () => {
    stubRun((name, input) => {
      if (name === "rescore_saved_preview")
        return preview(input.scope ?? "found", {
          rowCount: 0,
          foundCount: 0,
          cachedCount: 0,
          deferredCount: 0,
          alreadyQueuedCount: 0,
          estimatedBatches: 0,
          estimatedListCostUsd: 0,
          estimatedAllowanceUsd: 0,
        });
      throw new Error(name);
    });
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    expect(await view.findByText("0 jobs")).toBeTruthy();
    expect(view.getByText("$0.00 OpenCode Go allowance")).toBeTruthy();
    const confirm = view.getByRole("button", { name: "Nothing to re-score" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(calls("rescore_saved_jobs")).toEqual([]);
  });

  it("disables confirming when the preview fails, and retries it", async () => {
    let fail = true;
    stubRun((name, input) => {
      if (name !== "rescore_saved_preview") throw new Error(name);
      if (fail)
        throw new Error(
          "Error invoking remote method 'jobs:run': Error: Database is locked",
        );
      return PREVIEWS[input.scope ?? "found"];
    });
    renderAction();
    fireEvent.click(
      screen.getByRole("button", { name: "Re-score saved jobs" }),
    );
    const view = within(dialog());
    expect((await view.findByRole("alert")).textContent).toContain(
      "Database is locked",
    );
    expect(
      view
        .getByRole("button", { name: "Re-score jobs" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(calls("rescore_saved_jobs")).toEqual([]);

    fail = false;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    expect(await view.findByText("8,033 jobs")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("shows the default OpenCode Go Flash rate assumption under the cost", async () => {
    renderAction();
    const view = openDialog();
    await view.findByText("8,033 jobs");
    const note = view.getByText(FLASH_ASSUMPTION);
    expect(note.closest("[data-rescore-allowance]")).toBeTruthy();
    expect(note.hasAttribute("data-baseline-pricing")).toBe(false);
  });

  it("discloses baseline pricing when the configured scorer is not OpenCode Go Flash", async () => {
    stubRun((name, input) => {
      if (name === "rescore_saved_preview")
        return preview(input.scope ?? "found", {
          modelLabel: "claude-sonnet-5-5",
          pricingAssumption: BASELINE_ASSUMPTION,
          usesBaselinePricing: true,
        });
      throw new Error(name);
    });
    renderAction();
    const view = openDialog();
    await view.findByText("8,033 jobs");
    expect(
      view.getByText("~$5.68 at list price · claude-sonnet-5-5 · 402 batches"),
    ).toBeTruthy();
    const note = view.getByText(BASELINE_ASSUMPTION);
    expect(note.closest("[data-rescore-allowance]")).toBeTruthy();
    expect(note.getAttribute("data-baseline-pricing")).toBe("true");
  });

  it("says nothing about rates when nothing is in scope or main sent no assumption", async () => {
    stubRun((name, input) => {
      if (name !== "rescore_saved_preview") throw new Error(name);
      return input.scope === "found_and_hidden"
        ? preview("found_and_hidden", { pricingAssumption: undefined })
        : preview("found", { rowCount: 0, estimatedAllowanceUsd: 0 });
    });
    renderAction();
    const view = openDialog();
    expect(await view.findByText("0 jobs")).toBeTruthy();
    expect(view.queryByText(FLASH_ASSUMPTION)).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Found & hidden jobs" }));
    expect(await view.findByText("8,033 jobs")).toBeTruthy();
    expect(
      document.querySelector("[data-rescore-pricing-assumption]"),
    ).toBeNull();
  });

  it("keeps an earlier confirmation from closing the reopened preview, and keeps confirm locked until it settles", async () => {
    const pending = gateRescores();
    renderAction();
    let view = openDialog();
    fireEvent.click(
      await view.findByRole("button", { name: "Re-score 8,033 jobs" }),
    );
    await waitFor(() => expect(pending).toHaveLength(1));

    // Close while the request is still in flight, then open again.
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(queryDialog()).toBeNull());
    view = openDialog();
    await view.findByText("8,033 jobs");

    // The live request still holds the lock in the new preview.
    const locked = view.getByRole("button", { name: "Starting…" });
    expect(locked.hasAttribute("disabled")).toBe(true);
    fireEvent.click(locked);
    expect(calls("rescore_saved_jobs")).toHaveLength(1);

    await act(async () => {
      pending[0]!.resolve({ queued: 8033, status: STATUS });
      await pending[0]!.promise;
    });

    // The toast still reports the run; the reopened preview stays put.
    expect(await screen.findByText("Re-scoring 8,033 saved jobs")).toBeTruthy();
    expect(dialog()).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Re-score 8,033 jobs" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("keeps an earlier failed confirmation out of the reopened preview and reports it in a toast", async () => {
    const pending = gateRescores();
    renderAction();
    let view = openDialog();
    fireEvent.click(
      await view.findByRole("button", { name: "Re-score 8,033 jobs" }),
    );
    await waitFor(() => expect(pending).toHaveLength(1));

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(queryDialog()).toBeNull());
    view = openDialog();
    await view.findByText("8,033 jobs");
    expect(
      view.getByRole("button", { name: "Starting…" }).hasAttribute("disabled"),
    ).toBe(true);

    await act(async () => {
      pending[0]!.reject(
        new Error(
          "Error invoking remote method 'jobs:run': Error: Fit scoring is busy",
        ),
      );
      await pending[0]!.promise.catch(() => undefined);
    });

    expect(await screen.findByText("Couldn’t start the re-score")).toBeTruthy();
    expect(screen.getByText("Fit scoring is busy")).toBeTruthy();
    expect(dialog()).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText("Fit scoring is busy")).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Re-score 8,033 jobs" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("ignores a second confirm click before the first re-renders", async () => {
    const pending = gateRescores();
    renderAction();
    const view = openDialog();
    const button = await view.findByRole("button", {
      name: "Re-score 8,033 jobs",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(calls("rescore_saved_jobs")).toHaveLength(1);
  });

  it("owns the Job Finder overlay stack so shell shortcuts stand down while open", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockImplementation(
        (query: string) =>
          ({
            matches: query === "(min-width: 1200px)",
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }) as unknown as MediaQueryList,
      ),
    });
    const onToggleSidebar = vi.fn();
    const onOpenGlobalSearch = vi.fn();
    const onOpenShortcuts = vi.fn();
    function ShellShortcuts() {
      useJobFinderShellShortcuts({
        isOverlayOpen: false,
        isSearchOpen: false,
        onOpenGlobalSearch,
        onOpenShortcuts,
        onToggleSidebar,
      });
      return null;
    }
    render(
      <ToastProvider>
        <ShellShortcuts />
        <RescoreSavedJobs available />
      </ToastProvider>,
    );

    // Closed, the shell still answers Ctrl+B.
    fireEvent.keyDown(document.body, { ctrlKey: true, key: "b" });
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);

    const view = openDialog();
    await view.findByText("8,033 jobs");
    expect(hasOpenJobFinderOverlays()).toBe(true);
    const focused = document.activeElement;
    expect(focused && dialog().contains(focused)).toBe(true);
    fireEvent.keyDown(focused!, { ctrlKey: true, key: "b" });
    fireEvent.keyDown(focused!, { key: "/" });
    fireEvent.keyDown(focused!, { key: "?" });
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(onOpenGlobalSearch).not.toHaveBeenCalled();
    expect(onOpenShortcuts).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(hasOpenJobFinderOverlays()).toBe(false));
    fireEvent.keyDown(document.body, { ctrlKey: true, key: "b" });
    expect(onToggleSidebar).toHaveBeenCalledTimes(2);
  });
});
