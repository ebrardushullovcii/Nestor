import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import type { FoundJob, ListingCard } from "@nestor/contracts";
import {
  lookupKnownPostingsInStore,
  partitionBrowserReadCards,
  postingNumberKnownCards,
} from "./known-postings";

// A board that keeps its posting number while the employer retitles the
// posting: /jobs/<number>-<title words>.
const BOARD = "https://board.example.test/jobs";

const tempDirs: string[] = [];
const stores: JobStore[] = [];
function openStore() {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-posting-numbers-"));
  tempDirs.push(dir);
  const store = openJobStore(path.join(dir, "job-finder.sqlite"));
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  while (tempDirs.length)
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function job(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Senior Product Engineer",
    company: "Capmo",
    location: "Remote",
    workModes: ["remote"],
    url: `${BOARD}/4420223-senior-product-engineer`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: "4420223",
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build construction software.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function card(overrides: Partial<ListingCard>): ListingCard {
  return {
    url: `${BOARD}/4420223-senior-fullstack-engineer`,
    title: "Senior Fullstack Engineer",
    text: "Senior Fullstack Engineer\nCapmo\nRemote",
    cardFingerprint: "fp",
    sourceId: "board",
    sourceLabel: "Board",
    companyHint: "Capmo",
    ...overrides,
  };
}

function savedIds(store: JobStore, jobs: FoundJob[]): number[] {
  return store.saveFoundJobs({ searchId: "earlier", jobs }).ids;
}

/** One sent posting, one unapplied posting, and an unrelated same-title one. */
function seed() {
  const store = openStore();
  const [sent, open, other] = savedIds(store, [
    job({}),
    job({
      title: "Platform Engineer",
      url: `${BOARD}/7000001-platform-engineer`,
      sourceJobId: "7000001",
    }),
    job({
      title: "Senior Fullstack Engineer",
      url: `${BOARD}/5550001-senior-fullstack-engineer`,
      sourceJobId: "5550001",
    }),
  ]);
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(sent!);
  return { store, sent: sent!, open: open!, other: other! };
}

test("a retitled address of a sent posting is already known before it is read", () => {
  const { store, sent } = seed();
  const retitled = card({});

  expect(store.samePostingNumberJobs(retitled)).toEqual([sent]);
  const matches = lookupKnownPostingsInStore(store, [
    { url: retitled.url, sourceId: "board" },
  ]);
  expect(matches.get(0)).toMatchObject({
    status: "applied",
    locked: true,
    matchedBy: "source_job_id",
  });
  const { read, skipped } = partitionBrowserReadCards(store, [retitled]);
  expect(read).toEqual([]);
  expect(skipped).toMatchObject([
    { jobId: sent, status: "applied", reason: "locked_stage_or_application" },
  ]);
  expect(postingNumberKnownCards(store, [retitled]).get(retitled.url)).toEqual({
    jobId: sent,
    foundBy: "earlier",
    locked: true,
  });
});

test("a retitled address of an unapplied posting is known but read again for its new wording", () => {
  const { store, open } = seed();
  const retitled = card({
    url: `${BOARD}/7000001-staff-platform-engineer`,
    title: "Staff Platform Engineer",
  });
  expect(
    lookupKnownPostingsInStore(store, [
      { url: retitled.url, sourceId: "board" },
    ]).get(0),
  ).toMatchObject({ status: "saved", locked: false });
  expect(partitionBrowserReadCards(store, [retitled]).read).toEqual([retitled]);
  expect(postingNumberKnownCards(store, [retitled]).get(retitled.url)).toEqual({
    jobId: open,
    foundBy: "earlier",
    locked: false,
  });
});

test("different numbers, other employers, other boards and a card naming another posting stay new", () => {
  const { store } = seed();
  const cards = [
    // Another posting number with the sent posting's new title.
    card({ url: `${BOARD}/6660001-senior-fullstack-engineer` }),
    // The same number under another employer.
    card({ companyHint: "Other Co" }),
    // The same number on another board path.
    card({ url: "https://other.example.test/jobs/4420223-senior-engineer" }),
    // The card's own posting ID names another posting.
    card({ sourceJobId: "9990001" }),
    // The same address seen by another source.
    card({ sourceId: "other-source" }),
  ];
  const queries = cards.map((item) => ({
    url: item.url,
    sourceId: item.sourceId,
    ...(item.sourceJobId ? { sourceJobId: item.sourceJobId } : {}),
    ...(item.companyHint ? { company: item.companyHint } : {}),
  }));
  expect([...lookupKnownPostingsInStore(store, queries).keys()]).toEqual([]);
  expect(partitionBrowserReadCards(store, cards).read).toEqual(cards);
  expect(postingNumberKnownCards(store, cards).size).toBe(0);
});

test("a corrected address that names the number again rejoins its saved posting", () => {
  const { store, sent } = seed();
  // The board corrected the title back; the address carries the number.
  const corrected = card({
    url: `${BOARD}/4420223-senior-product-engineer-ai`,
    title: "Senior Product Engineer (AI)",
    sourceJobId: "4420223",
  });
  expect(partitionBrowserReadCards(store, [corrected]).skipped).toMatchObject([
    { jobId: sent },
  ]);
  // Saving it adds no new job and keeps the sent one's stage.
  const saved = store.saveFoundJobs({
    searchId: "later",
    jobs: [
      job({
        url: corrected.url,
        title: corrected.title,
        sourceJobId: "4420223",
      }),
    ],
  });
  expect(saved.added).toEqual([]);
  expect(saved.ids).toEqual([sent]);
  expect(store.getJob(sent)!.stage).toBe("applied");
});
