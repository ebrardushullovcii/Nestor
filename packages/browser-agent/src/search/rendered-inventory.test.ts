import { expect, test, vi } from "vitest";
import type { ListingCard } from "@nestor/contracts";
import { collectRenderedInventory } from "./rendered-inventory";
import { buildApplyFormObservation } from "../apply/page-hands";
import type { ApplyPageHands } from "../apply/types";

const card = (id: number) =>
  `<article class="job"><p class="company">Example Employer</p><h2><a href="/vacancy/${id}">Data Analyst ${id}</a></h2><p>Remote Germany</p></article>`;
function setup(kind: "append" | "replace", blocked = false) {
  let batch = 1;
  const html = () =>
    Array.from({ length: kind === "append" ? batch : 1 }, (_, i) =>
      card(kind === "append" ? i + 1 : batch),
    ).join("") +
    (batch < 3
      ? "<button>Show more roles</button>"
      : "<button disabled>Show more roles</button>");
  const page = {
    content: () => Promise.resolve(html()),
    url: () => "https://example.test/jobs",
  };
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: page.url(),
            title: "Jobs",
            bodyText: "Open jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [
              {
                index: 0,
                label: "Show more roles",
                visible: true,
                disabled: batch === 3,
              },
            ],
          },
          "2026-11-05T00:00:00Z",
        ),
      ),
    clickElement: vi.fn(() => {
      if (!blocked) batch++;
      return Promise.resolve({ ok: true });
    }),
    wait: vi.fn(() => Promise.resolve()),
  } as unknown as ApplyPageHands;
  return { page, hands };
}

test.each(["append", "replace"] as const)(
  "persists every %s batch before advancing and confirms final coverage",
  async (kind) => {
    const input = setup(kind),
      saved: number[][] = [];
    const result = await collectRenderedInventory({
      ...input,
      source: { id: "s", label: "Example" },

      allowUrl: () => true,
      onPage: (cards) => {
        saved.push(cards.map((c) => Number(c.url.split("/").at(-1))));
        return Promise.resolve();
      },
    });
    expect(saved).toEqual([[1], [2], [3]]);
    expect(result).toMatchObject({ complete: true, pagesRead: 3 });
    expect(result?.cards).toHaveLength(3);
    expect(input.hands.clickElement).toHaveBeenCalledTimes(2);
  },
);

test("a failed next-batch wait keeps early cards and an honest continuation", async () => {
  const result = await collectRenderedInventory({
    ...setup("append", true),
    source: { id: "s", label: "Example" },

    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(result?.complete).toBe(false);
  expect(result?.cards).toHaveLength(1);
  expect(result?.notes.join(" ")).toContain("no new cards");
  expect(result?.notes.join(" ")).toContain("Continue unfinished sites");
});

test("a temporarily disabled loading button is not completion evidence", async () => {
  const input = setup("append"),
    content = input.page.content,
    observe = input.hands.observe,
    advance = input.hands.clickElement;
  let pending = false,
    waits = 0;
  input.page.content = async () =>
    (await content()).replace(
      "<button>",
      pending ? "<button disabled>" : "<button>",
    );
  input.hands.observe = async () => {
    const view = await observe();
    if (pending) {
      view.loading = true;
      for (const action of view.actions) action.disabled = true;
    }
    return view;
  };
  input.hands.clickElement = () => {
    pending = true;
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  input.hands.wait = async () => {
    if (++waits % 2 === 0) {
      pending = false;
      await advance("a0");
    }
  };
  const result = await collectRenderedInventory({
    ...input,
    source: { id: "s", label: "Example" },

    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(result?.complete).toBe(true);
  expect(result?.cards).toHaveLength(3);
  expect(waits).toBe(4);
});

test("a redirect consumes the queued and canonical results URLs", async () => {
  const input = setup("append");
  const start = input.page.url();
  const queued = `${start}?page=2`;
  const landed = `${start}/page/2`;
  let current = start;
  const next = (url: string) => `<a rel="next" href="${url}">Next page</a>`;
  input.page.url = () => current;
  input.page.content = () =>
    Promise.resolve(
      current === start
        ? card(1) + next(queued) + next(landed)
        : card(2) + next(queued),
    );
  const navigate = vi.fn<ApplyPageHands["navigate"]>((url) => {
    expect(current).toBe(start);
    expect(url).toBe(queued);
    current = landed;
    return Promise.resolve({ ok: true, url: landed });
  });
  input.hands.navigate = navigate;
  const onPage = vi.fn(() => Promise.resolve());
  const result = await collectRenderedInventory({
    ...input,
    source: { id: "s", label: "Example" },
    allowUrl: () => true,
    onPage,
  });
  expect(navigate).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ complete: true, pagesRead: 2 });
  expect(result?.cards).toHaveLength(2);
  expect(onPage).toHaveBeenLastCalledWith(
    [expect.objectContaining({ url: "https://example.test/vacancy/2" })],
    { visitedUrls: [start, queued, landed], pendingUrls: [], finished: true },
  );
});

test("an unchanged card batch with a stuck loading flag returns partial inventory", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
  try {
    const input = setup("append", true);
    const observe = input.hands.observe;
    let clicked = false;
    input.hands.clickElement = () => {
      clicked = true;
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    input.hands.observe = async () => ({
      ...(await observe()),
      loading: clicked,
    });
    input.hands.wait = vi.fn<ApplyPageHands["wait"]>(
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    );
    const onPage = vi.fn(() => Promise.resolve());
    const running = collectRenderedInventory({
      ...input,
      source: { id: "s", label: "Example" },
      allowUrl: () => true,
      onPage,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await running;
    expect(result).toMatchObject({ complete: false, pagesRead: 1 });
    expect(result?.cards).toHaveLength(1);
    expect(result?.notes[0]).toContain("no new cards");
    expect(onPage).toHaveBeenCalledOnce();
    expect(input.hands.wait).toHaveBeenCalledTimes(20);
  } finally {
    vi.useRealTimers();
  }
});

test("cancellation after a saved batch preserves the callback rather than transcribing", async () => {
  const controller = new AbortController(),
    saved = vi.fn<(cards: ListingCard[]) => Promise<void>>(() => {
      controller.abort();
      return Promise.resolve();
    });
  await expect(
    collectRenderedInventory({
      ...setup("append"),
      signal: controller.signal,
      source: { id: "s", label: "Example" },

      allowUrl: () => true,
      onPage: saved,
    }),
  ).rejects.toThrow();
  expect(saved).toHaveBeenCalledOnce();
  expect(saved.mock.calls[0]?.[0]).toHaveLength(1);
});

test("an unchanged disabled More without a loading indicator returns page facts", async () => {
  const input = setup("append");
  const observe = input.hands.observe;
  let clicked = false;
  input.hands.clickElement = () => {
    clicked = true;
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  input.hands.observe = async () => {
    const view = await observe();
    if (clicked) for (const action of view.actions) action.disabled = true;
    return view;
  };
  const wait = vi.fn();
  input.hands.wait = wait;
  const result = await collectRenderedInventory({
    ...input,
    source: { id: "s", label: "Example" },
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(result?.complete).toBe(false);
  expect(result?.cards).toHaveLength(1);
  expect(result?.notes.join(" ")).toContain("1 listings; More is disabled");
  expect(wait).not.toHaveBeenCalled();
});

test("a rendered page with published vacancies that have no address of their own goes to the model", async () => {
  const posting = (title: string) =>
    `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: `${title} duties` })}</script>`;
  const page = {
    content: () =>
      Promise.resolve(
        card(1) + posting("Backend Engineer") + posting("Product Designer"),
      ),
    url: () => "https://example.test/jobs",
  };
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: page.url(),
            title: "Jobs",
            bodyText: "Open jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [],
          },
          "2026-11-05T00:00:00Z",
        ),
      ),
  } as unknown as ApplyPageHands;
  const onPage = vi.fn<
    Parameters<typeof collectRenderedInventory>[0]["onPage"]
  >(() => Promise.resolve());
  const result = await collectRenderedInventory({
    page,
    hands,
    source: { id: "source", label: "Example" },
    allowUrl: () => true,
    onPage,
  });
  expect(onPage).toHaveBeenCalledOnce();
  expect(result?.complete).toBe(false);
  expect(onPage.mock.lastCall?.[1]).toMatchObject({ finished: false });
  expect(result?.cards.map((row) => row.url)).toEqual([
    "https://example.test/vacancy/1",
  ]);
  expect(result?.notes.join(" ")).toContain(
    "2 published vacancies on https://example.test/jobs have no address of their own",
  );
});

test("collectRenderedInventory stops append-mode Load more cleanly when chronological batches pass postedWithin", async () => {
  const MS_PER_DAY = 86_400_000;
  const nowMs = Date.now();
  const iso = (daysAgo: number) =>
    new Date(nowMs - daysAgo * MS_PER_DAY).toISOString();
  const datedCard = (id: number, daysAgo: number) =>
    `<article class="job"><p class="company">Example</p><h2><a href="/vacancy/${id}">Engineer ${id}</a></h2><time datetime="${iso(daysAgo)}">${daysAgo}d</time></article>`;
  const batches = [
    [datedCard(1, 1), datedCard(2, 2)],
    [datedCard(3, 12), datedCard(4, 15)],
    [datedCard(5, 20), datedCard(6, 25)],
    [datedCard(7, 30)],
  ];
  let batchCount = 1;
  const page = {
    url: () => "https://example.test/jobs",
    content: () =>
      Promise.resolve(
        batches.slice(0, batchCount).flat().join("") +
          "<button>Show more roles</button>",
      ),
  };
  const clickElement = vi.fn(() => {
    batchCount++;
    return Promise.resolve({ ok: true });
  });
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: page.url(),
            title: "Jobs",
            bodyText: "Open jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [
              {
                index: 0,
                label: "Show more roles",
                visible: true,
                disabled: false,
              },
            ],
          },
          "2026-12-08T00:00:00Z",
        ),
      ),
    clickElement,
    wait: vi.fn(() => Promise.resolve()),
  } as unknown as ApplyPageHands;

  const result = await collectRenderedInventory({
    page,
    hands,
    source: { id: "s", label: "Example" },
    postedWithinCutoffMs: nowMs - 7 * MS_PER_DAY,
    postedWithinDays: 7,
    depth: "quick",
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });

  // Stopped after batch 3 (2 consecutive expired batches) without clicking into batch 4.
  expect(clickElement).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({
    complete: true,
    stoppedAtBoundary: true,
    outsideWindowCount: 4,
    pagesRead: 3,
  });
  expect(result?.cards.map((c) => c.title)).toEqual([
    "Engineer 1",
    "Engineer 2",
  ]);
});

test("collectRenderedInventory defers multi-directory hubs without selectDirectories instead of blindly crawling every category", async () => {
  const html = `<main>
    <section class="jobs">
      <article class="job"><p class="company">Acme</p><h2><a href="/vacancy/1">Backend Engineer</a></h2><p>Remote</p></article>
      <a href="/categories/engineering">View all Engineering jobs</a>
    </section>
    <section class="jobs">
      <article class="job"><p class="company">Beta</p><h2><a href="/vacancy/2">Account Executive</a></h2><p>Remote</p></article>
      <a href="/categories/sales">View all Sales jobs</a>
    </section>
  </main>`;
  const page = {
    url: () => "https://example.test/remote-jobs",
    content: () => Promise.resolve(html),
  };
  const navigate = vi.fn();
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: page.url(),
            title: "Remote Jobs",
            bodyText: "Remote jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [],
          },
          "2026-12-08T00:00:00Z",
        ),
      ),
    navigate,
  } as unknown as ApplyPageHands;

  const result = await collectRenderedInventory({
    page,
    hands,
    source: { id: "s", label: "Example" },
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });

  expect(navigate).not.toHaveBeenCalled();
  expect(result?.complete).toBe(false);
  expect(result?.notes.join(" ")).toContain("Multiple category directories");
});

test("collectRenderedInventory re-evaluates a card when a later page shows a fresh date after an older sighting", async () => {
  const MS_PER_DAY = 86_400_000;
  const nowMs = Date.now();
  const iso = (daysAgo: number) =>
    new Date(nowMs - daysAgo * MS_PER_DAY).toISOString();
  const page1Url = "https://example.test/jobs";
  const page2Url = "https://example.test/jobs?page=2";
  let current = page1Url;
  const page1Html = `<main>
    <article class="job"><p class="company">Acme</p><h2><a href="/vacancy/1">Refreshed Engineer</a></h2><p>Remote</p><time datetime="${iso(20)}">20d</time></article>
    <article class="job"><p class="company">Acme</p><h2><a href="/vacancy/2">Recent Engineer</a></h2><p>Remote</p><time datetime="${iso(1)}">1d</time></article>
    <a href="${page2Url}" rel="next">Next</a>
  </main>`;
  const page2Html = `<main>
    <article class="job"><p class="company">Acme</p><h2><a href="/vacancy/1">Refreshed Engineer</a></h2><p>Remote</p><time datetime="${iso(1)}">1d</time></article>
  </main>`;
  const page = {
    url: () => current,
    content: () =>
      Promise.resolve(current === page1Url ? page1Html : page2Html),
  };
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: current,
            title: "Jobs",
            bodyText: "Open jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [],
          },
          "2026-12-08T00:00:00Z",
        ),
      ),
    navigate: vi.fn((url: string) => {
      current = url;
      return Promise.resolve({ ok: true, url });
    }),
  } as unknown as ApplyPageHands;

  const result = await collectRenderedInventory({
    page,
    hands,
    source: { id: "s", label: "Example" },
    postedWithinCutoffMs: nowMs - 7 * MS_PER_DAY,
    postedWithinDays: 7,
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });

  expect(result?.complete).toBe(true);
  expect(result?.cards.map((c) => c.title).sort()).toEqual([
    "Recent Engineer",
    "Refreshed Engineer",
  ]);
  expect(result?.outsideWindowCount).toBeUndefined();
});

test("collectRenderedInventory stops duplicate pagination loops and honors model-led undated pagination decisions without a hardcoded cap", async () => {
  const buildHands = (getUrl: () => string, setUrl: (u: string) => void) =>
    ({
      observe: () =>
        Promise.resolve(
          buildApplyFormObservation(
            {
              url: getUrl(),
              title: "Jobs",
              bodyText: "Open jobs",
              headings: [],
              links: [],
              controls: [],
              clickables: [],
              openedTabs: [],
              loading: false,
              validationErrors: [],
              stepLabel: null,
              actions: [],
            },
            "2026-12-08T00:00:00Z",
          ),
        ),
      navigate: vi.fn((url: string) => {
        setUrl(url);
        return Promise.resolve({ ok: true, url });
      }),
    }) as unknown as ApplyPageHands;

  // 1. Duplicate loop across distinct page URLs stops on page 3.
  let loopCurrent = "https://loop-rendered.test/jobs";
  const loopHtml = (nextPage?: number) =>
    `<main>` +
    `<article class="job"><p class="company">Co</p><h2><a href="/jobs/1">Role 1</a></h2><p>Remote</p></article>` +
    (nextPage ? `<a href="/jobs?page=${nextPage}" rel="next">Next</a>` : "") +
    `</main>`;
  const loopMap = new Map<string, string>([
    ["https://loop-rendered.test/jobs", loopHtml(2)],
    ["https://loop-rendered.test/jobs?page=2", loopHtml(3)],
    ["https://loop-rendered.test/jobs?page=3", loopHtml(4)],
    ["https://loop-rendered.test/jobs?page=4", loopHtml(5)],
  ]);
  const loopResult = await collectRenderedInventory({
    page: {
      url: () => loopCurrent,
      content: () =>
        Promise.resolve(loopMap.get(loopCurrent) ?? "<main></main>"),
    },
    hands: buildHands(
      () => loopCurrent,
      (u) => {
        loopCurrent = u;
      },
    ),
    source: { id: "lr", label: "Loop Rendered" },
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(loopResult?.stoppedAtBoundary).toBe(true);
  expect(loopResult?.pagesRead).toBe(3);
  expect(loopResult?.cards).toHaveLength(1);
  expect(loopResult?.notes.join(" ")).toContain("zero new unique listing URLs");

  // 2. Undated paginated rendered feed consults decideUndatedPagination on page 5 and stops cleanly.
  let undatedCurrent = "https://undated-rendered.test/jobs";
  const undatedMap = new Map<string, string>();
  for (let p = 1; p <= 8; p++) {
    const u =
      p === 1
        ? "https://undated-rendered.test/jobs"
        : `https://undated-rendered.test/jobs?page=${p}`;
    undatedMap.set(
      u,
      `<main><article class="job"><p class="company">Co</p><h2><a href="/jobs/${p}">Role ${p}</a></h2><p>Remote</p></article>${p < 8 ? `<a href="/jobs?page=${p + 1}" rel="next">Next</a>` : ""}</main>`,
    );
  }
  const decide = vi.fn(() =>
    Promise.resolve({ continue: false, reason: "Zero relevant roles found." }),
  );
  const undatedResult = await collectRenderedInventory({
    page: {
      url: () => undatedCurrent,
      content: () =>
        Promise.resolve(undatedMap.get(undatedCurrent) ?? "<main></main>"),
    },
    hands: buildHands(
      () => undatedCurrent,
      (u) => {
        undatedCurrent = u;
      },
    ),
    source: { id: "ur", label: "Undated Rendered" },
    depth: "quick",
    decideUndatedPagination: decide,
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(decide).toHaveBeenCalledTimes(1);
  expect(undatedResult?.stoppedAtBoundary).toBe(true);
  expect(undatedResult?.pagesRead).toBe(5);
  expect(undatedResult?.cards).toHaveLength(5);
});

test("collectRenderedInventory preserves >7d open postings when listsOnlyActiveOpenings is true", async () => {
  const cutoffMs = Date.parse("2026-12-02T00:00:00.000Z");
  let current = "https://boards.greenhouse.io/synthetic-browser";
  const html = `<main>
    <article class="job">
      <p class="company">Synthetic Co</p>
      <h2><a href="/synthetic-browser/jobs/1">Recent Engineer</a></h2>
      <p>Remote</p>
      <time datetime="2026-12-07">Dec 7, 2026</time>
    </article>
    <article class="job">
      <p class="company">Synthetic Co</p>
      <h2><a href="/synthetic-browser/jobs/2">Active Backlog Engineer</a></h2>
      <p>Remote</p>
      <time datetime="2026-09-15">Sep 15, 2026</time>
    </article>
  </main>`;
  const hands = {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(
          {
            url: current,
            title: "Jobs",
            bodyText: "Open jobs",
            headings: [],
            links: [],
            controls: [],
            clickables: [],
            openedTabs: [],
            loading: false,
            validationErrors: [],
            stepLabel: null,
            actions: [],
          },
          "2026-12-09T00:00:00Z",
        ),
      ),
    navigate: vi.fn((url: string) => {
      current = url;
      return Promise.resolve({ ok: true, url });
    }),
  } as unknown as ApplyPageHands;
  const result = await collectRenderedInventory({
    page: {
      url: () => current,
      content: () => Promise.resolve(html),
    },
    hands,
    source: { id: "gh-browser", label: "Synthetic Board" },
    postedWithinCutoffMs: cutoffMs,
    postedWithinDays: 7,
    depth: "quick",
    listsOnlyActiveOpenings: true,
    allowUrl: () => true,
    onPage: () => Promise.resolve(),
  });
  expect(result?.complete).toBe(true);
  expect(result?.listsOnlyActiveOpenings).toBe(true);
  expect(result?.outsideWindowCount).toBeUndefined();
  expect(result?.cards.map((c) => c.title)).toEqual([
    "Recent Engineer",
    "Active Backlog Engineer",
  ]);
  expect(result?.cards.every((c) => c.listsOnlyActiveOpenings === true)).toBe(
    true,
  );
});
