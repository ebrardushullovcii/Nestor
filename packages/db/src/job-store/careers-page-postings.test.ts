import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { openJobStore, type JobStore } from "./job-store";

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function posting(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Site Reliability Engineer",
    company: "Sample Analytics",
    location: "Remote (US)",
    workModes: ["remote"],
    url: "https://sampleanalytics.test/careers/site-reliability-engineer",
    applyUrl: null,
    sourceId: "careers",
    sourceLabel: "sampleanalytics.test/careers",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Keep the platform up.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

const ats = (id: string, overrides: Partial<FoundJob> = {}) =>
  posting({
    url: `https://jobs.ats.test/SampleAnalytics/${id}`,
    applyUrl: `https://jobs.ats.test/SampleAnalytics/${id}/application`,
    sourceId: "ats",
    sourceLabel: "jobs.ats.test/sampleanalytics",
    sourceJobId: id,
    location: "Remote (US) / United States",
    ...overrides,
  });
const ID = "1464036f-94d5-4dbd-aef8-fe99246a26d4";
const OTHER = "8dc3f33a-b930-4c54-b4c4-3e6bd2ff28d3";

describe("an employer's careers page and its ATS board", () => {
  it.each([false, true])(
    "save one posting both list as one job (ATS first=%s)",
    (atsFirst) => {
      const store = open();
      const careers = posting({});
      const board = ats(ID);
      const [first, second] = atsFirst ? [board, careers] : [careers, board];
      const one = store.saveFoundJobs({ searchId: "s", jobs: [first] });
      const two = store.saveFoundJobs({ searchId: "s", jobs: [second] });
      expect(one.added).toHaveLength(1);
      expect(two.added).toEqual([]);
      expect(two.merged).toEqual(one.added);
      const job = store.getJob(one.added[0]!)!;
      expect(job.sightings.map((s) => s.url).sort()).toEqual(
        [careers.url, board.url].sort(),
      );
    },
  );

  it("keeps two ATS postings of one title apart and the careers page out of both", () => {
    const store = open();
    const saved = store.saveFoundJobs({
      searchId: "s",
      jobs: [ats(ID), ats(OTHER)],
    });
    expect(saved.added).toHaveLength(2);
    const careers = store.saveFoundJobs({ searchId: "s", jobs: [posting({})] });
    // Which of the two the careers page shows is unknown.
    expect(careers.added).toHaveLength(1);
  });

  it("keeps a careers page role apart from another role on the board", () => {
    const store = open();
    store.saveFoundJobs({
      searchId: "s",
      jobs: [ats(OTHER, { title: "AI Research Engineer" })],
    });
    expect(
      store.saveFoundJobs({ searchId: "s", jobs: [posting({})] }).added,
    ).toHaveLength(1);
  });

  it("keeps another employer's careers page with the same title apart", () => {
    const store = open();
    store.saveFoundJobs({ searchId: "s", jobs: [ats(ID)] });
    expect(
      store.saveFoundJobs({
        searchId: "s",
        jobs: [
          posting({
            company: "Other Metrics",
            url: "https://othermetrics.test/careers/site-reliability-engineer",
          }),
        ],
      }).added,
    ).toHaveLength(1);
  });

  it("keeps two careers pages of the employer's own site apart", () => {
    const store = open();
    store.saveFoundJobs({ searchId: "s", jobs: [posting({})] });
    expect(
      store.saveFoundJobs({
        searchId: "s",
        jobs: [
          posting({
            url: "https://sampleanalytics.test/careers/site-reliability-engineer-emea",
            sourceId: "careers-2",
          }),
        ],
      }).added,
    ).toHaveLength(1);
  });
});

it("keeps the employer posting when the other board removes its copy", () => {
  const store = open();
  const board = ats(ID);
  const mirror = posting({});
  const { added } = store.saveFoundJobs({ searchId: "s", jobs: [board, mirror] });
  expect(added).toHaveLength(1);
  const id = added[0]!;
  expect(store.closeFoundUrls([mirror.url])).toBe(0);
  expect(store.getJob(id)).toMatchObject({ stage: "found", url: board.url });
  expect(store.closeFoundUrls([board.url])).toBe(1);
  expect(store.getJob(id)?.stage).toBe("hidden");
});
