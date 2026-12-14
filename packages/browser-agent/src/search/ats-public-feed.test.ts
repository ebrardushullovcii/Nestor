import { expect, test, vi } from "vitest";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { collectSource, readListings } from "./listing-engine";
import { collectAtsFeed, readAtsListing } from "./ats-public-feed";
const client = {
  chatWithTools: vi.fn(() => Promise.reject(new Error("No model needed"))),
};

test("public paginated directory streams all cards; only a plausible card reads its full body once", async () => {
  const source = {
    id: "1",
    label: "Synthetic careers",
    url: "https://synthetic.wd1.myworkdayjobs.com/en-US/Careers",
  };
  const chunks: number[] = [];
  const readPage = vi.fn(
    (url: string, options: { jsonQuery?: Record<string, unknown> }) => {
      if (url.endsWith("/jobs")) {
        const offset = Number(options.jsonQuery?.offset);
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            total: 21,
            jobPostings: Array.from({ length: offset ? 1 : 20 }, (_, i) => ({
              title: "Data Analyst " + (offset + i),
              externalPath: "/job/Berlin/Analyst_" + (offset + i),
              locationsText: "Berlin",
              bulletFields: ["REQ" + (offset + i)],
            })),
          }),
        });
      }
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          jobPostingInfo: {
            title: "Data Analyst 0",
            jobReqId: "REQ0",
            jobDescription:
              "<p>Full requirements: SQL, Python and stakeholder reporting.</p>",
            location: "Berlin",
            timeType: "Full time",
            canApply: true,
            posted: true,
          },
          hiringOrganization: { name: "Synthetic Employer" },
        }),
      });
    },
  );
  const inventory = await collectSource({
    source,
    readPage,
    onPage: (cards) => {
      chunks.push(cards.length);
    },
  });
  expect(inventory).toMatchObject({
    complete: true,
    pagesRead: 2,
    provider: "workday",
  });
  expect(inventory.cards).toHaveLength(21);
  expect(chunks).toEqual([20, 1]);
  const read = await readListings({
    cards: inventory.cards.slice(0, 1),
    readPage,
    client,
  });
  expect(read.failures).toEqual([]);
  expect(read.jobs).toHaveLength(1);
  expect(read.jobs[0]).toMatchObject({
    company: "Synthetic Employer",
    sourceJobId: "REQ0",
  });
  expect(read.jobs[0].description).toContain("Full requirements: SQL, Python");
  expect(client.chatWithTools).not.toHaveBeenCalled();
  expect(readPage).toHaveBeenCalledTimes(3);
});

test("public widget merges locations by vacancy and supplies full requirements without rendering", async () => {
  const source = {
    id: "2",
    label: "Synthetic studio",
    url: "https://apply.workable.com/synthetic",
  };
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: JSON.stringify(
        url.includes("/widget/")
          ? {
              name: "Synthetic Studio",
              jobs: ["Germany", "United Kingdom"].map((country) => ({
                title: "Data Analyst",
                shortcode: "ABC",
                url: "https://apply.workable.com/j/ABC",
                country,
                employment_type: "Full-time",
                telecommuting: true,
              })),
            }
          : {
              title: "Data Analyst",
              description: "<p>Build reports.</p>",
              requirements: "<p>Complete requirement: SQL and Python.</p>",
              benefits: "<p>Flexible hours.</p>",
              locations: [
                { country: "Germany" },
                { country: "United Kingdom" },
              ],
              remote: true,
              type: "full",
              state: "published",
            },
      ),
    }),
  );
  const inventory = await collectSource({ source, readPage });
  expect(inventory.cards).toHaveLength(1);
  expect(inventory.complete).toBe(false);
  expect(inventory.requiresBrowser).toBe(true);
  // The paginated list answered without listings, so the widget was read.
  expect(inventory.notes[0]).toBe(
    "The provider's paginated job list https://apply.workable.com/api/v3/accounts/synthetic/jobs could not be read (The public provider feed did not return its listings); its unpaginated list https://apply.workable.com/api/v1/widget/accounts/synthetic was read instead.",
  );
  expect(inventory.notes.join(" ")).toContain("did not report a total");
  expect(inventory.cards[0].locationHint).toContain("Germany");
  expect(inventory.cards[0].locationHint).toContain("United Kingdom");
  const read = await readListings({ cards: inventory.cards, readPage, client });
  expect(read.jobs).toHaveLength(1);
  expect(read.jobs[0]).toMatchObject({
    company: "Synthetic Studio",
    workModes: ["remote"],
  });
  expect(read.jobs[0].description).toContain(
    "Complete requirement: SQL and Python",
  );
  expect(read.jobs[0].description).toContain("Flexible hours");
  expect(readPage).toHaveBeenCalledTimes(3);
});

test("Workable's paginated list reads every vacancy once with all its locations and proves coverage", async () => {
  // Live 2026-12-14: Runware's widget repeated 28 vacancies across 48
  // location rows with no total; the paginated list reports 28 and pages by token.
  const source = {
    id: "wk",
    label: "Synthetic studio",
    url: "https://apply.workable.com/synthetic",
  };
  const pages: Record<string, unknown> = {
    "": {
      total: 3,
      nextPage: "t2",
      results: [
        {
          shortcode: "AAA",
          title: "Data Analyst",
          type: "full",
          workplace: "remote",
          department: ["Data"],
          published: "2026-12-10T00:00:00.000Z",
          locations: [
            { city: "Berlin", region: "Berlin", country: "Germany" },
            { city: "London", country: "United Kingdom" },
          ],
        },
        {
          shortcode: "BBB",
          title: "Platform Engineer",
          type: "contract",
          workplace: "hybrid",
          locations: [{ country: "Spain" }],
        },
      ],
    },
    t2: {
      total: 3,
      results: [
        {
          shortcode: "CCC",
          title: "Designer",
          workplace: "on_site",
          location: { city: "Paris", country: "France" },
        },
      ],
    },
  };
  const readPage = vi.fn(
    (url: string, options: { jsonQuery?: Record<string, unknown> }) => {
      if (url.endsWith("/api/v1/accounts/synthetic"))
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({ name: "Synthetic Studio" }),
        });
      expect(url).toBe(
        "https://apply.workable.com/api/v3/accounts/synthetic/jobs",
      );
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify(
          pages[
            typeof options.jsonQuery?.token === "string"
              ? options.jsonQuery.token
              : ""
          ],
        ),
      });
    },
  );
  const inventory = await collectSource({ source, readPage });
  expect(inventory).toMatchObject({
    provider: "workable",
    complete: true,
    requiresBrowser: false,
    pagesRead: 3,
  });
  expect(readPage.mock.calls.map(([, options]) => options.jsonQuery)).toEqual([
    {},
    undefined,
    { token: "t2" },
  ]);
  expect(inventory.cards).toEqual([
    expect.objectContaining({
      url: "https://apply.workable.com/synthetic/j/AAA",
      title: "Data Analyst",
      companyHint: "Synthetic Studio",
      sourceJobId: "AAA",
      locationHint: "Berlin, Germany; London, United Kingdom",
      text: "Data Analyst\nBerlin, Germany; London, United Kingdom\nFull-time\nRemote\nData",
      postedAt: "2026-12-10T00:00:00.000Z",
    }),
    expect.objectContaining({
      title: "Platform Engineer",
      text: "Platform Engineer\nSpain\nContract\nHybrid",
    }),
    expect.objectContaining({
      title: "Designer",
      locationHint: "Paris, France",
    }),
  ]);
  expect(inventory.notes).toEqual([
    "3 distinct listings collected from 3 public provider pages; 3 reported by the site; all reported listings covered.",
  ]);
});

test("a Workable list that stops paging before its total stays incomplete", async () => {
  const inventory = await collectAtsFeed({
    source: {
      id: "wk",
      label: "S",
      url: "https://apply.workable.com/synthetic",
    },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify(
          url.includes("/v1/accounts/")
            ? { name: "S" }
            : {
                total: 2,
                results: [{ shortcode: "AAA", title: "Analyst" }],
              },
        ),
      }),
  });
  expect(inventory?.complete).toBe(false);
  expect(inventory?.notes.join(" ")).toContain(
    "The provider offered no further page after 1 of 2 reported listings.",
  );
});

test("a provider page that fails after the first keeps every listing already read and asks for another try", async () => {
  const inventory = await collectAtsFeed({
    source: {
      id: "bounded",
      label: "Synthetic",
      url: "https://synthetic.wd1.myworkdayjobs.com/Careers",
    },
    readPage: (url, options) =>
      Number(options.jsonQuery?.offset) > 0
        ? Promise.reject(
            new DiscoveryPageReadError(429, url, { rateLimited: true }),
          )
        : Promise.resolve({
            finalUrl: url,
            html: JSON.stringify({
              total: 4,
              jobPostings: [
                { title: "Engineer a", externalPath: "/job/Engineer_a" },
                { title: "Engineer b", externalPath: "/job/Engineer_b" },
              ],
            }),
          }),
  });
  expect(inventory?.cards).toHaveLength(2);
  expect(inventory).toMatchObject({ complete: false, cutShort: true });
  expect(inventory?.notes.join(" ")).toContain(
    "Provider page 2 could not be read (HTTP 429: the site asked us to slow down); the listings from the 1 page already read are kept.",
  );
});

test("a provider total larger than its repeated page remains incomplete", async () => {
  const source = {
    id: "3",
    label: "Careers",
    url: "https://synthetic.wd1.myworkdayjobs.com/Careers",
  };
  const readPage = (url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        total: 198,
        jobPostings: [{ title: "Analyst", externalPath: "/job/Analyst_1" }],
      }),
    });
  const inventory = await collectSource({ source, readPage });
  expect(inventory.complete).toBe(false);
  expect(inventory.requiresBrowser).toBe(true);
  expect(inventory.cards).toHaveLength(1);
});

test.each([
  [
    "https://synthetic.wd1.myworkdayjobs.com/Careers",
    { total: 0, jobPostings: [] },
  ],
  [
    "https://apply.workable.com/synthetic",
    { name: "Synthetic Studio", jobs: [] },
  ],
])(
  "a zero-read provider feed does not claim complete coverage: %s",
  async (url, payload) => {
    const inventory = await collectSource({
      source: { id: "empty", label: "Empty board", url },
      readPage: (url) =>
        Promise.resolve({ finalUrl: url, html: JSON.stringify(payload) }),
    });
    expect(inventory.cards).toEqual([]);
    expect(inventory.complete).toBe(false);
    expect(inventory.notes.join(" ")).toContain("coverage incomplete");
  },
);

const workday = {
  id: "bounded",
  label: "Synthetic",
  url: "https://synthetic.wd1.myworkdayjobs.com/Careers",
};
test("a feed continues beyond the former page cap without dropping listings", async () => {
  const readPage = vi.fn(
    (url: string, options: { jsonQuery?: Record<string, unknown> }) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          total: 260,
          jobPostings: [
            {
              title: "Engineer",
              externalPath:
                "/job/Engineer_" + String(options.jsonQuery?.offset),
            },
          ],
        }),
      }),
  );
  const result = await collectAtsFeed({ source: workday, readPage });
  expect(readPage).toHaveBeenCalledTimes(260);
  expect(result).toMatchObject({
    pagesRead: 260,
    complete: true,
    requiresBrowser: false,
  });
  expect(result?.cards).toHaveLength(260);
});

// Workday reports its total on the first page only; later pages say 0.
const workdayPages =
  (pages: Array<{ total: number; ids: readonly string[] }>) =>
  (url: string, options: { jsonQuery?: Record<string, unknown> }) => {
    const index = Number(options.jsonQuery?.offset ?? 0) / 2;
    const page = pages[index] ?? { total: 0, ids: [] };
    return Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        total: page.total,
        jobPostings: page.ids.map((id) => ({
          title: "Engineer " + id,
          externalPath: "/job/Engineer_" + id,
        })),
      }),
    });
  };

test("a later Workday page answering total 0 does not restate the first page total", async () => {
  // Recorded Genesys corpus: 197 on page one, 0 on nine non-empty later pages.
  const result = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 5, ids: ["a", "b"] },
      { total: 0, ids: ["c", "d"] },
      { total: 0, ids: ["e"] },
    ]),
  });
  expect(result?.cards).toHaveLength(5);
  expect(result?.complete).toBe(true);
  expect(result?.notes.join(" ")).toContain(
    "5 distinct listings collected from 3 public provider pages; 5 reported by the site; all reported listings covered.",
  );
  expect(result?.notes.join(" ")).not.toContain("total");
});

test("a real Workday total change during pagination stays visible and incomplete", async () => {
  const shrank = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 3, ids: ["a", "b"] },
      { total: 2, ids: ["c"] },
    ]),
  });
  expect(shrank?.cards).toHaveLength(3);
  expect(shrank?.complete).toBe(false);
  expect(shrank?.notes.join(" ")).toContain("total shrank during pagination (3, then 2)");
  const grew = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 3, ids: ["a", "b"] },
      { total: 4, ids: ["c", "d"] },
    ]),
  });
  expect(grew?.cards).toHaveLength(4);
  expect(grew?.complete).toBe(false);
  expect(grew?.notes.join(" ")).toContain("total grew during pagination (3, then 4)");
});

test("missing and repeated Workday rows keep coverage incomplete and visible", async () => {
  // A later page repeated an earlier listing: one reported listing never arrived.
  const result = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 4, ids: ["a", "b"] },
      { total: 0, ids: ["b", "c"] },
    ]),
  });
  expect(result?.cards.map((card) => card.title)).toEqual([
    "Engineer a",
    "Engineer b",
    "Engineer c",
  ]);
  expect(result?.complete).toBe(false);
  expect(result?.notes.join(" ")).toContain(
    "3 distinct listings collected from 2 public provider pages; 4 reported by the site; coverage incomplete.",
  );
  expect(result?.notes.join(" ")).toContain(
    "1 listing appeared again on a later provider page and was counted once.",
  );
  const truncated = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 5, ids: ["a", "b"] },
      { total: 0, ids: ["c", "d"] },
      { total: 0, ids: [] },
    ]),
  });
  expect(truncated?.cards).toHaveLength(4);
  expect(truncated?.complete).toBe(false);
});

test("one malformed Workday row keeps the valid cards and makes coverage incomplete", async () => {
  const result = await collectAtsFeed({
    source: workday,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          total: 4,
          jobPostings: [
            null,
            { title: "Broken URL", externalPath: "/job/%invalid" },
            { title: "Wrong route", externalPath: "/not-a-job" },
            { title: "Engineer", externalPath: "/job/Engineer_1" },
          ],
        }),
      }),
  });
  expect(result?.cards.some((card) => card.title === "Engineer")).toBe(true);
  expect(result?.complete).toBe(false);
  expect(result?.notes.join(" ")).toContain("malformed listing");
});

test("a provider detail tolerates a title suffix, and an uncorroborated detail falls through to HTML", async () => {
  const card = {
    url: workday.url + "/job/Engineer_1",
    title: "Frontend Engineer",
    text: "Frontend Engineer",
    sourceId: "bounded",
    sourceLabel: "Synthetic",
    cardFingerprint: "synthetic",
  };
  const api = (title: string) =>
    JSON.stringify({
      jobPostingInfo: {
        title,
        jobDescription: "<p>Build React applications.</p>",
      },
      hiringOrganization: { name: "Synthetic" },
    });
  const first = await readAtsListing(
    {
      readPage: (url) =>
        Promise.resolve({
          finalUrl: url,
          html: api("Frontend Engineer (Remote)"),
        }),
    },
    card,
  );
  expect(first?.listingText).toContain("Build React applications.");
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: url.includes("/wday/cxs/")
        ? api("Unrelated vacancy")
        : `<h1>Frontend Engineer</h1><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Frontend Engineer", hiringOrganization: { name: "Synthetic" }, description: "<p>Build React applications with accessible TypeScript interfaces.</p>" })}</script><p>Build React applications with accessible TypeScript interfaces.</p>`,
    }),
  );
  const metadataClient = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: card.title,
              company: "Synthetic",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: null,
              seniority: null,
              salaryText: null,
              closed: false,
              // The reader saw the vacancy's complete published text.
              fullListingRead: true,
            },
          ],
        }),
      }),
    ),
  };
  const result = await readListings({
    cards: [card],
    readPage,
    client: metadataClient,
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0]?.description).toContain("Build React applications");
  expect(readPage.mock.calls.map(([url]) => url)).toContain(card.url);
});

test("Workday feed declares listsOnlyActiveOpenings, preserves postedOn dates, and ingests unseen >7d open postings without dropping them", async () => {
  const MS_PER_DAY = 86_400_000;
  const cutoffMs = Date.now() - 7 * MS_PER_DAY;
  const pages = [
    [
      {
        title: "Senior Platform Engineer",
        externalPath: "/job/Senior-Platform_1",
        locationsText: "Remote - Europe",
        postedOn: "Posted Today",
      },
      {
        title: "Staff Backend Engineer",
        externalPath: "/job/Staff-Backend_2",
        locationsText: "Remote - EMEA",
        postedOn: "Posted 3 Days Ago",
      },
    ],
    [
      {
        title: "Active Backlog Engineer 1",
        externalPath: "/job/Active_3",
        locationsText: "Remote - EMEA",
        postedOn: "Posted 14 Days Ago",
      },
      {
        title: "Active Backlog Engineer 2",
        externalPath: "/job/Active_4",
        locationsText: "Remote - Europe",
        postedOn: "Posted 20 Days Ago",
      },
    ],
    [
      {
        title: "Evergreen Engineer 1",
        externalPath: "/job/Evergreen_5",
        locationsText: "Remote - Worldwide",
        postedOn: "Posted 30+ Days Ago",
      },
      {
        title: "Evergreen Engineer 2",
        externalPath: "/job/Evergreen_6",
        locationsText: "Remote - Worldwide",
        postedOn: "Posted 30+ Days Ago",
      },
    ],
  ];
  const readPage = vi.fn(
    (url: string, options: { jsonQuery?: Record<string, unknown> }) => {
      const offset = Number(options.jsonQuery?.offset ?? 0);
      const pageIndex = Math.floor(offset / 2);
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          total: 6,
          jobPostings: pages[pageIndex] ?? [],
        }),
      });
    },
  );

  const result = await collectAtsFeed({
    source: workday,
    readPage,
    postedWithinCutoffMs: cutoffMs,
    postedWithinDays: 7,
    depth: "quick",
  });

  expect(readPage).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject({
    complete: true,
    requiresBrowser: false,
    listsOnlyActiveOpenings: true,
    pagesRead: 3,
  });
  expect(result?.outsideWindowCount).toBeUndefined();
  expect(result?.stoppedAtBoundary).toBeUndefined();
  expect(result?.cards.map((c) => c.title)).toEqual([
    "Senior Platform Engineer",
    "Staff Backend Engineer",
    "Active Backlog Engineer 1",
    "Active Backlog Engineer 2",
    "Evergreen Engineer 1",
    "Evergreen Engineer 2",
  ]);
  expect(result?.cards.every((c) => !c.postedAt)).toBe(true);
  expect(result?.cards.map((c) => c.postedAtText)).toEqual(
    pages.flat().map((row) => row.postedOn),
  );
  expect(result?.cards[0]?.postedAtObservedAt).toEqual(expect.any(String));
  expect(result?.cards.every((c) => c.listsOnlyActiveOpenings === true)).toBe(
    true,
  );
});

test("Workday active-openings feed walks past 2 already-seen Quick pages to collect unseen active requisitions on page 3", async () => {
  const known = new Set([
    `${workday.url}/job/Known_1`,
    `${workday.url}/job/Known_2`,
    `${workday.url}/job/Known_3`,
    `${workday.url}/job/Known_4`,
  ]);
  const pages = [
    [
      {
        title: "Role 1",
        externalPath: "/job/Known_1",
        postedOn: "Posted Today",
      },
      {
        title: "Role 2",
        externalPath: "/job/Known_2",
        postedOn: "Posted Yesterday",
      },
    ],
    [
      {
        title: "Role 3",
        externalPath: "/job/Known_3",
        postedOn: "Posted 2 Days Ago",
      },
      {
        title: "Role 4",
        externalPath: "/job/Known_4",
        postedOn: "Posted 3 Days Ago",
      },
    ],
    [
      {
        title: "Role 5",
        externalPath: "/job/Unfetched_5",
        postedOn: "Posted 30+ Days Ago",
      },
    ],
  ];
  const readPage = vi.fn(
    (url: string, options: { jsonQuery?: Record<string, unknown> }) => {
      const pageIndex = Math.floor(Number(options.jsonQuery?.offset ?? 0) / 2);
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          total: 5,
          jobPostings: pages[pageIndex] ?? [],
        }),
      });
    },
  );

  const result = await collectAtsFeed({
    source: workday,
    readPage,
    depth: "quick",
    knownUrls: (urls) => urls.filter((u) => known.has(u)),
  });

  expect(readPage).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject({
    complete: true,
    requiresBrowser: false,
    listsOnlyActiveOpenings: true,
    pagesRead: 3,
  });
  expect(result?.stoppedAtBoundary).toBeUndefined();
  expect(result?.cards.map((c) => c.title)).toEqual([
    "Role 1",
    "Role 2",
    "Role 3",
    "Role 4",
    "Role 5",
  ]);
});
