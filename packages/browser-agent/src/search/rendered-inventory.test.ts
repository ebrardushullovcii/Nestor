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
  input.page.content = () => Promise.resolve(
    current === start ? card(1) + next(queued) + next(landed) : card(2) + next(queued),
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
    input.hands.observe = async () => ({ ...await observe(), loading: clicked });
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
