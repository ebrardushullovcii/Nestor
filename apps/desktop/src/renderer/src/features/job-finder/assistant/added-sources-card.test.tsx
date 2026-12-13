// @vitest-environment jsdom
import {
  AssistantMessageSchema,
  JobSearchSettingsSchema,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatSourceFeedType } from "./added-sources-card";
import { AssistantMessageParts } from "./assistant-message-parts";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "nestor");
});

function makeAddedSourcesMessage(overrides: Record<string, unknown> = {}) {
  return AssistantMessageSchema.parse({
    id: "msg_sources_1",
    conversationId: "conv_1",
    role: "assistant",
    origin: "sidebar",
    createdAt: "2026-12-09T12:00:00.000Z",
    parts: [
      {
        type: "added_sources",
        batchId: "batch_1",
        receiptId: "receipt_1",
        summary: "Added 3 job sites; skipped 1 duplicate.",
        requestSummary: "Remote TypeScript & AI boards",
        status: "applied",
        added: [
          {
            id: 11,
            label: "Acme AI",
            url: "https://boards.greenhouse.io/acme",
            detectedProvider: "greenhouse",
            sampleJobCount: 14,
            reason: "Active AI engineering roles",
            region: "Remote EU",
          },
          {
            id: 12,
            label: "Linear",
            url: "https://jobs.ashbyhq.com/linear",
            detectedProvider: "ashby",
            sampleJobCount: 1,
            reason: "Product engineering",
            region: "Remote",
          },
          {
            id: 13,
            label: "Local Tech Board",
            url: "https://careers.local-tech.test/jobs",
            detectedProvider: null,
            sampleJobCount: null,
            reason: null,
            region: "Berlin",
          },
        ],
        skippedDuplicates: [
          {
            url: "https://jobs.lever.co/existing",
            canonicalUrl: "https://jobs.lever.co/existing",
            label: "Existing Co",
            existingId: 4,
          },
        ],
        ...overrides,
      },
    ],
  });
}

describe("AddedSourcesCard", () => {
  it("searches only the three new sites, never the duplicate or a stale selection", async () => {
    const settings = JobSearchSettingsSchema.parse({
      sites: { ids: [4] },
      note: "Old search",
      depth: "thorough",
    });
    const run = vi.fn((name: string, input: unknown) =>
      Promise.resolve({
        search: {
          state: "done",
          settings: name === "start_search" ? input : settings,
        },
      }),
    );
    Object.assign(window, {
      nestor: { jobs: { run, onChange: () => () => {} } },
    });
    const onOpenRoute = vi.fn<(route: string) => void>();
    const sites = new Map([
      [11, true],
      [12, true],
      [13, true],
      [4, true],
    ]);
    const onReadSites = vi.fn(() => Promise.resolve(sites));
    const actions = {
      onUndo: vi.fn(),
      onReadSites,
      onOpenRoute,
      onResolveProposal: vi.fn(),
      onAnswer: vi.fn(),
    };
    const view = render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage()}
        actions={actions}
      />,
    );
    const search = await screen.findByRole("button", {
      name: "Search these 3 sites",
    });
    fireEvent.click(search);
    await waitFor(() => expect(onOpenRoute).toHaveBeenCalledTimes(1));
    expect(run.mock.calls).toEqual([
      ["search_status", {}],
      ["start_search", { ...settings, note: "", sites: { ids: [11, 12, 13] } }],
    ]);
    const route = () =>
      new URL(onOpenRoute.mock.lastCall![0], "https://app.test");
    expect(route().pathname).toBe("/job-finder/discovery");
    expect(route().searchParams.getAll("source")).toEqual(["11", "12", "13"]);

    run.mockClear();
    run.mockResolvedValueOnce({ search: { state: "running", settings } });
    fireEvent.click(search);
    await screen.findByText(/A search is in progress/);
    expect(run.mock.calls).toEqual([["search_status", {}]]);
    expect(onOpenRoute).toHaveBeenCalledTimes(1);
    run.mockRejectedValueOnce(new Error("ECONNRESET at local bridge"));
    fireEvent.click(search);
    await screen.findByText(/Could not start the search/);
    const details = screen.getByText("Technical details").closest("details");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("ECONNRESET");
    expect(onOpenRoute).toHaveBeenCalledTimes(1);

    // Profile changes can race the click, even before the next change event.
    sites.delete(11);
    sites.set(12, false);
    run.mockClear();
    fireEvent.click(search);
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith("start_search", {
        ...settings,
        note: "",
        sites: { ids: [13] },
      }),
    );
    expect(route().searchParams.getAll("source")).toEqual(["13"]);
    sites.delete(13);
    run.mockClear();
    fireEvent.click(search);
    await screen.findByText("None of these sites are still enabled.");
    expect(run).not.toHaveBeenCalled();

    view.rerender(
      <AssistantMessageParts
        message={makeAddedSourcesMessage({ status: "undone" })}
        actions={actions}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Search/ })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Review saved jobs in Found/ }),
    );
    expect(route().searchParams.getAll("source")).toEqual(["11", "12", "13"]);
    expect(run).not.toHaveBeenCalled();
  });

  it("formats provider/feed types cleanly", () => {
    expect(formatSourceFeedType("greenhouse")).toBe("Greenhouse JSON");
    expect(formatSourceFeedType("ashby")).toBe("Ashby JSON");
    expect(formatSourceFeedType("lever")).toBe("Lever JSON");
    expect(formatSourceFeedType("workday")).toBe("Workday");
    expect(formatSourceFeedType(null)).toBe("Careers page");
  });

  it("renders added sites with provider badges, sample counts, per-row Remove/Undo, Undo batch, and Open Job sites", async () => {
    const onUndo = vi.fn().mockResolvedValue('Undid "Added 3 job sites".');
    const onRemoveSite = vi
      .fn()
      .mockResolvedValue({ status: "removed", undoId: 77 });
    const onUndoSiteChange = vi.fn().mockResolvedValue(true);
    const onOpenRoute = vi.fn();

    render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage()}
        actions={{
          onUndo,
          onRemoveSite,
          onUndoSiteChange,
          onResolveProposal: vi.fn().mockResolvedValue(undefined),
          onAnswer: vi.fn(),
          onOpenRoute,
        }}
      />,
    );

    expect(
      screen.getByText("Added 3 job sites; skipped 1 duplicate."),
    ).toBeTruthy();
    expect(screen.getByText("Remote TypeScript & AI boards")).toBeTruthy();
    expect(screen.getByText("Acme AI")).toBeTruthy();
    expect(screen.getByText("Greenhouse JSON")).toBeTruthy();
    expect(screen.getByText("14 jobs seen")).toBeTruthy();
    expect(screen.getByText("Ashby JSON")).toBeTruthy();
    expect(screen.getByText("1 job seen")).toBeTruthy();
    expect(screen.getByText("Careers page")).toBeTruthy();
    expect(screen.getByText("https://boards.greenhouse.io/acme")).toBeTruthy();
    expect(screen.getByText(/Already in Job sites: Existing Co/u)).toBeTruthy();

    // Per-row Remove removes a single site and exposes inline per-row Undo.
    fireEvent.click(screen.getByRole("button", { name: "Remove Acme AI" }));
    await waitFor(() => expect(onRemoveSite).toHaveBeenCalledWith(11));
    await screen.findByText("Removed Acme AI.");

    fireEvent.click(
      screen.getByRole("button", { name: "Undo removing Acme AI" }),
    );
    await waitFor(() => expect(onUndoSiteChange).toHaveBeenCalledWith(77));
    await screen.findByText("Restored Acme AI.");
    expect(screen.getByRole("button", { name: "Remove Acme AI" })).toBeTruthy();

    // 1-click Undo batch triggers onUndo with the receiptId.
    fireEvent.click(screen.getByRole("button", { name: "Undo batch" }));
    await waitFor(() => expect(onUndo).toHaveBeenCalledWith("receipt_1"));
    await screen.findByText('Undid "Added 3 job sites".');

    // Open Job sites jumps straight to Profile > Job sites.
    fireEvent.click(screen.getByRole("button", { name: "Open Job sites" }));
    expect(onOpenRoute).toHaveBeenCalledWith(
      "/job-finder/profile?section=sources",
    );
  });

  it("hides Undo batch and per-row Remove buttons once undone", () => {
    render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage({ status: "undone" })}
        actions={{
          onUndo: vi.fn().mockResolvedValue(null),
          onRemoveSite: vi
            .fn()
            .mockResolvedValue({ status: "removed", undoId: 1 }),
          onResolveProposal: vi.fn().mockResolvedValue(undefined),
          onAnswer: vi.fn(),
          onOpenRoute: vi.fn(),
        }}
      />,
    );

    expect(screen.getByText("Undone")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo batch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Acme AI" })).toBeNull();
  });

  it("hides Undo batch on partially_undone and reconciles live site existence on mount", async () => {
    // Only site 12 still exists in SQLite; 11 and 13 were undone/removed.
    const onReadSites = vi.fn().mockResolvedValue(new Map([[12, true]]));
    render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage({ status: "partially_undone" })}
        actions={{
          onUndo: vi.fn().mockResolvedValue(null),
          onReadSites,
          onRemoveSite: vi
            .fn()
            .mockResolvedValue({ status: "removed", undoId: 2 }),
          onResolveProposal: vi.fn().mockResolvedValue(undefined),
          onAnswer: vi.fn(),
          onOpenRoute: vi.fn(),
        }}
      />,
    );

    expect(screen.queryByRole("button", { name: "Undo batch" })).toBeNull();
    await waitFor(() => expect(onReadSites).toHaveBeenCalledWith([11, 12, 13]));
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Remove Acme AI" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Remove Linear" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Remove Local Tech Board" }),
      ).toBeNull();
    });
  });

  it("does not strike through a row when removal is unavailable", async () => {
    const onRemoveSite = vi
      .fn()
      .mockResolvedValue({ status: "unavailable" as const });
    render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage()}
        actions={{
          onUndo: vi.fn().mockResolvedValue(null),
          onRemoveSite,
          onResolveProposal: vi.fn().mockResolvedValue(undefined),
          onAnswer: vi.fn(),
          onOpenRoute: vi.fn(),
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove Acme AI" }));
    await screen.findByText("Could not remove Acme AI.");
    expect(screen.getByRole("button", { name: "Remove Acme AI" })).toBeTruthy();
  });

  it("hides Undo batch once every site in the card has been individually removed", async () => {
    const onRemoveSite = vi
      .fn()
      .mockResolvedValue({ status: "removed", undoId: null });
    render(
      <AssistantMessageParts
        message={makeAddedSourcesMessage({
          added: [
            {
              id: 21,
              label: "Solo Board",
              url: "https://jobs.ashbyhq.com/solo",
              detectedProvider: "ashby",
              sampleJobCount: 5,
              reason: null,
              region: null,
            },
          ],
          skippedDuplicates: [],
        })}
        actions={{
          onUndo: vi.fn().mockResolvedValue(null),
          onRemoveSite,
          onResolveProposal: vi.fn().mockResolvedValue(undefined),
          onAnswer: vi.fn(),
          onOpenRoute: vi.fn(),
        }}
      />,
    );

    expect(screen.getByRole("button", { name: "Undo batch" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Solo Board" }));
    await waitFor(() => expect(onRemoveSite).toHaveBeenCalledWith(21));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo batch" })).toBeNull(),
    );
  });
});
