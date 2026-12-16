import {
  JobDiscoveryTargetSchema,
  JobSearchSettingsSchema,
  type JobSearchSourceRow,
  type ListingCard,
} from "@nestor/contracts";
import { afterEach, expect, test } from "vitest";
import { openJobStore, resetJobStore } from "./job-store";
import { createSearchSourcesStore } from "./search-sources";

const store = openJobStore(":memory:");
afterEach(() => {
  store.db.exec("DELETE FROM searches;");
});

function target(id: string) {
  return JobDiscoveryTargetSchema.parse({
    id,
    label: `Source ${id}`,
    startingUrl: `https://${id}.example.test/jobs`,
    enabled: true,
  });
}

function row(
  sourceId: string,
  state: JobSearchSourceRow["state"],
): JobSearchSourceRow {
  return {
    sourceId,
    label: `Source ${sourceId}`,
    url: `https://${sourceId}.example.test/jobs`,
    state,
    lane: "http",
    phase: state === "searching" ? "http" : null,
    cards: state === "done" || state === "partial" ? 1 : 0,
    related: 0,
    unrelated: 0,
    seen: 0,
    failedReads: 0,
    fullReads: null,
    partialReads: null,
    found: 0,
    added: 0,
    hidden: 0,
    message: null,
  };
}

test("source totals span the filtered search, including productive unfinished sites", () => {
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 4);
  const sources = createSearchSourcesStore(store);
  sources.put(search.id, { ...row("a", "partial"), added: 2, found: 2 });
  sources.put(search.id, { ...row("b", "done"), added: 1, found: 1 });
  sources.put(search.id, { ...row("c", "done"), seen: 1 });
  sources.put(search.id, row("d", "failed"));
  const filters = { searchId: search.id, limit: 1, outcome: "added" as const };
  const first = sources.list(filters);
  expect(first.total).toBe(2);
  expect(first.overview).toEqual({ sites: 4, newJobs: 3, addingSites: 2, unfinishedSites: 2, seenWithoutAdditions: 1 });
  const next = sources.list({ ...filters, after: first.nextCursor! });
  expect(next.overview).toEqual(first.overview);
  expect(next.rows.map((s) => s.sourceId)).toEqual(["b"]);
  expect(sources.list({ ...filters, outcome: "unfinished" }).total).toBe(2);
  expect(sources.list({ ...filters, state: "done", outcome: "no_additions" })).toMatchObject({
    total: 1, overview: { sites: 2, addingSites: 1, unfinishedSites: 0 }, rows: [{ sourceId: "c" }],
  });
  expect(sources.list({ ...filters, text: "nothing" }).overview?.newJobs).toBe(0);
});

function card(sourceId: string): ListingCard {
  return {
    url: `https://${sourceId}.example.test/jobs/1`,
    title: "Software Engineer",
    text: "Software Engineer",
    cardFingerprint: `fp-${sourceId}`,
    sourceId,
    sourceLabel: `Source ${sourceId}`,
  };
}

function seedProgress(
  sources: ReturnType<typeof createSearchSourcesStore>,
  searchId: string,
  sourceId: string,
) {
  const startUrl = `https://${sourceId}.example.test/jobs`;
  sources.cardQueue(searchId).push([card(sourceId)]);
  sources
    .pageLog(searchId, sourceId)
    .record(startUrl, startUrl, [`https://${sourceId}.example.test/jobs/1`]);
  sources.saveNavigation(searchId, sourceId, startUrl, {
    currentUrl: `${startUrl}?page=2`,
    visitedUrls: [startUrl],
    collected: 1,
    stepCount: 2,
    savedAt: "2026-11-30T00:00:00.000Z",
  });
}

test("retryFailed reopens only failed sources and leaves settled partial and needs_you sources settled with preserved progress", () => {
  const sources = createSearchSourcesStore(store);
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 6);

  for (const id of [
    "done",
    "partial-clean",
    "partial-legacy-failure",
    "needs-you-clean",
    "needs-you-legacy-failure",
    "failed",
    "unfinished",
  ]) {
    sources.plan(search.id, target(id), false);
    seedProgress(sources, search.id, id);
  }

  sources.put(search.id, row("done", "done"));
  expect(sources.settle(search.id, "done", null, false)).toBe(true);

  sources.put(search.id, row("partial-clean", "partial"));
  expect(sources.settle(search.id, "partial-clean", null, true)).toBe(true);

  sources.put(search.id, row("partial-legacy-failure", "partial"));
  expect(
    sources.settle(
      search.id,
      "partial-legacy-failure",
      "Some of this site's work remains.",
      true,
    ),
  ).toBe(true);

  sources.put(search.id, row("needs-you-clean", "needs_you"));
  expect(sources.settle(search.id, "needs-you-clean", null, true)).toBe(true);

  sources.put(search.id, row("needs-you-legacy-failure", "needs_you"));
  expect(
    sources.settle(
      search.id,
      "needs-you-legacy-failure",
      "Sign in to continue.",
      true,
    ),
  ).toBe(true);

  sources.put(search.id, row("failed", "failed"));
  expect(sources.settle(search.id, "failed", "HTTP 503 outage", true)).toBe(
    true,
  );

  sources.put(search.id, row("unfinished", "searching"));

  // Settled `done` cleared its progress; all non-done sources preserved it.
  expect(sources.cardUrls(search.id, "done")).toEqual([]);
  expect(
    sources.navigation(search.id, "done", "https://done.example.test/jobs"),
  ).toBeNull();
  for (const id of [
    "partial-clean",
    "partial-legacy-failure",
    "needs-you-clean",
    "needs-you-legacy-failure",
    "failed",
  ]) {
    expect(sources.cardUrls(search.id, id)).toEqual([
      `https://${id}.example.test/jobs/1`,
    ]);
    expect(
      sources.navigation(search.id, id, `https://${id}.example.test/jobs`),
    ).not.toBeNull();
    expect(
      sources.pageLog(search.id, id).links(`https://${id}.example.test/jobs`),
    ).toEqual([`https://${id}.example.test/jobs/1`]);
  }

  // Only `failed` is reopened by retryFailed; settled partial and needs_you stay settled.
  expect(sources.retryFailed(search.id)).toBe(1);
  expect(sources.pending(search.id).map((item) => item.target.id)).toEqual([
    "failed",
    "unfinished",
  ]);

  // Explicit keepReading still sees partial and failed sources via unfinishedIds
  // and can copy preserved progress into a continuation search.
  expect(sources.unfinishedIds(search.id)).toEqual([
    "partial-clean",
    "partial-legacy-failure",
    "failed",
  ]);
  const continuation = store.searches.start(
    JobSearchSettingsSchema.parse({}),
    1,
  );
  sources.plan(continuation.id, target("partial-clean"), true);
  sources.copyProgress(search.id, continuation.id, "partial-clean");
  expect(sources.cardUrls(continuation.id, "partial-clean")).toEqual([
    "https://partial-clean.example.test/jobs/1",
  ]);
  expect(
    sources
      .pageLog(continuation.id, "partial-clean")
      .links("https://partial-clean.example.test/jobs"),
  ).toEqual(["https://partial-clean.example.test/jobs/1"]);
  expect(
    sources.navigation(
      continuation.id,
      "partial-clean",
      "https://partial-clean.example.test/jobs",
    ),
  ).toMatchObject({
    currentUrl: "https://partial-clean.example.test/jobs?page=2",
  });
});

test("pruneRetiredProgress preserves active rate-limited continuation state across unrelated searches and clears it once superseded", () => {
  const sources = createSearchSourcesStore(store);
  const firstSearch = store.searches.start(
    JobSearchSettingsSchema.parse({}),
    2,
  );

  for (const id of ["rate-limited", "retired-partial"]) {
    sources.plan(firstSearch.id, target(id), false);
    seedProgress(sources, firstSearch.id, id);
    sources.put(firstSearch.id, row(id, "partial"));
    sources.settle(firstSearch.id, id, null, true);
  }
  store.searches.finish(firstSearch.id, "done", null);

  sources.scheduleRateLimitContinuation({
    searchId: firstSearch.id,
    sourceId: "rate-limited",
    pacingHost: "rate-limited.example.test",
    retryAt: 10_000,
    urls: ["https://rate-limited.example.test/jobs/1"],
  });
  sources.scheduleRateLimitContinuation({
    searchId: firstSearch.id,
    sourceId: "rate-limited",
    pacingHost: "rate-limited.example.test",
    retryAt: 25_000,
    urls: [
      "https://rate-limited.example.test/jobs/1",
      "https://rate-limited.example.test/jobs/2",
    ],
  });

  expect(sources.pendingRateLimitContinuations()).toEqual([
    {
      searchId: firstSearch.id,
      sourceId: "rate-limited",
      target: target("rate-limited"),
      pacingHost: "rate-limited.example.test",
      retryAt: 25_000,
      urls: [
        "https://rate-limited.example.test/jobs/1",
        "https://rate-limited.example.test/jobs/2",
      ],
    },
  ]);

  // An unrelated search preserves both ordinary and rate-limited progress.
  const unrelatedSearch = store.searches.start(
    JobSearchSettingsSchema.parse({}),
    1,
  );
  sources.plan(unrelatedSearch.id, target("other"), false);
  sources.pruneRetiredProgress(unrelatedSearch.id);

  expect(sources.cardUrls(firstSearch.id, "retired-partial")).toEqual([
    "https://retired-partial.example.test/jobs/1",
  ]);
  expect(sources.cardUrls(firstSearch.id, "rate-limited")).toEqual([
    "https://rate-limited.example.test/jobs/1",
  ]);
  expect(
    sources
      .pageLog(firstSearch.id, "rate-limited")
      .links("https://rate-limited.example.test/jobs"),
  ).toEqual(["https://rate-limited.example.test/jobs/1"]);
  expect(
    sources.navigation(
      firstSearch.id,
      "rate-limited",
      "https://rate-limited.example.test/jobs",
    ),
  ).toMatchObject({
    currentUrl: "https://rate-limited.example.test/jobs?page=2",
  });
  expect(sources.pendingRateLimitContinuations()).toHaveLength(1);

  // Continuing the rate-limited source copies its progress (without the old retry marker)
  // and lets pruneRetiredProgress retire the old search's continuation row.
  const continuationSearch = store.searches.start(
    JobSearchSettingsSchema.parse({}),
    1,
  );
  sources.plan(continuationSearch.id, target("rate-limited"), true);
  sources.copyProgress(firstSearch.id, continuationSearch.id, "rate-limited");
  sources.pruneRetiredProgress(continuationSearch.id);

  expect(sources.cardUrls(continuationSearch.id, "rate-limited")).toEqual([
    "https://rate-limited.example.test/jobs/1",
  ]);
  expect(
    sources.navigation(
      continuationSearch.id,
      "rate-limited",
      "https://rate-limited.example.test/jobs",
    ),
  ).toMatchObject({
    currentUrl: "https://rate-limited.example.test/jobs?page=2",
  });
  expect(sources.pendingRateLimitContinuations()).toEqual([]);
});

test("regular starts carry only pending work for the matching entry, with no stale page skips or leases", () => {
  const sources = createSearchSourcesStore(store);
  const site = target("a");
  const start = (entry = site) => {
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    sources.plan(search.id, entry, false);
    sources.carryProgress(search.id, entry);
    sources.pruneRetiredProgress(search.id);
    return search.id;
  };
  const first = start();
  seedProgress(sources, first, site.id);
  const done = { ...card(site.id), url: site.startingUrl + "/other" };
  const queue = sources.cardQueue(first);
  queue.push([done]);
  queue.take(site.id, 2);
  sources.acknowledgeCards(first, [{ card: done, outcome: "seen" }]);
  sources.deferBrowserReads(first, [card(site.id)]);
  sources.put(first, row(site.id, "partial"));
  sources.settle(first, site.id, null, true);
  store.searches.finish(first, "done");
  const edited = { ...site, startingUrl: site.startingUrl + "?team=other" };
  const changed = start(edited);
  expect(sources.cardUrls(changed, site.id)).toEqual([]);
  expect(sources.navigation(changed, site.id, site.startingUrl)).toBeNull();
  expect(sources.navigation(changed, site.id, edited.startingUrl)).toBeNull();
  store.searches.finish(changed, "stopped");
  const next = start();
  expect(sources.cardOutcomes(next, site.id)).toEqual([]);
  expect(sources.deferredBrowserUrls(next, site.id)).toEqual([
    card(site.id).url,
  ]);
  expect(sources.cardQueue(next).take(site.id, 2)).toEqual([card(site.id)]);
  expect(sources.pageLog(next, site.id).restored).toBe(0);
  expect(sources.navigation(next, site.id, site.startingUrl)).toMatchObject({
    collected: 0,
    stepCount: 0,
    visitedUrls: [],
    currentUrl: site.startingUrl,
    priorCoverage: { collected: 1, currentUrl: site.startingUrl + "?page=2" },
  });
  expect(sources.cardUrls(first, site.id)).toEqual([]);
  expect(sources.navigation(first, site.id, site.startingUrl)).toBeNull();
});

test("completed browser visits survive as observations without replaying work or scheduling directories", () => {
  const sources = createSearchSourcesStore(store);
  const site = target("board");
  const entry = site.startingUrl;
  const directory = entry + "/teams";
  const north = entry + "?role=data&area=north";
  const south = directory + "/south#recent";
  const start = (address = entry) => {
    const next = { ...site, startingUrl: address };
    const { id } = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    sources.plan(id, next, false);
    sources.carryProgress(id, next);
    sources.pruneRetiredProgress(id);
    return id;
  };
  const first = start();
  const complete = {
    savedAt: "2026-12-10T00:00:00Z",
    currentUrl: north,
    visitedUrls: [
      entry,
      north,
      north,
      entry + "?session=private",
      entry + "?return=%2Fjobs%3Fcsrf%3Dprivate",
      "https://user:pass@example.test/",
    ],
    collected: 4,
    stepCount: 9,
    remainingWork: ["Stale filter"],
    deferredWork: [{ nextStep: "Old instruction" }],
    unreadPages: [{ url: north, parts: 1 }],
    outcome: { complete: true, pagesRead: 2, notes: ["Old request"] },
  };
  sources.saveNavigation(first, site.id, entry, complete);
  sources.saveNavigation(first, site.id, directory, {
    ...complete,
    currentUrl: south,
    visitedUrls: [directory, south],
  });
  sources.saveNavigation(first, site.id, directory + "?cookie=private", complete);
  sources.put(first, { ...row(site.id, "done"), lane: "browser" });
  sources.settle(first, site.id);
  store.searches.finish(first, "done");
  expect(sources.navigation(first, site.id, entry)).toBeNull();
  const stored = JSON.stringify(
    store.sql("SELECT start_url, progress_json FROM search_source_navigation").all(),
  );
  expect(stored).not.toMatch(/private|user:pass|Old|Stale/);
  const edited = start(entry + "/other");
  expect(sources.navigation(edited, site.id, entry + "/other")).toBeNull();
  store.searches.finish(edited, "done");
  const next = start();
  expect(sources.navigation(next, site.id, entry)).toMatchObject({
    currentUrl: entry,
    stepCount: 0,
    collected: 0,
    visitedUrls: [],
    priorCoverage: {
      visitedUrls: [entry, north],
      notes: [],
      unreadPages: [],
      indexPages: [],
    },
  });
  expect(sources.directories(next, site)).toEqual([]);
  expect(
    sources.navigation(next, site.id, directory)?.priorCoverage?.visitedUrls,
  ).toEqual([directory, south]);
  expect(sources.cardUrls(next, site.id)).toEqual([]);
  expect(sources.pageLog(next, site.id).restored).toBe(0);
  resetJobStore(store);
  expect(sources.navigation(start(), site.id, entry)).toBeNull();
});

test("a finished collection with a pending detail refreshes on Search and resumes on Keep reading", () => {
  const sources = createSearchSourcesStore(store);
  const site = target("detail");
  const entry = site.startingUrl;
  const filtered = entry + "?team=cloud";
  const begin = (full = false) => {
    const { id } = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    sources.plan(id, site, full);
    sources.carryProgress(id, site, full);
    sources.pruneRetiredProgress(id);
    return id;
  };
  const first = begin();
  sources.cardQueue(first).push([card(site.id)]);
  sources.saveNavigation(first, site.id, entry, {
    savedAt: "2026-12-10T00:00:00Z",
    currentUrl: filtered,
    visitedUrls: [entry, filtered],
    stepCount: 2,
    collected: 1,
    outcome: { complete: true, pagesRead: 2, notes: [] },
  });
  sources.put(first, row(site.id, "partial"));
  sources.settle(first, site.id, null, true);
  store.searches.finish(first, "done");
  const more = begin(true);
  expect(sources.navigation(more, site.id, entry)?.outcome?.complete).toBe(true);
  store.searches.finish(more, "stopped");
  const fresh = begin();
  expect(sources.navigation(fresh, site.id, entry)).toMatchObject({
    currentUrl: entry,
    visitedUrls: [],
    stepCount: 0,
    collected: 0,
    priorCoverage: { visitedUrls: [entry, filtered] },
  });
  expect(sources.cardQueue(fresh).take(site.id, 2)).toEqual([card(site.id)]);
});

test("an interrupted refresh preserves the last cursor, a later partial replaces it and Thorough continues the latest inventory", () => {
  const sources = createSearchSourcesStore(store);
  const site = target("directory");
  const entry = site.startingUrl;
  const begin = (full = false) => {
    const { id } = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
    sources.plan(id, site, full);
    sources.carryProgress(id, site, full);
    sources.pruneRetiredProgress(id);
    return id;
  };
  const partial = (id: string, cursor: string) => {
    sources.pageLog(id, site.id).record(entry, entry, [entry + "?next"]);
    sources.saveNavigation(id, site.id, entry, {
      currentUrl: entry + "?next",
      savedAt: "2026-12-10T00:00:00Z",
      collected: 3,
      stepCount: 4,
      visitedUrls: [entry],
      deferredWork: [{ cursor, nextStep: "Continue the feed." }],
      outcome: { complete: false, pagesRead: 1, notes: ["Feed interrupted."] },
    });
    sources.put(id, row(site.id, "partial"));
    sources.settle(id, site.id, null, true);
    store.searches.finish(id, "done");
  };
  const first = begin();
  partial(first, "first");
  const interrupted = begin();
  store.searches.finish(interrupted, "stopped");
  const failed = begin();
  const prior = sources.navigation(failed, site.id, entry)!;
  sources.saveNavigation(failed, site.id, entry, {
    ...prior,
    savedAt: "2026-12-11T00:00:00Z",
    outcome: { complete: false, pagesRead: 0, notes: ["Connection reset."] },
  });
  sources.put(failed, row(site.id, "failed"));
  sources.settle(failed, site.id, "Connection reset.");
  store.searches.finish(failed, "failed");
  const refresh = begin();
  expect(sources.navigation(refresh, site.id, entry)?.priorCoverage).toEqual(
    prior.priorCoverage,
  );
  expect(sources.navigation(refresh, site.id, entry)).toMatchObject({
    priorCoverage: {
      currentUrl: entry + "?next",
      collected: 3,
      pagesRead: 1,
      notes: ["Feed interrupted."],
    },
    deferredWork: [{ cursor: "first" }],
  });
  partial(refresh, "second");
  const thorough = begin(true);
  expect(sources.navigation(thorough, site.id, entry)).toMatchObject({
    currentUrl: entry + "?next",
    collected: 3,
    stepCount: 4,
    deferredWork: [{ cursor: "second" }],
  });
  expect(sources.pageLog(thorough, site.id).restored).toBe(1);
  expect(sources.navigation(refresh, site.id, entry)).toBeNull();
});
