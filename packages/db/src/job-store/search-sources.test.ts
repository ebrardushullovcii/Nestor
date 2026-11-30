import {
  JobDiscoveryTargetSchema,
  JobSearchSettingsSchema,
  type JobSearchSourceRow,
  type ListingCard,
} from "@nestor/contracts";
import { afterEach, expect, test } from "vitest";
import { openJobStore } from "./job-store";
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
