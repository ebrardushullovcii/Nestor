import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function makeJob(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Product Manager",
    company: "Linear",
    location: "Remote",
    workModes: ["remote"],
    url: "https://linear.app/careers/11111111-1111-4111-8111-111111111111",
    applyUrl: null,
    sourceId: "direct",
    sourceLabel: "linear.app/careers",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Own core product roadmap.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

describe("cross-domain requisition ID / UUID dedup and protection (Item 5 & Nebius/RD Station)", () => {
  const US_UUID = "11111111-1111-4111-8111-111111111111";
  const EU_UUID = "22222222-2222-4222-8222-222222222222";

  it.each(["ats_first", "direct_first", "interleaved_wrong_region"] as const)(
    "Linear: collapses matching Ashby UUIDs across domains and NEVER merges distinct EU vs US UUIDs (%s)",
    (order) => {
      const store = open();
      const directUs = makeJob({
        url: `https://linear.app/careers/${US_UUID}`,
        location: "North America",
        sourceId: "linear-direct",
        sourceLabel: "linear.app/careers",
      });
      const directEu = makeJob({
        url: `https://linear.app/careers/${EU_UUID}`,
        location: "Europe",
        sourceId: "linear-direct",
        sourceLabel: "linear.app/careers",
      });
      const atsUs = makeJob({
        url: `https://jobs.ashbyhq.com/linear/${US_UUID}`,
        applyUrl: `https://jobs.ashbyhq.com/linear/${US_UUID}/application`,
        location: "North America",
        sourceId: "linear-ashby",
        sourceLabel: "jobs.ashbyhq.com/linear",
        sourceJobId: US_UUID,
        facts: { fullListingRead: true, atsProvider: "ashby" },
      });
      const atsEu = makeJob({
        url: `https://jobs.ashbyhq.com/linear/${EU_UUID}`,
        applyUrl: `https://jobs.ashbyhq.com/linear/${EU_UUID}/application`,
        location: "Europe",
        sourceId: "linear-ashby",
        sourceLabel: "jobs.ashbyhq.com/linear",
        sourceJobId: EU_UUID,
        facts: { fullListingRead: true, atsProvider: "ashby" },
      });

      if (order === "ats_first") {
        store.saveFoundJobs({ searchId: "s1", jobs: [atsUs, atsEu] });
        store.saveFoundJobs({ searchId: "s1", jobs: [directUs, directEu] });
      } else if (order === "direct_first") {
        store.saveFoundJobs({ searchId: "s1", jobs: [directEu, directUs] });
        store.saveFoundJobs({ searchId: "s1", jobs: [atsUs, atsEu] });
      } else {
        // Worst case: ONLY EU direct exists, then US ATS arrives!
        // Must NOT merge US ATS into EU direct!
        store.saveFoundJobs({ searchId: "s1", jobs: [directEu] });
        store.saveFoundJobs({ searchId: "s1", jobs: [atsUs] });
        store.saveFoundJobs({ searchId: "s1", jobs: [directUs, atsEu] });
      }

      store.mergeSamePostings();
      const rows = store.listJobs({ stage: "found" }).rows;
      expect(rows).toHaveLength(2);
      const sightingsByJob = rows.map((row) =>
        store
          .getJob(row.id)!
          .sightings.map((s) => s.url)
          .sort(),
      );
      expect(sightingsByJob).toContainEqual([directUs.url, atsUs.url].sort());
      expect(sightingsByJob).toContainEqual([directEu.url, atsEu.url].sort());
    },
  );

  it.each([false, true])(
    "Vercel: collapses slug-ID career URLs with Greenhouse numeric job IDs and keeps distinct IDs separate (atsFirst=%s)",
    (atsFirst) => {
      const store = open();
      const directA = makeJob({
        title: "Account Executive",
        company: "Vercel",
        location: "Germany",
        url: "https://vercel.com/careers/account-executive-commercial-6231864004",
        sourceId: "vercel-direct",
        sourceLabel: "vercel.com/careers",
      });
      const directB = makeJob({
        title: "Account Executive",
        company: "Vercel",
        location: "London",
        url: "https://vercel.com/careers/account-executive-majors-5999792004",
        sourceId: "vercel-direct",
        sourceLabel: "vercel.com/careers",
      });
      const atsA = makeJob({
        title: "Account Executive",
        company: "Vercel",
        location: "Germany",
        url: "https://job-boards.greenhouse.io/vercel/jobs/6231864004",
        sourceId: "vercel-gh",
        sourceLabel: "job-boards.greenhouse.io/vercel",
        sourceJobId: "6231864004",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });
      const atsB = makeJob({
        title: "Account Executive",
        company: "Vercel",
        location: "London",
        url: "https://job-boards.greenhouse.io/vercel/jobs/5999792004",
        sourceId: "vercel-gh",
        sourceLabel: "job-boards.greenhouse.io/vercel",
        sourceJobId: "5999792004",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });

      const [first, second] = atsFirst
        ? [
            [atsA, atsB],
            [directB, directA],
          ]
        : [
            [directA, directB],
            [atsB, atsA],
          ];
      store.saveFoundJobs({ searchId: "s1", jobs: first });
      store.saveFoundJobs({ searchId: "s1", jobs: second });

      const rows = store.listJobs({ stage: "found" }).rows;
      expect(rows).toHaveLength(2);
      const sightings = rows.map((row) =>
        store
          .getJob(row.id)!
          .sightings.map((s) => s.url)
          .sort(),
      );
      expect(sightings).toContainEqual([directA.url, atsA.url].sort());
      expect(sightings).toContainEqual([directB.url, atsB.url].sort());
    },
  );

  it.each([false, true])(
    "collapses gh_jid query-param career URLs with Greenhouse board URLs across corporate/recruiting company suffixes (atsFirst=%s)",
    (atsFirst) => {
      const store = open();
      const nebiusDirect = makeJob({
        title: "Senior Cloud Engineer",
        company: "Nebius",
        url: "https://careers.nebius.com/?gh_jid=5076472101",
        sourceId: "nebius-direct",
        sourceLabel: "careers.nebius.com",
      });
      const nebiusGh = makeJob({
        title: "Senior Cloud Engineer",
        company: "Nebius Group",
        url: "https://boards.greenhouse.io/nebius/jobs/5076472101",
        sourceId: "nebius-gh",
        sourceLabel: "boards.greenhouse.io/nebius",
        sourceJobId: "5076472101",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });

      const rdDirect = makeJob({
        title: "Data Engineer",
        company: "RD Station",
        url: "https://careers.rdstation.com/?gh_jid=8928911002",
        sourceId: "rd-direct",
        sourceLabel: "careers.rdstation.com",
      });
      const rdGh = makeJob({
        title: "Data Engineer",
        company: "RD Station - Sourcing",
        url: "https://boards.greenhouse.io/rdstation/jobs/8928911002",
        sourceId: "rd-gh",
        sourceLabel: "boards.greenhouse.io/rdstation",
        sourceJobId: "8928911002",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });

      const [first, second] = atsFirst
        ? [
            [nebiusGh, rdGh],
            [nebiusDirect, rdDirect],
          ]
        : [
            [nebiusDirect, rdDirect],
            [nebiusGh, rdGh],
          ];
      store.saveFoundJobs({ searchId: "s1", jobs: first });
      store.saveFoundJobs({ searchId: "s1", jobs: second });
      store.mergeSamePostings();

      const rows = store.listJobs({ stage: "found" }).rows;
      expect(rows).toHaveLength(2);
      const sightings = rows.map((row) =>
        store
          .getJob(row.id)!
          .sightings.map((s) => s.url)
          .sort(),
      );
      expect(sightings).toContainEqual([nebiusDirect.url, nebiusGh.url].sort());
      expect(sightings).toContainEqual([rdDirect.url, rdGh.url].sort());
    },
  );
});

describe("per-source posting dates — employer ATS beats board date (Item 10)", () => {
  it.each([false, true])(
    "prefers employer ATS publication date over board date regardless of ingest order and preserves both labeled dates (atsFirst=%s)",
    (atsFirst) => {
      const store = open();
      const boardJob = makeJob({
        title: "Staff Platform Engineer",
        company: "Acme",
        url: "https://remoteboard.test/jobs/acme-platform-eng",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/7771234004",
        sourceId: "board-1",
        sourceLabel: "RemoteBoard",
        postedAt: "2026-12-10T00:00:00.000Z",
        facts: { fullListingRead: true },
      });
      const atsJob = makeJob({
        title: "Staff Platform Engineer",
        company: "Acme",
        url: "https://boards.greenhouse.io/acme/jobs/7771234004",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/7771234004",
        sourceId: "acme-gh",
        sourceLabel: "boards.greenhouse.io/acme",
        sourceJobId: "7771234004",
        postedAt: "2026-09-15T00:00:00.000Z",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });

      const [first, second] = atsFirst
        ? [atsJob, boardJob]
        : [boardJob, atsJob];
      const one = store.saveFoundJobs({ searchId: "s1", jobs: [first] });
      const two = store.saveFoundJobs({ searchId: "s1", jobs: [second] });
      expect(two.added).toEqual([]);
      const saved = store.getJob(one.added[0]!)!;
      expect(saved.postedAt).toBe("2026-09-15T00:00:00.000Z");
      expect(saved.facts.sourcePostingDates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceKind: "employer_ats",
            postedAt: "2026-09-15T00:00:00.000Z",
          }),
          expect.objectContaining({
            sourceKind: "board",
            postedAt: "2026-12-10T00:00:00.000Z",
          }),
        ]),
      );
    },
  );
});

describe("complete active-only feed lastSeenAt evidence (Item 9)", () => {
  it("records lastSeenAt on sightings and absentFromLatestCompleteRead without auto-closing jobs", () => {
    const store = open();
    const keepJob = makeJob({
      title: "Backend Engineer",
      company: "Acme",
      url: "https://boards.greenhouse.io/acme/jobs/8880001",
      sourceId: "gh-acme",
      sourceLabel: "Greenhouse Acme",
    });
    const goneJob = makeJob({
      title: "Frontend Engineer",
      company: "Acme",
      url: "https://boards.greenhouse.io/acme/jobs/8880002",
      sourceId: "gh-acme",
      sourceLabel: "Greenhouse Acme",
    });
    const {
      added: [keepId, goneId],
    } = store.saveFoundJobs({ searchId: "s1", jobs: [keepJob, goneJob] });

    const t1 = Date.parse("2026-12-10T10:00:00.000Z");
    const r1 = store.recordActiveFeedRead({
      sourceId: "gh-acme",
      liveUrls: [keepJob.url, goneJob.url],
      observedAt: t1,
    });
    expect(r1.seenJobIds.sort()).toEqual([keepId, goneId].sort());
    expect(r1.absentJobIds).toEqual([]);

    const t2 = Date.parse("2026-12-14T10:00:00.000Z");
    const r2 = store.recordActiveFeedRead({
      sourceId: "gh-acme",
      liveUrls: [keepJob.url],
      observedAt: t2,
    });
    expect(r2.seenJobIds).toEqual([keepId]);
    expect(r2.absentJobIds).toEqual([goneId]);

    // ADR 0079: NEVER auto-close in code; pass factual evidence to the model.
    const gone = store.getJob(goneId!)!;
    expect(gone.stage).toBe("found");
    expect(gone.facts.activeFeedEvidence).toEqual({
      sourceId: "gh-acme",
      sourceLabel: "Greenhouse Acme",
      lastSeenAt: "2026-12-10T10:00:00.000Z",
      lastCompleteReadAt: "2026-12-14T10:00:00.000Z",
      absentFromLatestCompleteRead: true,
    });

    const kept = store.getJob(keepId!)!;
    expect(kept.facts.activeFeedEvidence).toEqual({
      sourceId: "gh-acme",
      sourceLabel: "Greenhouse Acme",
      lastSeenAt: "2026-12-14T10:00:00.000Z",
      lastCompleteReadAt: "2026-12-14T10:00:00.000Z",
      absentFromLatestCompleteRead: false,
    });
  });
});
