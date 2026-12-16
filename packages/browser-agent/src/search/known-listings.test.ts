import { expect, test, vi } from "vitest";
import type { ApplyFormObservation } from "../apply/types";
import { filterStructuredKnownItemsForExtraction } from "./known-listing-coverage";
import {
  annotateKnownPostingsOnObservation,
  omitKnownListingItems,
  onlyNewJobs,
  postingUrlKey,
  type KnownJobUrlLookupWithDetails,
  type KnownPostingMatch,
  type KnownPostingQuery,
} from "./known-listings";

test.each([
  "1200 | Senior Developer → https://board.example.test/new",
  "Next.js Developer → https://board.example.test/new",
  '[Page target {"clickRef":"a12","data-job-id":"new"}]\nPlatform Engineer',
  "Software Engineer\nOpen the posting",
])("a repeated card on the next page cannot hide %s", async (fresh) => {
  const old = "https://board.example.test/old";
  const result = await filterStructuredKnownItemsForExtraction({
    pageText: `[Page item 1]\nDeveloper → ${old}\n[End page item 1]\n${fresh}`,
    knownKeys: new Set([`url:${old}`]),
    pendingMechanical: new Set(),
    rejectedUrlKeys: new Set(),
  });
  expect(result.pageText).toContain(fresh);
  expect(result.pageText).not.toContain(old);
  expect(result.allStructuredItemsKnown).toBe(false);
});

test("a known link does not consume another target inside the same page item", async () => {
  const url = "https://board.example.test/old";
  const item = `[Page item 1]\nDeveloper → ${url}\n[Page target {"data-job-url":"/new","clickRef":"a9"}]\nStaff Developer\n[End page item 1]`;
  const result = await omitKnownListingItems(item, () =>
    Promise.resolve([url]),
  );
  expect(result.text).toBe(item);
  expect(result.skippedItems).toBe(0);
});

test("a saved result card is omitted before reading while a new card stays whole", async () => {
  const oldUrl = "https://jobs.example.test/opening?id=old";
  const newUrl = "https://jobs.example.test/opening?id=new";
  const lookup = vi.fn(() => Promise.resolve([oldUrl]));
  const result = await omitKnownListingItems(
    [
      "Jobs near Berlin",
      `[Page item 1]\nData Analyst → ${oldUrl}\nKnown employer\n[End page item 1]`,
      `[Page item 2]\nSenior Data Analyst → ${newUrl}\nNew employer\n[End page item 2]`,
      "Next page → https://jobs.example.test/?page=2",
    ].join("\n"),
    lookup,
  );
  expect(lookup).toHaveBeenCalledExactlyOnceWith([oldUrl, newUrl]);
  expect(result.skippedUrls).toEqual([oldUrl]);
  expect(result.text).not.toContain("Known employer");
  expect(result.text).toContain(
    `Senior Data Analyst → ${newUrl}\nNew employer`,
  );
  expect(result.text).toContain("Next page");
});

test("a saved link does not hide a mixed card or unstructured new listing", async () => {
  const text =
    "New Engineer → https://jobs.example.test/new\n[Page item 1]\nKnown → https://jobs.example.test/old\nNew → https://jobs.example.test/new\n[End page item 1]";
  expect(
    (
      await omitKnownListingItems(text, () =>
        Promise.resolve(["https://jobs.example.test/old"]),
      )
    ).text,
  ).toBe(text);
});

test("repeat feed results omit saved URLs without merging different query IDs or path case", async () => {
  const jobs = [
    { canonicalUrl: "https://jobs.example.test/opening?id=old#description" },
    { canonicalUrl: "https://jobs.example.test/opening?id=new" },
    { canonicalUrl: "https://jobs.example.test/Opening?id=old" },
  ];
  expect(
    await onlyNewJobs(jobs, () =>
      Promise.resolve(["https://jobs.example.test/opening?id=old"]),
    ),
  ).toEqual(jobs.slice(1));
  expect(postingUrlKey("https://jobs.example.test/job?b=2&a=1#top")).toBe(
    "https://jobs.example.test/job?a=1&b=2",
  );
});

test("posting identity ignores trailing slashes and tracking while preserving listing parameters and routes", () => {
  const clean = "https://jobs.example.test/Opening?a=1&b=2#/jobs/51";
  expect(
    postingUrlKey(
      "https://jobs.example.test/Opening//?b=2&utm_source=card&a=1&UTM_MEDIUM=link#/jobs/51",
    ),
  ).toBe(clean);
  expect(postingUrlKey("https://jobs.example.test/?utm_source=card")).toBe(
    "https://jobs.example.test/",
  );
  for (const distinct of [
    clean.replace("b=2", "b=3"),
    clean.replace("/Opening", "/opening"),
    clean.replace("#/jobs/51", "#/jobs/52"),
    clean.replace("#/jobs/51", "#!jobs/51"),
  ]) {
    expect(postingUrlKey(distinct)).toBe(distinct);
  }
});

test.each(["#/jobs/", "#/vacancies/", "#!vacancy/"])(
  "keeps a new %s hash route when another route is already saved",
  async (route) => {
    const oldUrl = `https://jobs.example.test/${route}51`;
    const newUrl = `https://jobs.example.test/${route}52`;
    const jobs = [{ canonicalUrl: oldUrl }, { canonicalUrl: newUrl }];
    const lookup = () => Promise.resolve([oldUrl]);
    expect(await onlyNewJobs(jobs, lookup)).toEqual([jobs[1]]);
    const newItem = `[Page item 2]\nNew vacancy → ${newUrl}\n[End page item 2]`;
    const result = await omitKnownListingItems(
      `[Page item 1]\nSaved vacancy → ${oldUrl}\n[End page item 1]\n${newItem}`,
      lookup,
    );
    expect(result.skippedUrls).toEqual([oldUrl]);
    expect(result.text.trim()).toBe(newItem);
  },
);

test("omitKnownListingItems matches [data-job-url: ...] items and returns exact card counts", async () => {
  const knownUrl = "https://board.example.test/vacancy/7422";
  const newUrl = "https://board.example.test/vacancy/9001";
  const pageText = [
    `[Page item 1]\nFull-Stack Engineer\n[data-job-url: ${knownUrl}]\n[End page item 1]`,
    `[Page item 2]\nStaff Platform Engineer\n[data-job-url: ${newUrl}]\n[End page item 2]`,
  ].join("\n");
  const result = await omitKnownListingItems(pageText, () =>
    Promise.resolve([knownUrl]),
  );
  expect(result.totalItems).toBe(2);
  expect(result.skippedItems).toBe(1);
  expect(result.remainingItems).toBe(1);
  expect(result.skippedUrls).toEqual([knownUrl]);
  expect(result.text).not.toContain("7422");
  expect(result.text).toContain("Staff Platform Engineer");
});

test("annotateKnownPostingsOnObservation annotates cards and links by URL, sourceJobId, and card lines with exact coverage counts", async () => {
  const appliedUrl = "https://board.example.test/job/7422";
  const shortlistedUrl = "https://board.example.test/job/7423";
  const incompleteUrl = "https://board.example.test/job/7424";
  const newUrl = "https://board.example.test/job/9999";
  const observation: ApplyFormObservation = {
    url: "https://board.example.test/jobs?page=1",
    title: "Open Jobs",
    headings: [{ level: 1, text: "Open Jobs" }],
    bodyTextExcerpt: [
      `[Page item 1]\nBackend Engineer → ${appliedUrl}\nAcme\n[End page item 1]`,
      `[Page item 2]\nFrontend Engineer → ${shortlistedUrl}\nBeta\n[End page item 2]`,
      `[Page item 3]\nMobile Engineer\n[data-job-id: ext-55]\nGamma\n[End page item 3]`,
      `[Page item 4]\nQA Engineer\nDelta\n[End page item 4]`,
      `[Page item 5]\nLegacy Role → ${incompleteUrl}\nEpsilon\n[End page item 5]`,
      `[Page item 6]\nStaff Systems Engineer → ${newUrl}\nZeta\n[End page item 6]`,
    ].join("\n"),
    links: [
      {
        ref: "l0",
        label: "Backend Engineer",
        href: appliedUrl,
        origin: "https://board.example.test",
        destination: "page",
        opensNewWindow: false,
        visible: true,
        topOffset: 40,
      },
      {
        ref: "l1",
        label: "Frontend Engineer",
        href: shortlistedUrl,
        origin: "https://board.example.test",
        destination: "page",
        opensNewWindow: false,
        visible: true,
        topOffset: 80,
      },
      {
        ref: "l2",
        label: "Legacy Role",
        href: incompleteUrl,
        origin: "https://board.example.test",
        destination: "page",
        opensNewWindow: false,
        visible: true,
        topOffset: 120,
      },
      {
        ref: "l3",
        label: "Staff Systems Engineer",
        href: newUrl,
        origin: "https://board.example.test",
        destination: "page",
        opensNewWindow: false,
        visible: true,
        topOffset: 160,
      },
    ],
    controls: [],
    actions: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    blocker: null,
    observedAt: "2026-12-09T10:00:00.000Z",
    signature: "sig-1",
    origin: "https://board.example.test",
    step: { label: null, index: null, total: null },
  };

  const lookup: KnownJobUrlLookupWithDetails = Object.assign(
    (urls: readonly string[]) =>
      Promise.resolve(
        urls.filter((u) => u === appliedUrl || u === shortlistedUrl),
      ),
    {
      lookupKnownPostings: (queries: readonly KnownPostingQuery[]) => {
        const map = new Map<number, KnownPostingMatch>();
        queries.forEach((query, index) => {
          if (query.url === appliedUrl) {
            map.set(index, {
              status: "applied",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          } else if (query.url === shortlistedUrl) {
            map.set(index, {
              status: "shortlisted",
              locked: true,
              matchedBy: "url",
              complete: true,
            });
          } else if (query.sourceJobId === "ext-55") {
            map.set(index, {
              status: "hidden",
              locked: true,
              matchedBy: "source_job_id",
              complete: true,
            });
          } else if (
            query.cardLines?.some((line) => line.includes("QA Engineer"))
          ) {
            map.set(index, {
              status: "saved",
              locked: false,
              matchedBy: "company_title",
              complete: true,
            });
          } else if (query.url === incompleteUrl) {
            map.set(index, {
              status: "saved",
              locked: false,
              matchedBy: "url",
              complete: false,
            });
          }
        });
        return Promise.resolve(map);
      },
    },
  );

  const annotated = await annotateKnownPostingsOnObservation(
    observation,
    lookup,
    new Set(),
    "board-1",
  );

  expect(annotated.counts).toEqual({
    totalCards: 6,
    newCards: 2,
    alreadyKnown: 4,
    applied: 1,
    shortlisted: 1,
    resume: 0,
    hidden: 1,
    saved: 1,
    sameRoleHints: 1,
  });
  expect(annotated.summaryLine).toBe(
    "Known-posting coverage on this view: 2 new, 4 already known (1 already applied, 1 already shortlisted, 1 already saved, 1 already hidden); 1 possible same-role match.",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain(
    "[Page item 1] [already applied]",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain(
    "[Page item 2] [already shortlisted]",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain(
    "[Page item 3] [already hidden]",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain(
    "[Page item 4] [already saved — same role]",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain(
    "[Page item 5] [already saved — incomplete]",
  );
  expect(annotated.observation.bodyTextExcerpt).toContain("[Page item 6]\n");
  expect(
    (annotated.observation.links[0] as { knownStatus?: string }).knownStatus,
  ).toBe("already applied");
  expect(
    (annotated.observation.links[3] as { knownStatus?: string }).knownStatus,
  ).toBeUndefined();

  const mixed = await annotateKnownPostingsOnObservation(
    {
      ...observation,
      bodyTextExcerpt: [
        `[Page item 1]\nBackend Engineer → ${appliedUrl}\nStaff Engineer → ${newUrl}\n[End page item 1]`,
        `[Page item 2]\nBackend Engineer → ${appliedUrl}\n[Page target {"clickRef":"a12"}]\nStaff Developer\n[End page item 2]`,
      ].join("\n"),
    },
    lookup,
  );
  expect(mixed.observation.bodyTextExcerpt).not.toContain("[already applied]");
  expect(mixed.counts.newCards).toBe(2);
  expect(mixed.linkStatuses.get(appliedUrl)?.status).toBe("applied");
});
