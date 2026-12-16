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

it("does not fetch whole boards or the listing itself, records 404 availability on external destinations, and keeps the mirror on failure", async () => {
  const direct = "https://boards.greenhouse.io/sample/jobs/123";
  const jobs = [
    listing("https://board.test/jobs/1", "https://jobs.ashbyhq.com/sample/123"),
    listing("https://board.test/jobs/2", "https://employer.test/careers/2"),
    listing(direct, direct),
    listing("https://board.test/jobs/3", direct),
  ];
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url) =>
    Promise.reject(new DiscoveryPageReadError(404, url)),
  );
  const result = await followBoardApplyLinks(
    { jobs, failures: [] },
    readPage,
    undefined,
  );
  // The listing itself is never re-fetched.
  expect(result.jobs[2]).toEqual(jobs[2]);
  // Non-API and board_list destinations fetch only their single posting URL
  // (never whole boards) and attach http_not_found availability evidence.
  expect(result.jobs[0]).toMatchObject({
    ...jobs[0],
    facts: {
      fullListingRead: true,
      atsAvailabilityEvidence: {
        provider: "ashby",
        requestedUrl: "https://jobs.ashbyhq.com/sample/123",
        reason: "http_not_found",
        status: 404,
      },
    },
  });
  expect(result.jobs[1]).toMatchObject({
    ...jobs[1],
    facts: {
      fullListingRead: true,
      atsAvailabilityEvidence: {
        provider: "employer_page",
        requestedUrl: "https://employer.test/careers/2",
        reason: "http_not_found",
        status: 404,
      },
    },
  });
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
  expect(readPage.mock.calls.map(([url]) => url).sort()).toEqual(
    [
      "https://boards-api.greenhouse.io/v1/boards/sample/jobs/123",
      "https://employer.test/careers/2",
      "https://jobs.ashbyhq.com/sample/123",
    ].sort(),
  );
  // Never fetches Ashby's full board-list API.
  expect(
    readPage.mock.calls.some(([url]) => url.includes("api.ashbyhq.com")),
  ).toBe(false);
});

it("stores the employer page a board's own apply link redirects to, following each link once", async () => {
  const landings: Record<string, string> = {
    "https://www.nomads.test/job/go/2033454/":
      "https://jobs.ashby.test/n8n/896c58a8",
    "https://www.nomads.test/job/go/1950011/":
      "https://www.nomads.test/remote-development-jobs",
  };
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url, options) => {
    if (url.startsWith("https://www.nomads.test/")) {
      expect(options.landingOnly).toBe(true);
      const finalUrl = landings[url];
      return finalUrl
        ? Promise.resolve({ html: "", finalUrl })
        : Promise.reject(new DiscoveryPageReadError(403));
    }
    return Promise.reject(new DiscoveryPageReadError(403, url));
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
  // 3 distinct board redirect lookups + 2 deduplicated external employer HTML probes.
  expect(
    readPage.mock.calls.filter(([, options]) => options.landingOnly).length,
  ).toBe(3);
  expect(readPage).toHaveBeenCalledTimes(5);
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

it("reads non-API custom employer HTML 200 with hidden travel/location requirement and JSON-LD metadata for Fit", async () => {
  const employerUrl = "https://careers.evri.test/jobs/senior-engineer-42";
  const employerHtml = `<!doctype html>
    <html>
      <head>
        <title>Senior Software Engineer - Evri</title>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "title": "Senior Software Engineer",
            "hiringOrganization": { "@type": "Organization", "name": "Evri" },
            "datePosted": "2026-12-01",
            "validThrough": "2027-01-31",
            "jobLocationType": "TELECOMMUTE",
            "jobLocation": {
              "@type": "Place",
              "address": {
                "addressLocality": "Morley",
                "addressRegion": "West Yorkshire",
                "addressCountry": "GB"
              }
            },
            "applicantLocationRequirements": {
              "@type": "Country",
              "name": "United Kingdom"
            },
            "description": "<p>Build distributed delivery tracking APIs in TypeScript.</p>"
          }
        </script>
      </head>
      <body>
        <nav><a href="/">Home</a><a href="/careers">Careers</a></nav>
        <main>
          <header>
            <h1>Senior Software Engineer</h1>
            <p>Remote (UK) — Occasional travel to our Morley, UK office is required.</p>
          </header>
          <article>
            <p>Build distributed delivery tracking APIs in TypeScript and Node.js.</p>
          </article>
        </main>
        <footer>Copyright 2026 Evri</footer>
      </body>
    </html>`;
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url) =>
    Promise.resolve({ finalUrl: url, html: employerHtml }),
  );
  const job = {
    ...listing("https://aggregator.test/jobs/evri-42", employerUrl),
    company: "Evri",
    location: "Remote",
    postedAt: "2026-12-10T00:00:00.000Z",
    description: "Board copy: Remote Senior Software Engineer.",
  };

  const { jobs, closed } = await followBoardApplyLinks(
    { jobs: [job], failures: [] },
    readPage,
    undefined,
  );

  expect(closed).toBeUndefined();
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls[0]?.[0]).toBe(employerUrl);
  expect(readPage.mock.calls[0]?.[1]?.idleTimeoutMs).toBeGreaterThan(0);
  const enriched = jobs[0]!;
  expect(enriched.hiddenReason).toBeUndefined();
  expect(enriched.postedAt).toBe("2026-12-01T00:00:00.000Z");
  expect(enriched.description).toContain("Board copy: Remote Senior Software Engineer.");
  expect(enriched.description).toContain("Linked employer posting (Senior Software Engineer):");
  expect(enriched.description).toContain("Occasional travel to our Morley, UK office is required.");
  expect(enriched.description).not.toContain("Copyright 2026 Evri");
  expect(enriched.facts?.employerPosting).toMatchObject({
    pageUrl: employerUrl,
    title: "Senior Software Engineer",
    company: "Evri",
    workModes: ["remote"],
    postedAt: "2026-12-01T00:00:00.000Z",
    jobLocations: [
      "Morley, West Yorkshire, United Kingdom",
      "Applicant location requirements: United Kingdom",
    ],
    metadata: {
      jobLocationType: "TELECOMMUTE",
      validThrough: "2027-01-31T00:00:00.000Z",
      jobLocation: {
        "@type": "Place",
        address: {
          addressLocality: "Morley",
          addressRegion: "West Yorkshire",
          addressCountry: "GB",
        },
      },
      applicantLocationRequirements: {
        "@type": "Country",
        name: "United Kingdom",
      },
    },
  });
  expect(enriched.facts?.sourcePostingDates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceKind: "employer_direct",
        url: employerUrl,
        postedAt: "2026-12-01T00:00:00.000Z",
      }),
      expect.objectContaining({
        sourceKind: "board",
        url: job.url,
        postedAt: "2026-12-10T00:00:00.000Z",
      }),
    ]),
  );
});

it("attaches http_not_found availability evidence for non-API employer HTML 404/410 and off-site redirect 404 without auto-closing", async () => {
  const url404 = "https://acme.breezy.test/p/closed-404";
  const url410 = "https://acme.recruitee.test/o/gone-410";
  const boardGo404 = "https://board.test/go/evri-dead";
  const landed404 = "https://careers.evri.test/jobs/expired-99";
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
    if (url === url404) {
      return Promise.reject(new DiscoveryPageReadError(404, url404));
    }
    if (url === url410) {
      return Promise.reject(new DiscoveryPageReadError(410, url410));
    }
    if (url === boardGo404) {
      return Promise.reject(new DiscoveryPageReadError(404, landed404));
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  const result = await followBoardApplyLinks(
    {
      jobs: [
        listing("https://board.test/jobs/1", url404),
        listing("https://board.test/jobs/2", url410),
        listing("https://board.test/jobs/3", boardGo404),
      ],
      failures: [],
    },
    readPage,
    undefined,
  );

  expect(result.closed).toBeUndefined();
  expect(readPage).toHaveBeenCalledTimes(3);
  expect(result.jobs[0]?.hiddenReason).toBeUndefined();
  expect(result.jobs[0]?.facts?.employerPosting).toBeUndefined();
  expect(result.jobs[0]?.facts?.atsAvailabilityEvidence).toMatchObject({
    provider: "employer_page",
    requestedUrl: url404,
    observedUrl: url404,
    reason: "http_not_found",
    status: 404,
  });
  expect(result.jobs[1]?.facts?.atsAvailabilityEvidence).toMatchObject({
    provider: "employer_page",
    requestedUrl: url410,
    observedUrl: url410,
    reason: "http_not_found",
    status: 410,
  });
  expect(result.jobs[2]?.applyUrl).toBe(landed404);
  expect(result.jobs[2]?.facts?.applyLinkFollowedUrl).toBe(boardGo404);
  expect(result.jobs[2]?.facts?.atsAvailabilityEvidence).toMatchObject({
    provider: "employer_page",
    requestedUrl: landed404,
    observedUrl: landed404,
    reason: "http_not_found",
    status: 404,
  });
});

it("preserves applyLinkRedirectEvidence without clobbering applyUrl when a non-API employer URL redirects to generic /careers or /jobs", async () => {
  const employerUrl = "https://careers.acme.test/jobs/senior-engineer-555";
  const genericCareers = "https://careers.acme.test/careers?ref=aggregator";
  const readPage = vi.fn<ReadDiscoveryPostingPage>(() =>
    Promise.resolve({
      finalUrl: genericCareers,
      html: "<html><body><h1>Careers at Acme</h1><p>Explore all open roles.</p></body></html>",
    }),
  );

  const result = await followBoardApplyLinks(
    {
      jobs: [listing("https://board.test/jobs/555", employerUrl)],
      failures: [],
    },
    readPage,
    undefined,
  );

  expect(result.closed).toBeUndefined();
  expect(result.jobs[0]?.applyUrl).toBe(employerUrl);
  expect(result.jobs[0]?.facts?.employerPosting).toBeUndefined();
  expect(result.jobs[0]?.facts?.atsAvailabilityEvidence).toBeUndefined();
  expect(result.jobs[0]?.facts?.applyLinkRedirectEvidence).toMatchObject({
    requestedUrl: employerUrl,
    landedUrl: genericCareers,
    differentHost: false,
    genericOrNonPosting: true,
  });
});

it("fails gracefully without false closure on 403, Cloudflare challenge, sign-in wall, empty JS shell, and timeout", async () => {
  const url403 = "https://waf.employer.test/jobs/1";
  const urlCloudflare = "https://cf.employer.test/jobs/2";
  const urlTimeout = "https://slow.employer.test/jobs/3";
  const urlShell = "https://spa.employer.test/jobs/4";
  const urlLogin = "https://auth.employer.test/jobs/5";

  const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
    if (url === url403) return Promise.reject(new DiscoveryPageReadError(403, url));
    if (url === urlCloudflare) {
      return Promise.resolve({
        finalUrl: url,
        html: "<html><head><title>Just a moment...</title></head><body><p>Checking your browser before accessing the site.</p></body></html>",
      });
    }
    if (url === urlTimeout) {
      return Promise.reject(new Error("Request timed out after 8000ms"));
    }
    if (url === urlShell) {
      return Promise.resolve({
        finalUrl: url,
        html: '<html><head><title>Careers</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
      });
    }
    if (url === urlLogin) {
      return Promise.resolve({
        finalUrl: url,
        html: '<html><body><h1>Sign in</h1><form><input type="email"/><input type="password"/></form></body></html>',
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  const jobs = [
    listing("https://board.test/jobs/1", url403),
    listing("https://board.test/jobs/2", urlCloudflare),
    listing("https://board.test/jobs/3", urlTimeout),
    listing("https://board.test/jobs/4", urlShell),
    listing("https://board.test/jobs/5", urlLogin),
  ];

  const result = await followBoardApplyLinks(
    { jobs, failures: [] },
    readPage,
    undefined,
  );

  expect(result.closed).toBeUndefined();
  expect(readPage).toHaveBeenCalledTimes(6);
  expect(readPage).toHaveBeenCalledWith(urlShell, expect.objectContaining({ rendered: true }));
  for (const [index, job] of result.jobs.entries()) {
    expect(job.hiddenReason).toBeUndefined();
    expect(job.facts?.employerPosting).toBeUndefined();
    expect(job.facts?.atsAvailabilityEvidence).toBeUndefined();
    expect(job.facts?.applyLinkRedirectEvidence).toBeUndefined();
    expect(job.applyUrl).toBe(jobs[index]?.applyUrl);
  }
});

it("renders a partial mirror’s external posting while skipping hidden, index and mail links", async () => {
  const destination = "https://employer.test/jobs/1";
  const restriction = "Only residents of Poland can work remotely. Travel required.";
  const readPage = vi.fn<ReadDiscoveryPostingPage>((url, options) => {
    return Promise.resolve({
      finalUrl: url,
      html: '<div id="root"></div><script src="/app.js"></script>',
      ...(options.rendered ? { visibleText: restriction } : {}),
    });
  });
  const jobs: FoundJob[] = [
    {
      ...listing("https://board.test/jobs/1", "https://employer.test/jobs/1"),
      alternateUrls: [destination],
      facts: { fullListingRead: false },
    },
    {
      ...listing("https://board.test/jobs/2", "https://employer.test/jobs/2"),
      hiddenReason: "Closed: this vacancy is no longer accepting applications.",
    },
    listing("https://board.test/jobs/3", "https://employer.test/careers"),
    listing("https://board.test/jobs/4", "mailto:jobs@employer.test"),
  ];

  const result = await followBoardApplyLinks(
    { jobs, failures: [] },
    readPage,
    undefined,
  );

  expect(readPage.mock.calls.map(([url, options]) => [url, !!options.rendered])).toEqual([
    [destination, false],
    [destination, true],
  ]);
  expect(result.jobs[0]?.description).toContain(restriction);
  expect(result.jobs[0]?.facts?.employerPosting?.pageUrl).toBe(destination);
  expect(result.jobs.slice(1)).toEqual(jobs.slice(1));
});
