import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  type ListingCard,
} from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "../engine";
import { createJobSearchRunner } from "../runner";
import type { JobSearchContext } from "./job-search-runner-contracts";

const stores: ReturnType<typeof openJobStore>[] = [];
const runners: ReturnType<typeof createJobSearchRunner>[] = [];
afterEach(() => {
  for (const runner of runners.splice(0)) runner.suspend();
  for (const store of stores.splice(0)) store.close();
});

// A board that keeps its posting number while the employer retitles the
// posting (/jobs/<number>-<title words>), seen by two searches.
const target = JobDiscoveryTargetSchema.parse({
  id: "board",
  label: "Board",
  startingUrl: "https://board.example.test/jobs",
});
const context: JobSearchContext = {
  profile: CandidateProfileSchema.parse({
    id: "synthetic",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    headline: "Product Engineer",
    summary: null,
    currentLocation: "Remote",
    yearsExperience: 7,
    baseResume: {
      id: "resume",
      fileName: "synthetic.txt",
      uploadedAt: "2026-11-30T00:00:00.000Z",
    },
  }),
  searchPreferences: JobSearchPreferencesSchema.parse({
    targetRoles: ["Product Engineer"],
    locations: ["Remote"],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  }),
  sources: [target],
  sourceInstructionArtifacts: [],
};

const card = (slug: string, title: string, sourceJobId?: string) =>
  ({
    url: `https://board.example.test/jobs/4420223-${slug}`,
    title,
    text: `${title}\nCapmo\nRemote`,
    cardFingerprint: `fp-${slug}`,
    sourceId: target.id,
    sourceLabel: target.label,
    companyHint: "Capmo",
    ...(sourceJobId ? { sourceJobId } : {}),
  }) satisfies ListingCard;

function setup(cardsBySearch: ListingCard[][]) {
  const store = openJobStore(":memory:");
  stores.push(store);
  let search = 0;
  const screened: string[] = [];
  const readListings = vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((entry) => ({
        title: entry.title,
        company: "Capmo",
        location: "Remote",
        workModes: ["remote"],
        url: entry.url,
        applyUrl: null,
        sourceId: entry.sourceId,
        sourceLabel: entry.sourceLabel,
        // The detail page reports the board's posting number.
        sourceJobId: "4420223",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `${entry.title}: build construction software.`,
        facts: { fullListingRead: true },
      })),
      failures: [],
    }),
  );
  const runner = createJobSearchRunner({
    store,
    readContext: () => Promise.resolve(context),
    engine: {
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
        Promise.resolve({
          cards: cardsBySearch[search++] ?? [],
          pagesRead: 1,
          complete: true,
          notes: [],
        }),
      ),
      screenCards: vi.fn<JobSearchEngine["screenCards"]>((input) => {
        const known = new Set(input.knownUrls(input.cards.map((c) => c.url)));
        const fresh = input.cards.filter((c) => !known.has(c.url));
        screened.push(...fresh.map((c) => c.url));
        return Promise.resolve({
          related: fresh,
          seen: [],
          skipped: input.cards.length - fresh.length,
        });
      }),
      readListings,
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
        Promise.resolve(
          jobs.map((job) => ({
            id: job.id,
            score: 80,
            summary: "Strong match.",
            reasons: [],
            gaps: [],
          })),
        ),
      ),
    },
  });
  runners.push(runner);
  const run = async () => {
    const started = await runner.start({ depth: "quick" });
    await vi.waitFor(
      () => expect(store.searches.get(started.id)?.finishedAt).not.toBeNull(),
      { timeout: 5_000 },
    );
    await vi.waitFor(() => expect(runner.status().fitRunning).toBeFalsy(), {
      timeout: 5_000,
    });
    return store.searches.get(started.id)!;
  };
  return { store, run, screened, readListings };
}

test("a sent posting at a retitled address is already saved, not screened, read or added again", async () => {
  const { store, run, screened, readListings } = setup([
    [card("senior-product-engineer", "Senior Product Engineer", "4420223")],
    [card("senior-fullstack-engineer", "Senior Fullstack Engineer")],
  ]);
  const first = await run();
  expect(first.added).toBe(1);
  const id = store.listJobs({ stage: "found" }).rows[0]!.id;
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(id);
  screened.length = 0;
  readListings.mockClear();

  const second = await run();
  expect(screened).toEqual([]);
  expect(readListings).not.toHaveBeenCalled();
  expect(second).toMatchObject({ added: 0, alreadySaved: 1 });
  expect(store.sql("SELECT count(*) AS n FROM jobs").get()).toEqual({ n: 1 });
});

test("an unapplied posting at a retitled address is read for its new wording and stays one job", async () => {
  const { store, run, screened, readListings } = setup([
    [card("senior-product-engineer", "Senior Product Engineer", "4420223")],
    [card("senior-fullstack-engineer", "Senior Fullstack Engineer")],
  ]);
  await run();
  screened.length = 0;
  readListings.mockClear();

  const second = await run();
  expect(screened).toHaveLength(1);
  expect(readListings).toHaveBeenCalledTimes(1);
  expect(second).toMatchObject({ added: 0, merged: 1, alreadySaved: 1 });
  const rows = store.listJobs({ stage: "found" }).rows;
  expect(rows).toHaveLength(1);
  expect(store.getJob(rows[0]!.id)!.sightings).toHaveLength(2);
});
