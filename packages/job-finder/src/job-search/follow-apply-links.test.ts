import {
  DiscoveryPageReadError,
  type FoundJob,
  type ReadDiscoveryPostingPage,
} from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { expect, it, vi } from "vitest";
import { followBoardApplyLinks } from "./follow-apply-links";

function listing(url: string, applyUrl: string | null): FoundJob {
  return {
    title: "Senior Product Engineer",
    company: "n8n",
    location: "Europe",
    workModes: ["remote"],
    url,
    applyUrl,
    sourceId: "nomads",
    sourceLabel: "Nomads",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build the workflow editor.",
    facts: { fullListingRead: true },
  };
}

it("keeps linked employer evidence beside the mirror for direct and redirected links in the same batch", async () => {
  const apply = "https://boards.greenhouse.io/sample/jobs/123";
  const redirect = "https://board.test/go/123";
  const api = "https://boards-api.greenhouse.io/v1/boards/sample/jobs/123";
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
    if (url === redirect) return Promise.resolve({ finalUrl: apply, html: "" });
    return Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        title: "Product Engineer",
        company_name: "Example",
        location: { name: "Portugal" },
        first_published: "2026-12-03T12:00:00+01:00",
        updated_at: "2026-12-09T12:00:00Z",
        offices: [{ name: "Lisbon" }],
        content: "<p>Must live in the hiring country.</p>",
      }),
    });
  });
  const direct = listing("https://board.test/jobs/123", apply);
  direct.facts = { fullListingRead: true, listingCardText: "Remote in Europe" };
  direct.postedAt = "2026-12-04T11:00:00.000Z";
  const { jobs } = await followBoardApplyLinks(
    {
      jobs: [direct, listing("https://board.test/jobs/copy", redirect)],
      failures: [],
    },
    readPage,
    undefined,
  );
  expect(readPage.mock.calls.map(([url]) => url).sort()).toEqual(
    [api, redirect].sort(),
  );
  expect(jobs[0]?.postedAt).toBe("2026-12-03T11:00:00.000Z");
  expect(jobs[0]?.facts?.sourcePostingDates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceKind: "employer_ats",
        postedAt: "2026-12-03T11:00:00.000Z",
      }),
      expect.objectContaining({
        sourceKind: "board",
        postedAt: direct.postedAt,
      }),
    ]),
  );
  expect(jobs[1]?.postedAt).toBe("2026-12-03T11:00:00.000Z");
  expect(jobs[0]?.facts?.listingCardText).toContain("Remote in Europe");
  expect(jobs[1]?.facts?.applyLinkFollowedUrl).toBe(redirect);
  for (const job of jobs) {
    expect(job).toMatchObject({
      location: "Europe",
      applyUrl: apply,
      title: direct.title,
    });
    expect(job.description).toContain(direct.description);
    expect(job.description).toContain("Must live in the hiring country.");
    expect(job.facts?.listingCardText ?? "").not.toContain("Portugal");
    expect(job.facts?.employerPosting).toMatchObject({
      pageUrl: api,
      postedAt: "2026-12-03T11:00:00.000Z",
      title: "Product Engineer",
      jobLocations: ["Portugal"],
      metadata: { offices: [{ name: "Lisbon" }] },
    });
    expect(job.hiddenReason).toBeUndefined();
  }
});

it.each([false, true])(
  "recognizes the employer's published URL across mirrors and feeds in either order (mirror first %s)",
  async (mirrorFirst) => {
    const store = openJobStore(":memory:");
    try {
      const read: ReadDiscoveryPostingPage = (url) => {
        const id = url.split("/").at(-1);
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            id,
            title: "Product Engineer",
            content: "<p>Build the workflow editor.</p>",
            absolute_url:
              id === "121"
                ? "https://careers.test/?opening=121"
                : "https://careers.test/roles/122",
          }),
        });
      };
      const feed = [
        "https://careers.test/?opening=121",
        "https://careers.test/roles/122",
      ].map((url, i) => ({
        ...listing(url, null),
        company: "Example",
        sourceId: "employer",
        sourceJobId: String(121 + i),
      }));
      const { jobs: mirrors } = await followBoardApplyLinks(
        {
          jobs: feed.map(({ sourceJobId }) => ({
            ...listing(
              `https://mirror.test/jobs/${sourceJobId}`,
              `https://boards.greenhouse.io/sample/jobs/${sourceJobId}`,
            ),
            alternateUrls: [`https://mirror.test/old/${sourceJobId}`],
            sourceJobId,
            company: "Example Group",
            location: "Lisbon",
          })),
          failures: [],
        },
        read,
        undefined,
      );
      const save = (jobs: FoundJob[]) =>
        store.saveFoundJobs({ searchId: "search", jobs }).ids;
      const ids = save(mirrorFirst ? mirrors : feed);
      expect(new Set(ids).size).toBe(2);
      expect(save(mirrorFirst ? feed : mirrors)).toEqual(ids);
      store.mergeSamePostings();
      expect(save(mirrors)).toEqual(ids);
      expect(save(feed)).toEqual(ids);
      expect(mirrors[0]?.alternateUrls).toContain(
        "https://mirror.test/old/121",
      );
    } finally {
      store.close();
    }
  },
);

it("keeps a common hiring portal out of the listing aliases", async () => {
  const job = listing(
    "https://board.test/1",
    "https://boards.greenhouse.io/sample/jobs/123",
  );
  const read: ReadDiscoveryPostingPage = (url) =>
    Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        id: 123,
        absolute_url: "https://jobs.test/1234/apply?board=0123",
        title: "Product Engineer",
        content: "<p>Join us.</p>",
      }),
    });
  const { jobs } = await followBoardApplyLinks(
    { jobs: [job], failures: [] },
    read,
    undefined,
  );
  expect(jobs[0]?.alternateUrls).toBeUndefined();
  expect(jobs[0]?.applyUrl).toBe(job.applyUrl);
});

it("does not promote a company office to a vacancy location", async () => {
  const job = listing(
    "https://board.test/1",
    "https://boards.greenhouse.io/co/jobs/42",
  );
  const readPage: ReadDiscoveryPostingPage = (url) =>
    Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        title: "Product Engineer",
        offices: [{ name: "Berlin" }],
        updated_at: "2026-12-10T12:00:00Z",
        validThrough: "2027-01-01",
        content: "<p>Work remotely across Europe.</p>",
      }),
    });
  const { jobs } = await followBoardApplyLinks(
    { jobs: [job], failures: [] },
    readPage,
    undefined,
  );
  expect(jobs[0]?.postedAt).toBeNull();
  expect(jobs[0]?.facts?.employerPosting?.postedAt).toBeUndefined();
  expect(jobs[0]?.facts?.employerPosting).toMatchObject({
    jobLocations: [],
    metadata: { offices: [{ name: "Berlin" }] },
  });
});

it("does not fetch whole boards, unrelated sites or the listing itself, and keeps the mirror on failure", async () => {
  const direct = "https://boards.greenhouse.io/sample/jobs/123";
  const jobs = [
    listing("https://board.test/jobs/1", "https://jobs.ashbyhq.com/sample/123"),
    listing("https://board.test/jobs/2", "https://employer.test/careers/2"),
    listing(direct, direct),
    listing("https://board.test/jobs/3", direct),
  ];
  const readPage = vi.fn<ReadDiscoveryPostingPage>(() =>
    Promise.reject(new DiscoveryPageReadError(404)),
  );
  const result = await followBoardApplyLinks(
    { jobs, failures: [] },
    readPage,
    undefined,
  );
  expect(result.jobs.slice(0, 3)).toEqual(jobs.slice(0, 3));
  expect(result.jobs[3]).toMatchObject({
    ...jobs[3],
    facts: {
      fullListingRead: true,
      atsAvailabilityEvidence: {
        provider: "greenhouse",
        requestedUrl: direct,
        reason: "http_not_found",
        status: 404,
      },
    },
  });
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls[0]?.[0]).toBe(
    "https://boards-api.greenhouse.io/v1/boards/sample/jobs/123",
  );
});

it("stores the employer page a board's own apply link redirects to, following each link once", async () => {
  const landings: Record<string, string> = {
    "https://www.nomads.test/job/go/2033454/":
      "https://jobs.ashby.test/n8n/896c58a8",
    "https://www.nomads.test/job/go/1950011/":
      "https://www.nomads.test/remote-development-jobs",
  };
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url, options) => {
    expect(options.landingOnly).toBe(true);
    const finalUrl = landings[url];
    return finalUrl
      ? Promise.resolve({ html: "", finalUrl })
      : Promise.reject(new DiscoveryPageReadError(403));
  });
  const jobs = [
    listing(
      "https://www.nomads.test/jobs/n8n-2033454",
      "https://www.nomads.test/job/go/2033454/",
    ),
    // Two listings with one board link make one request.
    listing(
      "https://nomads.test/jobs/n8n-2033454-copy",
      "https://www.nomads.test/job/go/2033454/",
    ),
    listing(
      "https://www.nomads.test/jobs/n8n-1950011",
      "https://www.nomads.test/job/go/1950011/",
    ),
    listing(
      "https://www.nomads.test/jobs/n8n-3000000",
      "https://www.nomads.test/job/go/3000000/",
    ),
    listing(
      "https://www.nomads.test/jobs/n8n-4000000",
      "https://jobs.lever.test/n8n/4000000",
    ),
    listing("https://www.nomads.test/jobs/n8n-5000000", null),
  ];
  const result = await followBoardApplyLinks(
    { jobs, failures: [] },
    readPage,
    undefined,
  );
  expect(readPage).toHaveBeenCalledTimes(3);
  expect(
    result.jobs.map((job) => [job.applyUrl, job.facts?.applyLinkFollowedUrl]),
  ).toEqual([
    [
      "https://jobs.ashby.test/n8n/896c58a8",
      "https://www.nomads.test/job/go/2033454/",
    ],
    [
      "https://jobs.ashby.test/n8n/896c58a8",
      "https://www.nomads.test/job/go/2033454/",
    ],
    // A link that stays on the board is kept, and not followed again.
    [
      "https://www.nomads.test/job/go/1950011/",
      "https://www.nomads.test/job/go/1950011/",
    ],
    // Not answered: the next search follows it again.
    ["https://www.nomads.test/job/go/3000000/", null],
    // Already the employer's form, or no link at all.
    ["https://jobs.lever.test/n8n/4000000", undefined],
    [null, undefined],
  ]);
  expect(result.jobs[0]?.facts?.fullListingRead).toBe(true);
  expect(result.jobs[3]?.facts?.fullListingRead).toBe(true);
});
