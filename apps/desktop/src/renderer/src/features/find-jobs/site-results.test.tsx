// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { MemoryRouter } from "react-router-dom";
import {
  jobSiteLabel,
  JobSearchSettingsSchema,
  type JobSearchSourceQuery,
} from "@nestor/contracts";
import { createSearchSourcesStore, openJobStore } from "@nestor/db/job-store";
import {
  describeCounts,
  describeSiteSummaryCounts,
  SiteResults,
} from "./site-results";

afterEach(cleanup);
test("900 source results page on demand and repeat totals distinguish listings from new jobs", async () => {
  const store = openJobStore(":memory:");
  try {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 900),
      sources = createSearchSourcesStore(store);
    store.transaction(() => {
      for (let i = 0; i < 900; i++)
        sources.put(search.id, {
          sourceId: String(i),
          label: i === 0 ? "Jobs" : `Board ${i}`,
          url:
            i === 0
              ? "https://landing.jobs/jobs"
              : `https://board-${i}.example/`,
          state: "done",
          lane: "http",
          phase: null,
          cards: 8,
          related: 0,
          unrelated: 0,
          seen: 8,
          failedReads: 0,
          found: 0,
          added: 0,
          hidden: 0,
          ...(i === 1 ? { merged: 4, related: 4 } : {}),
          ...(i === 899
            ? {
                state: "partial" as const,
                added: 3,
                related: 3,
                found: 3,
                seen: 5,
              }
            : {}),
          message:
            i === 2
              ? "8 listings; 4 related; 0 unrelated; 4 already seen. Persisted: 4 read; 0 added; 4 already saved/merged."
              : null,
        });
    });
    let calls = 0;
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        jobs: {
          run: (_name: string, input: JobSearchSourceQuery) => {
            calls++;
            return Promise.resolve(sources.list(input));
          },
        },
      },
    });
    render(<SiteResults searchId={search.id} revision={1} />, {
      wrapper: MemoryRouter,
    });
    expect(calls).toBe(0);
    fireEvent.click(screen.getByText("What each site found"));
    await screen.findByText("1–25 of 900");
    expect(document.querySelectorAll("[data-site-result]")).toHaveLength(25);
    const first = document.querySelector<HTMLElement>("[data-site-result]")!;
    expect(
      within(first).getByText("landing.jobs", { selector: "strong" }),
    ).toBeTruthy();
    expect(first.textContent).toContain("8 listings read · 8 seen before");
    const link = within(first).getByText(
      "Review saved jobs in Found · All dates",
    );
    expect(link.getAttribute("href")).toBe(
      "/job-finder/discovery?source=0&sourceLabel=landing.jobs",
    );
    expect(
      screen.getAllByText(/8 listings read · 4 matching updated/),
    ).toHaveLength(2);
    expect(
      within(first).getByText(/0 matches for your search/).textContent,
    ).toContain("8 found before");
    fireEvent.click(screen.getByRole("button", { name: "Next sites" }));
    await screen.findByText("26–50 of 900");
    expect(screen.getByText("3 new jobs from 1 of 900 sites.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Added jobs 1" }));
    await screen.findByText("1–1 of 1");
    expect(document.querySelectorAll("[data-site-result]")).toHaveLength(1);
    expect(document.querySelector("[data-site-result]")?.textContent).toContain(
      "Board 899",
    );
    fireEvent.click(screen.getByRole("button", { name: "No additions 899" }));
    await screen.findByText("1–25 of 899");
    fireEvent.click(screen.getByRole("button", { name: "Unfinished 1" }));
    await screen.findByText("1–1 of 1");
    expect(document.querySelector("[data-site-result]")?.textContent).toContain(
      "More to read",
    );
    fireEvent.click(screen.getByRole("button", { name: "All 900" }));
    await screen.findByText("1–25 of 900");
    fireEvent.click(
      document.querySelector<HTMLElement>("[data-site-result] summary")!,
    );
    fireEvent.click(
      screen.getAllByRole("link", { name: /Review saved jobs in Found/ })[0]!,
    );
    expect(
      screen
        .getByRole("button", { name: "What each site found" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    fireEvent.click(screen.getByText("What each site found"));
    await waitFor(() =>
      expect(document.querySelectorAll("[data-site-result]")).toHaveLength(25),
    );
  } finally {
    store.close();
  }
});

test("long address labels can wrap within their site result rows", async () => {
  const address = `example.com/careers/${"engineering_role_".repeat(10)}team`;
  const url = `https://www.${address}/`;
  const store = openJobStore(":memory:");
  try {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    const sources = createSearchSourcesStore(store);
    sources.put(search.id, {
      sourceId: "1",
      label: jobSiteLabel(url),
      url,
      state: "done",
      lane: "http",
      phase: null,
      cards: 0,
      related: 0,
      unrelated: 0,
      seen: 0,
      failedReads: 0,
      found: 0,
      added: 0,
      hidden: 0,
      message: null,
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        jobs: {
          run: (_name: string, input: JobSearchSourceQuery) =>
            Promise.resolve(sources.list(input)),
        },
      },
    });
    render(<SiteResults searchId={search.id} revision={1} />, {
      wrapper: MemoryRouter,
    });
    fireEvent.click(screen.getByText("What each site found"));

    const name = await screen.findByText(address, { selector: "strong" });
    expect(name.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    for (const selector of [
      "li",
      "ul",
      '[aria-label="Per-site search results"]',
    ]) {
      expect(name.closest(selector)?.classList.contains("min-w-0")).toBe(true);
    }
  } finally {
    store.close();
  }
});

test.each([
  [
    "The site took too long to respond. Open it to check it loads, then retry the search. Other sites continue normally.",
    "This site took too long to respond.",
  ],
  [
    "page.goto: Timeout 20000ms exceeded.",
    "This site took too long to respond.",
  ],
  [
    "page.goto: net::ERR_CONNECTION_REFUSED.",
    "This site could not be reached.",
  ],
  ["Listing read returned HTTP 404.", "The page was not found."],
  ["Listing read returned HTTP 500.", "The site returned an error."],
])(
  "failed sites show a plain reason for %s before diagnostics",
  async (message, reason) => {
    const store = openJobStore(":memory:");
    try {
      const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
      const sources = createSearchSourcesStore(store);
      sources.put(search.id, {
        sourceId: "unreachable",
        label: "Unreachable board",
        url: "https://board.example/",
        state: "failed",
        lane: "browser",
        phase: null,
        cards: 0,
        related: 0,
        unrelated: 0,
        seen: 0,
        failedReads: 0,
        found: 0,
        added: 0,
        hidden: 0,
        message: `${message} Call log: internal navigation details`,
      });
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: {
          jobs: {
            run: (_name: string, input: JobSearchSourceQuery) =>
              Promise.resolve(sources.list(input)),
          },
        },
      });
      render(<SiteResults searchId={search.id} revision={1} showFailures />, {
        wrapper: MemoryRouter,
      });
      // The report opens over the list, on the failed sites, when asked.
      fireEvent.click(screen.getByText("What each site found"));
      await screen.findByText(reason);
      const diagnostics = screen
        .getByText("Technical details")
        .closest("details");
      expect(diagnostics?.open).toBe(false);
      expect(
        screen.getByText(/internal navigation details/).closest("details"),
      ).toBe(diagnostics);
      expect(
        document.querySelector<HTMLDetailsElement>(
          "[data-site-result] > details",
        )?.open,
      ).toBe(true);
    } finally {
      store.close();
    }
  },
);

test.each([
  ["waiting", null, "Queued to read this site."],
  [
    "searching",
    null,
    "This site's search is still in progress. No waiting reason has been reported.",
  ],
  [
    "searching",
    "The site asked for a pause before another read.",
    "The site asked for a pause before another read.",
  ],
] as const)(
  "active sites explain only recorded progress: %s / %s",
  async (state, message, explanation) => {
    const store = openJobStore(":memory:");
    try {
      const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
      const sources = createSearchSourcesStore(store);
      sources.put(search.id, {
        sourceId: "pending",
        label: "Pending board",
        url: "https://pending.example/",
        state,
        lane: "http",
        phase: "http",
        cards: 0,
        related: 0,
        unrelated: 0,
        seen: 0,
        failedReads: 0,
        found: 0,
        added: 0,
        hidden: 0,
        message,
      });
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: {
          jobs: {
            run: (_name: string, input: JobSearchSourceQuery) =>
              Promise.resolve(sources.list(input)),
          },
        },
      });
      render(<SiteResults searchId={search.id} revision={1} />, {
        wrapper: MemoryRouter,
      });
      fireEvent.click(screen.getByText("What each site found"));
      const label = await screen.findByText("Pending board");
      const item = label.closest<HTMLElement>("[data-site-result]")!;
      fireEvent.click(label.closest("summary")!);
      expect(within(item).getByText(explanation)).toBeTruthy();
      expect(item.textContent).not.toContain("could not be read");
      expect(within(item).queryByText("Technical details")).toBeNull();
      if (!message) expect(item.textContent).not.toContain("asked for a pause");
    } finally {
      store.close();
    }
  },
);

test.each(["partial", "failed", "stopped"] as const)(
  "B2 unfinished site %s has a concrete continuation",
  async (state) => {
    const store = openJobStore(":memory:");
    try {
      const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1),
        sources = createSearchSourcesStore(store);
      sources.put(search.id, {
        sourceId: "7",
        label: "Big board",
        url: "https://big.example/jobs",
        state,
        lane: "http",
        phase: null,
        cards: 300,
        related: 120,
        unrelated: 180,
        seen: 0,
        failedReads: 0,
        found: 120,
        added: 120,
        hidden: 0,
        message:
          "300 listings; 120 new related; 180 unrelated; 0 already seen. Quick stopped after 100 listings in a row that don't match your profile.",
      });
      const calls: [string, unknown][] = [];
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: {
          jobs: {
            run: (name: string, input: JobSearchSourceQuery) => {
              calls.push([name, input]);
              return Promise.resolve(
                name === "list_search_sources" ? sources.list(input) : {},
              );
            },
          },
        },
      });
      render(<SiteResults searchId={search.id} revision={1} />, {
        wrapper: MemoryRouter,
      });
      fireEvent.click(screen.getByText("What each site found"));
      const row = await screen.findByText(/Big board/);
      const item = row.closest<HTMLElement>("[data-site-result]")!;
      if (state === "partial") {
        expect(item.textContent).toContain("More to read");
        expect(item.textContent).not.toContain("Stopped");
      }
      fireEvent.click(
        within(item).getByRole("button", {
          name: state === "partial" ? "Keep reading" : "Continue site",
        }),
      );
      expect(calls.at(-1)).toEqual(["keep_reading", { id: 7 }]);
    } finally {
      store.close();
    }
  },
);

test("site counts read in plain words", () => {
  expect(
    describeCounts({ related: 1, unrelated: 3, seen: 3, failedReads: 1 }),
  ).toBe(
    "1 match for your search · 3 not a match · 3 found before · 1 page couldn’t be read",
  );
  expect(
    describeCounts({
      related: 4,
      unrelated: 3,
      seen: 0,
      fullReads: 2,
      partialReads: 1,
      failedReads: 1,
    }),
  ).toContain(
    "2 full postings read · 1 posting read in part · 1 page couldn’t be read",
  );
});

test("a collected card is not a successful posting read", () => {
  expect(
    describeSiteSummaryCounts({
      cards: 72,
      fullReads: 30,
      added: 19,
      merged: 11,
      seen: 8,
      failedReads: 0,
      partialReads: 0,
    }),
  ).toBe(
    "72 listings found · 30 full postings read · 19 new jobs kept · 11 matching updated",
  );
  expect(
    describeSiteSummaryCounts({
      cards: 2,
      added: 1,
      failedReads: 1,
      fullReads: 1,
    }),
  ).toBe(
    "2 listings found · 1 full posting read · 1 page couldn’t be read · 1 new job kept",
  );
  expect(
    describeSiteSummaryCounts({
      cards: 3,
      added: 2,
      partialReads: 2,
      fullReads: 0,
    }),
  ).toBe(
    "3 listings found · 0 full postings read · 2 postings read in part · 2 new jobs kept",
  );
});

test("site summary distinguishes listings read from matching jobs kept", () => {
  expect(describeSiteSummaryCounts({ cards: 387, added: 0, hidden: 0 })).toBe(
    "387 listings read · 0 matching kept",
  );
  expect(describeSiteSummaryCounts({ cards: 1, added: 1, hidden: 2 })).toBe(
    "1 listing read · 1 new job kept · 2 hidden for you",
  );
  expect(describeSiteSummaryCounts({ cards: 300, added: 120, hidden: 0 })).toBe(
    "300 listings read · 120 new jobs kept",
  );
  expect(describeSiteSummaryCounts({ cards: 8, added: 0, merged: 4 })).toBe(
    "8 listings read · 4 matching updated",
  );
  expect(
    describeSiteSummaryCounts({ cards: 8, added: 0, related: 4, hidden: 4 }),
  ).toBe("8 listings read · 4 related listings · 4 hidden for you");
  expect(
    describeSiteSummaryCounts({ cards: 9, added: 2, merged: 4, hidden: 1 }),
  ).toBe(
    "9 listings read · 2 new jobs kept · 4 matching updated · 1 hidden for you",
  );
});
