import { expect, test } from "vitest";
import { buildApplyFormObservation } from "../apply/page-hands";
import {
  compactSearchObservation,
  describeSearchObservation,
  createSearchViewDescriber,
  formatCompactedSearchObservation,
  UNCHANGED_VIEW_NOTE,
  searchObservationDelta,
  applySearchObservationDelta,
  searchViewOf,
  type SearchObservationDelta,
} from "./search-observation";
import { createPageTools } from "../page-tools";
import type { AgentLoopMessage } from "@nestor/agent-runtime";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";

test("search observations preserve every link, multiline label, heading, action and full text", () => {
  const view = buildApplyFormObservation(
    {
      url: "https://example.test",
      title: "Jobs",
      bodyText: "text",
      controls: [],
      actions: [],
      links: [],
      headings: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: null,
    },
    "2026-11-06T00:00:00Z",
  );
  view.bodyTextExcerpt = "evidence ".repeat(10000) + "End requirements";
  view.links = Array.from({ length: 250 }, (_, i) => ({
    ref: `l${i}`,
    label: `Inxhinier ${i}\nEmployer\nEurope`,
    href: `https://example.test/job/${i}`,
    visible: true,
    destination: "page" as const,
    opensNewWindow: false,
    origin: "https://example.test",
    topOffset: i,
  }));
  const output = describeSearchObservation(view);
  const decoded: unknown = JSON.parse(output.slice(output.indexOf("\n") + 1));
  expect(decoded).toEqual(view);
});

test("an unchanged view is reusable while the complete view stays in history", () => {
  const views = createSearchViewDescriber();
  const view = buildApplyFormObservation(
    {
      url: "https://example.test",
      title: "Jobs",
      bodyText: "Listing text\n".repeat(200),
      controls: [],
      actions: [],
      links: [],
      headings: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: null,
    },
    "2026-11-06T00:00:00Z",
  );
  const first = views.describe(view);
  expect(first).toContain('"kind":"full"');
  const changed = {
    ...view,
    observedAt: "2026-11-07T00:00:00Z",
    networkMutationCount: 1234,
    signature: "fresh-signature",
  };
  const delta = views.describe(changed);
  expect(delta).toContain(UNCHANGED_VIEW_NOTE);
  const decoded = JSON.parse(
    delta.slice(delta.indexOf("\n") + 1),
  ) as SearchObservationDelta;
  expect(applySearchObservationDelta(view, decoded)).toEqual(changed);
  expect(views.describe(changed)).toContain('"kind":"delta"');
  const restored = views.restoreContext(
    [{ role: "tool", toolCallId: "action", content: delta }],
    changed,
  );
  expect(restored).toContain(first);
  expect(
    views.restoreContext(
      [
        { role: "user", content: first },
        { role: "tool", toolCallId: "action", content: delta },
      ],
      changed,
    ),
  ).toBeNull();
});

test("page deltas round-trip insertions, deletions, reordered and duplicate entries, empty arrays and removed optional fields", () => {
  const view = {
    url: "https://example.test",
    observedAt: "before",
    navigationNote: "old",
    links: Array.from({ length: 50 }, (_, i) => ({
      ref: `l${i}`,
      label: `Listing ${i}`,
      href: `https://example.test/${i}`,
    })),
    controls: [{ ref: "old", value: "old" }],
    bodyTextExcerpt: "all the text",
  } as unknown as Parameters<typeof searchObservationDelta>[0];
  const rest = structuredClone(view);
  delete rest.navigationNote;
  const current = {
    ...rest,
    observedAt: "after",
    links: [
      view.links[10],
      view.links[10],
      ...view.links.slice(20),
      { ...view.links[0], label: "changed" },
    ],
    controls: [],
    loading: false,
  };
  const delta = searchObservationDelta(view, current, "base", "next");
  expect(delta.unset).toContain("navigationNote");
  expect(delta.arrays.links).toBeDefined();
  expect(applySearchObservationDelta(view, delta)).toEqual(current);
});

test("observe explicitly returns the whole page even after a reusable action delta", async () => {
  const view = {
    observedAt: "now",
    links: [],
    controls: [],
    actions: [],
    clickables: [],
    headings: [],
    bodyTextExcerpt: "evidence".repeat(1000),
    openedTabs: [],
  } as unknown as Parameters<typeof searchObservationDelta>[0];
  const views = createSearchViewDescriber();
  views.pinView(view);
  expect(views.describe(view)).toContain('"kind":"delta"');
  const page = createPageTools(
    { observe: () => Promise.resolve(view) } as ApplyPageHands,
    {
      describe: (observation) => views.describe(observation),
      describeFull: (observation) => views.pinView(observation),
    },
  );
  const result = await page.tools
    .find((tool) => tool.definition.function.name === "observe")!
    .execute("{}", { step: 1 });
  expect(result.kind === "ok" && result.content).toContain('"kind":"full"');
  expect(result.kind === "ok" && result.content).toContain(
    view.bodyTextExcerpt,
  );
});

const listing = (i: number, ref = `l${i}`) => ({
  ref,
  label: `Software Engineer ${i}\nEmployer ${i}\nEurope`,
  href: `https://example.test/job/${i}`,
  visible: true,
  destination: "page" as const,
  opensNewWindow: false,
  origin: "https://example.test",
  topOffset: i * 40,
});
const resultsPage = (
  cards: number,
  refs: (i: number) => string = (i) => `l${i}`,
) =>
  ({
    url: "https://example.test/jobs",
    title: "Jobs",
    observedAt: "now",
    signature: "s",
    links: Array.from({ length: cards }, (_, i) => listing(i, refs(i))),
    controls: Array.from({ length: 80 }, (_, i) => ({
      ref: `c${i}`,
      kind: "checkbox",
      label: `Location ${i}`,
      visible: false,
      required: false,
      disabled: false,
      checked: false,
      options: [],
      visibility: {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        inViewport: false,
        offCanvas: true,
        zeroSize: true,
        ariaHidden: false,
        cssHidden: true,
        viewportWidth: 1262,
        viewportHeight: 661,
      },
    })),
    actions: [],
    clickables: [],
    headings: [],
    openedTabs: [],
    bodyTextExcerpt: Array.from(
      { length: cards },
      (_, i) =>
        `[Page target {"clickRef":"${refs(i)}"}]\nSoftware Engineer ${i} → https://example.test/job/${i}\nEmployer ${i}\nEurope`,
    ).join("\n"),
    bodyTextForQuestions: Array.from(
      { length: cards },
      (_, i) => `  \n \n Software Engineer ${i} \n\t Employer ${i}`,
    ).join("\n \n"),
  }) as unknown as Parameters<typeof searchObservationDelta>[0];

const decode = (text: string) =>
  JSON.parse(text.slice(text.indexOf("\n") + 1)) as Record<string, unknown>;

test("a page that grows sends its new cards and line ranges of the text it already showed", () => {
  const views = createSearchViewDescriber();
  const first = resultsPage(60);
  const firstText = views.pinView(first);
  const more = resultsPage(70);
  const delta = views.describe(more);
  expect(delta).toContain('"kind":"delta"');
  // The ten new cards, not the sixty already shown.
  expect(delta.length).toBeLessThan(firstText.length / 4);
  const decoded = decode(delta) as unknown as SearchObservationDelta;
  expect(decoded.texts?.bodyTextExcerpt).toBeDefined();
  const base = (decode(firstText) as { observation: typeof first }).observation;
  const rebuilt = applySearchObservationDelta(base, decoded);
  expect(rebuilt.bodyTextExcerpt).toBe(more.bodyTextExcerpt);
  expect(rebuilt.links.slice(0, 60)).toEqual(base.links);
});

test("the same cards drawn again under new refs are copied with their new refs", () => {
  const before = resultsPage(50);
  const after = resultsPage(50, (i) => `l${500 + i}`);
  const delta = searchObservationDelta(before, after, "base", "next");
  expect(delta.arrays.links).toEqual([
    {
      copy: [0, 50],
      refs: Array.from({ length: 50 }, (_, i) => `l${500 + i}`),
    },
  ]);
  expect(applySearchObservationDelta(before, delta)).toEqual(after);
});

test("full views state default entry fields once, omit invisible controls transparently, and keep every visible fact", () => {
  const page = resultsPage(5);
  page.controls.unshift({
    ref: "visible-search",
    kind: "text",
    label: "Search jobs",
    visible: true,
    required: false,
    disabled: false,
    checked: false,
    options: [],
    visibility: {
      x: 12,
      y: 24,
      width: 320,
      height: 40,
      inViewport: true,
      offCanvas: false,
      zeroSize: false,
      ariaHidden: false,
      cssHidden: false,
      viewportWidth: 1262,
      viewportHeight: 661,
    },
  } as unknown as (typeof page.controls)[number]);
  const stored: string[] = [];
  const view = searchViewOf(page, {
    storeHiddenControls: (text) => {
      stored.push(text);
      return `context-${stored.length}`;
    },
  });
  const full = createSearchViewDescriber({
    storeHiddenControls: (text) => {
      stored.push(text);
      return `context-${stored.length}`;
    },
  }).pinView(page);
  expect(full).toContain("Entry fields left out have these values:");
  expect(full).toContain(
    '80 invisible controls (cssHidden/zeroSize/offCanvas) omitted from controls; read full detail with read_context_part({"id":"context-2","offset":0}).',
  );
  // Only the visible control remains in controls; the 80 invisible filter checkboxes are omitted.
  expect(view.controls).toEqual([
    {
      ref: "visible-search",
      kind: "text",
      label: "Search jobs",
      visibility: {
        x: 12,
        y: 24,
        width: 320,
        height: 40,
        viewportWidth: 1262,
        viewportHeight: 661,
      },
    },
  ]);
  expect(
    view as unknown as {
      hiddenControlsCount?: number;
      hiddenControlsPartId?: string;
    },
  ).toMatchObject({
    hiddenControlsCount: 80,
    hiddenControlsPartId: "context-1",
  });
  expect(JSON.parse(stored[0] ?? "[]")).toHaveLength(80);
  expect(view.links[0]).toEqual({
    ref: "l0",
    label: page.links[0].label,
    href: page.links[0].href,
    origin: "https://example.test",
    topOffset: 0,
  });
  // Raw page text keeps every word; only runs of blank space shrink.
  expect(view.bodyTextForQuestions!.split(/\s+/u)).toEqual(
    page.bodyTextForQuestions!.trim().split(/\s+/u),
  );
  expect(view.bodyTextForQuestions).not.toMatch(/\n\s*\n| {2}/u);
});

test("earlier views fold to receipts; the newest and its full base stay whole", () => {
  const views = createSearchViewDescriber();
  const landed = views.pinView(resultsPage(40));
  const scrolled = views.describe(resultsPage(42));
  const scrolledAgain = views.describe(resultsPage(44));
  const messages: AgentLoopMessage[] = [
    { role: "system", content: "rules" },
    { role: "user", content: `The page you have landed on:\n\n${landed}` },
    {
      role: "tool",
      toolCallId: "a",
      content: `Scrolled. The page now:\n\n${scrolled}`,
    },
    {
      role: "tool",
      toolCallId: "shot",
      content: "Current page.",
      images: [
        { dataUrl: "data:image/png;base64,AAAA", label: "Current page." },
      ],
    },
    {
      role: "tool",
      toolCallId: "b",
      content: `Scrolled. The page now:\n\n${scrolledAgain}`,
    },
  ];
  const rewrites = views.supersededContent(messages);
  // The landed page is the base of the newest delta; only the first delta
  // and the screenshot before the newest view fold.
  expect(rewrites.map((rewrite) => rewrite.index).sort()).toEqual([2, 3]);
  const foldedScroll = rewrites.find((r) => r.index === 2)!.content;
  expect(foldedScroll).toContain(
    'Scrolled. The page now:\n\n[Page view search_view_2: https://example.test/jobs ("Jobs"), since replaced by search_view_3.',
  );
  expect(foldedScroll).toContain('"cards":42');
  expect(foldedScroll).toContain('"links":42');
  expect(foldedScroll).toContain('"hiddenControls":80');
  expect(foldedScroll).not.toContain("Software Engineer 0");
  expect(rewrites.find((r) => r.index === 3)).toMatchObject({
    dropImages: true,
  });

  const pinned = views.pinView(resultsPage(44));
  messages.push({ role: "tool", toolCallId: "c", content: pinned });
  expect(
    views
      .supersededContent(messages)
      .map((rewrite) => rewrite.index)
      .sort(),
  ).toEqual([1, 2, 3, 4]);
});

test("searchViewOf preserves off-viewport or visible:false links, actions, and clickables instead of dropping route evidence", () => {
  const page = resultsPage(2);
  page.links.push({
    ...listing(99, "l99"),
    visible: false,
  });
  page.actions = [
    {
      ref: "a0",
      label: "Next page",
      kind: "other",
      visible: true,
      disabled: false,
      inForm: true,
    },
    {
      ref: "a1",
      label: "Below-the-fold Apply",
      kind: "other",
      visible: false,
      disabled: false,
      inForm: true,
    },
  ] as unknown as typeof page.actions;
  page.clickables = [
    {
      ref: "k0",
      label: "Load more roles",
      role: "button",
      visible: false,
      disabled: false,
    },
  ] as unknown as typeof page.clickables;
  const view = searchViewOf(page) as unknown as {
    links: Array<{ ref: string }>;
    actions: Array<{ ref: string }>;
    clickables: Array<{ ref: string }>;
  };
  expect(view.links.map((entry) => entry.ref)).toEqual(["l0", "l1", "l99"]);
  expect(view.actions.map((entry) => entry.ref)).toEqual(["a0", "a1"]);
  expect(view.clickables.map((entry) => entry.ref)).toEqual(["k0"]);
});

test("compactSearchObservation strips bulky raw DOM while preserving URL, title, pagination, dates, counts, action, notes, and errors", () => {
  const page = resultsPage(60);
  page.url =
    "https://jobs.example.test/search?page=2&cursor=cur_99&sort=newest";
  page.title = "Engineering Jobs — Page 2";
  page.headings = [
    { level: 1, text: "Open Engineering Roles" },
    { level: 2, text: "Remote Europe" },
  ];
  page.actions = [
    {
      ref: "a0",
      label: "Next page",
      kind: "advance",
      visible: true,
      disabled: false,
      inForm: false,
    },
    {
      ref: "a1",
      label: "Load more",
      kind: "other",
      visible: true,
      disabled: false,
      inForm: false,
    },
  ] as unknown as typeof page.actions;
  page.validationErrors = ["Filter rate limit warning"];
  page.bodyTextExcerpt = Array.from(
    { length: 60 },
    (_, i) =>
      `[Page item ${i}]\nSoftware Engineer ${i} → https://jobs.example.test/job/${i}\nEmployer ${i} — Posted ${i === 0 ? "1 day ago" : i === 59 ? "14 days ago" : "3 days ago"}\n${"Detailed card description text. ".repeat(12)}\n[End page item ${i}]`,
  ).join("\n");

  const rawSize = JSON.stringify(page).length;
  const compacted = compactSearchObservation(page, {
    observationId: "search_view_2",
    supersededBy: "search_view_3",
    actionTaken: 'Clicked "Next page"',
    modelNotes: ["Page 2 still inside 14-day window"],
    errors: ["Transient slow card load"],
  });
  const receipt = formatCompactedSearchObservation(compacted);

  expect(compacted.url).toBe(page.url);
  expect(compacted.title).toBe("Engineering Jobs — Page 2");
  expect(compacted.counts.cards).toBe(60);
  expect(compacted.counts.links).toBe(60);
  expect(compacted.counts.hiddenControls).toBe(80);
  expect(compacted.pagination.queryParams).toEqual({
    page: "2",
    cursor: "cur_99",
    sort: "newest",
  });
  expect(compacted.pagination.controls).toEqual(["Next page", "Load more"]);
  expect(compacted.observedDateRange).toMatchObject({
    count: 60,
    earliest: "14 days ago",
    latest: "1 day ago",
  });
  expect(compacted.headings).toEqual([
    "Open Engineering Roles",
    "Remote Europe",
  ]);
  expect(compacted.actionTaken).toBe('Clicked "Next page"');
  expect(compacted.modelNotes).toEqual(["Page 2 still inside 14-day window"]);
  expect(compacted.errors).toEqual([
    "Filter rate limit warning",
    "Transient slow card load",
  ]);
  // Massive size reduction: raw 40K+ char observation shrinks to < 600 chars.
  console.info("compactSearchObservation single-page footprint:", {
    rawChars: rawSize,
    compactedReceiptChars: receipt.length,
    reductionRatio: Number((rawSize / receipt.length).toFixed(1)),
  });
  expect(rawSize).toBeGreaterThan(30_000);
  expect(receipt.length).toBeLessThan(700);
  expect(receipt).toContain(
    "https://jobs.example.test/search?page=2&cursor=cur_99&sort=newest",
  );
  expect(receipt).toContain("Engineering Jobs — Page 2");
  expect(receipt).toContain('"earliest":"14 days ago"');
  expect(receipt).toContain('"latest":"1 day ago"');
  expect(receipt).not.toContain("Detailed card description text.");

  // Latest/current observation is NEVER compacted by createSearchViewDescriber.
  const describer = createSearchViewDescriber();
  const liveView = describer.pinView(page);
  expect(liveView).toContain("Detailed card description text.");
  expect(liveView).toContain("Software Engineer 59");
});

test("compactSearchObservation compares mixed calendar and relative dates against observedAt on a common timeline", () => {
  const page = resultsPage(2);
  page.observedAt = "2026-12-09T10:00:00.000Z";
  page.bodyTextExcerpt = [
    "Principal Engineer — Northwind — Posted December 1, 2026",
    "Staff Engineer — Contoso — Posted yesterday",
  ].join("\n");

  const compacted = compactSearchObservation(page);
  expect(compacted.observedDateRange).toMatchObject({
    count: 2,
    earliest: "December 1, 2026",
    latest: "yesterday",
  });
});

test("createSearchViewDescriber prepends known-posting coverage and retains known counts in superseded receipts", () => {
  const page1 = resultsPage(3);
  const page2 = resultsPage(4);
  page2.url = "https://example.test/jobs?page=2";
  const coverage = new WeakMap<
    ApplyFormObservation,
    {
      observation: ApplyFormObservation;
      summaryLine: string;
      counts: {
        totalCards: number;
        newCards: number;
        alreadyKnown: number;
        applied: number;
        shortlisted: number;
        resume: number;
        hidden: number;
        saved: number;
      };
      linkStatuses: ReadonlyMap<string, never>;
    }
  >();
  coverage.set(page1, {
    observation: page1,
    summaryLine:
      "Known-posting coverage on this view: 0 new, 3 already known (2 already applied, 1 already saved).",
    counts: {
      totalCards: 3,
      newCards: 0,
      alreadyKnown: 3,
      applied: 2,
      shortlisted: 0,
      resume: 0,
      hidden: 0,
      saved: 1,
    },
    linkStatuses: new Map<string, never>(),
  });
  const describer = createSearchViewDescriber({
    knownCoverageOf: (obs) => coverage.get(obs),
  });
  const first = describer.pinView(page1);
  expect(first).toContain(
    "Known-posting coverage on this view: 0 new, 3 already known (2 already applied, 1 already saved).",
  );
  const second = describer.describe(page2);
  const messages = [
    { role: "user" as const, content: first },
    { role: "tool" as const, toolCallId: "nav", content: second },
  ];
  const rewrites = describer.supersededContent(messages);
  expect(rewrites).toHaveLength(1);
  expect(rewrites[0]?.content).toContain(
    '"known":{"new":0,"alreadyKnown":3,"applied":2,"saved":1}',
  );
});
