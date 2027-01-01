import { expect, test, vi } from "vitest";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { collectSource } from "../collect/collect-source";
import { readListings } from "../read/read-listings";
import { collectAtsFeed } from "./collect-ats-feed";
import { readAtsListing } from "./ats-posting";
import { probeStructuredAtsPosting } from "./board-posting";
import { collectPublicFeed } from "./collect-public-feed";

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
  expect(shrank?.notes.join(" ")).toContain(
    "total shrank during pagination (3, then 2)",
  );
  const grew = await collectAtsFeed({
    source: workday,
    readPage: workdayPages([
      { total: 3, ids: ["a", "b"] },
      { total: 4, ids: ["c", "d"] },
    ]),
  });
  expect(grew?.cards).toHaveLength(4);
  expect(grew?.complete).toBe(false);
  expect(grew?.notes.join(" ")).toContain(
    "total grew during pagination (3, then 4)",
  );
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

test("SmartRecruiters paginated public API collects active postings and reads structured posting details", async () => {
  const readPage = vi.fn((url: string) => {
    if (url.includes("offset=0")) {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          totalFound: 2,
          content: [
            {
              id: "744000167282079",
              name: "Staff Full Stack Engineer",
              company: { name: "Mirantis" },
              releasedDate: "2026-12-15T18:15:52.656Z",
              location: {
                fullLocation: "Berlin, Germany",
                remote: true,
                hybrid: false,
              },
              department: { label: "Engineering" },
              typeOfEmployment: { label: "Full-time" },
            },
          ],
        }),
      });
    }
    if (url.includes("offset=1")) {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          totalFound: 2,
          content: [
            {
              id: "744000167282080",
              name: "Platform Engineer",
              company: { name: "Mirantis" },
              releasedDate: "2026-12-14T12:00:00.000Z",
              location: { city: "Warsaw", country: "pl", remote: false },
            },
          ],
        }),
      });
    }
    if (url.endsWith("/postings/744000167282079")) {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          id: "744000167282079",
          name: "Staff Full Stack Engineer",
          active: true,
          company: { name: "Mirantis" },
          location: {
            fullLocation: "Berlin, Germany",
            remote: true,
            hybrid: false,
          },
          releasedDate: "2026-12-15T18:15:52.656Z",
          postingUrl:
            "https://jobs.smartrecruiters.com/Mirantis/744000167282079-staff-full-stack-engineer",
          applyUrl:
            "https://jobs.smartrecruiters.com/Mirantis/744000167282079-staff-full-stack-engineer?oga=true",
          typeOfEmployment: { label: "Full-time" },
          department: { label: "Engineering" },
          jobAd: {
            sections: {
              jobDescription: {
                text: "<p>Build distributed cloud tooling.</p>",
              },
              qualifications: { text: "<p>TypeScript and Go experience.</p>" },
            },
          },
        }),
      });
    }
    return Promise.reject(new Error(`Unexpected URL ${url}`));
  });

  const inventory = await collectPublicFeed({
    source: {
      id: "sr",
      label: "Mirantis",
      url: "https://jobs.smartrecruiters.com/Mirantis",
    },
    readPage,
  });
  expect(inventory).toMatchObject({
    provider: "smartrecruiters",
    complete: true,
    listsOnlyActiveOpenings: true,
    pagesRead: 2,
  });
  expect(inventory?.cards).toHaveLength(2);
  expect(inventory?.cards[0]?.companyHint).toBe("Mirantis");

  const probed = await probeStructuredAtsPosting(
    { readPage },
    "https://jobs.smartrecruiters.com/Mirantis/744000167282079-staff-full-stack-engineer",
  );
  expect(probed.status).toBe("found");
  if (probed.status === "found") {
    expect(probed.posting.company).toBe("Mirantis");
    expect(probed.posting.workModes).toEqual(["remote"]);
    expect(probed.posting.description).toContain(
      "Build distributed cloud tooling.",
    );
    expect(probed.posting.description).toContain(
      "TypeScript and Go experience.",
    );
  }
});

test("Rippling public board deduplicates per-location rows and reports complete coverage", async () => {
  const readPage = vi.fn((url: string) => {
    if (url.endsWith("/jobs")) {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify([
          {
            uuid: "job-1",
            name: "Senior Software Engineer",
            department: { label: "Engineering" },
            url: "https://ats.rippling.com/acme/jobs/job-1",
            workLocation: { label: "New York, NY" },
          },
          {
            uuid: "job-1",
            name: "Senior Software Engineer",
            department: { label: "Engineering" },
            url: "https://ats.rippling.com/acme/jobs/job-1",
            workLocation: { label: "Remote - US" },
          },
          {
            uuid: "job-1",
            name: "Senior Software Engineer",
            department: { label: "Engineering" },
            url: "https://ats.rippling.com/acme/jobs/job-1",
            workLocation: { label: "New York, NY" },
          },
        ]),
      });
    }
    return Promise.resolve({
      finalUrl: url,
      html: JSON.stringify({
        uuid: "job-1",
        name: "Senior Software Engineer",
        companyName: "Acme",
        description: {
          company: "<p>About Acme.</p>",
          role: "<p>Own backend APIs.</p>",
        },
        workLocations: ["New York, NY", "Remote - US"],
        department: { name: "Engineering" },
        employmentType: { id: "Full-time" },
        createdOn: "2026-12-01T10:00:00Z",
        activeJobApplication: true,
        url: "https://ats.rippling.com/acme/jobs/job-1",
      }),
    });
  });

  const inventory = await collectPublicFeed({
    source: {
      id: "rp",
      label: "Acme",
      url: "https://ats.rippling.com/acme/jobs",
    },
    readPage,
  });
  expect(inventory).toMatchObject({
    provider: "rippling",
    complete: true,
    listsOnlyActiveOpenings: true,
  });
  expect(inventory?.cards).toHaveLength(1);
  expect(inventory?.cards[0]?.locationHint).toBe("New York, NY; Remote - US");

  const probed = await probeStructuredAtsPosting(
    { readPage },
    "https://ats.rippling.com/acme/jobs/job-1",
  );
  expect(probed.status).toBe("found");
  if (probed.status === "found") {
    expect(probed.posting.company).toBe("Acme");
    expect(probed.posting.workModes).toEqual([]);
    expect(probed.posting.description).toContain("Own backend APIs.");
  }
});

test("Rippling location prose never sets a structured work mode", async () => {
  const workLocations = ["Berlin", "On-site (not remote)", "Berlin"];
  const result = await probeStructuredAtsPosting(
    {
      readPage: (finalUrl) =>
        Promise.resolve({
          finalUrl,
          html: JSON.stringify({
            name: "Engineer",
            description: "Build APIs.",
            workLocations,
          }),
        }),
    },
    "https://ats.rippling.com/acme/jobs/job-1",
  );
  expect(result).toMatchObject({
    status: "found",
    posting: {
      workModes: [],
      locationDetails: workLocations,
      jobLocations: workLocations,
    },
  });
});

test("Pinpoint, Recruitee, and Breezy public feeds discover active postings cleanly", async () => {
  const readPage = vi.fn((url: string) => {
    if (url === "https://intandem.pinpointhq.com/postings.json") {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          data: [
            {
              id: "p1",
              title: "Senior Staff Software Engineer",
              url: "https://intandem.pinpointhq.com/postings/p1",
              description: "<p>Build core platform systems.</p>",
              key_responsibilities: "<p>Lead architecture reviews.</p>",
              workplace_type: "remote",
              employment_type_text: "Full Time",
              location: { name: "Remote" },
            },
          ],
        }),
      });
    }
    if (url === "https://intandem.pinpointhq.com/") {
      return Promise.resolve({
        finalUrl: url,
        html: "<html><head><title>Jobs at In Tandem | In Tandem Careers</title></head><body></body></html>",
      });
    }
    if (url === "https://bunq.recruitee.com/api/offers/") {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          offers: [
            {
              id: 42,
              slug: "backend-engineer",
              title: "Backend Engineer",
              status: "published",
              company_name: "bunq",
              location: "Amsterdam, Netherlands",
              remote: false,
              hybrid: true,
              careers_url: "https://bunq.recruitee.com/o/backend-engineer",
              careers_apply_url:
                "https://bunq.recruitee.com/o/backend-engineer/c/new",
              published_at: "2026-12-15 10:00:00 UTC",
              description: "<p>Build banking APIs.</p>",
              requirements: "<p>5+ years backend engineering.</p>",
            },
            {
              id: 43,
              slug: "closed-role",
              title: "Closed Role",
              status: "closed",
              company_name: "bunq",
              careers_url: "https://bunq.recruitee.com/o/closed-role",
            },
          ],
        }),
      });
    }
    if (url === "https://bunq.recruitee.com/") {
      return Promise.resolve({
        finalUrl: url,
        html: "<html><head><title>bunq Careers</title></head><body></body></html>",
      });
    }
    if (url === "https://acme.breezy.hr/json") {
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify([
          {
            id: "b1",
            friendly_id: "b1-product-engineer",
            name: "Product Engineer",
            url: "https://acme.breezy.hr/p/b1-product-engineer",
            published_date: "2026-12-10T00:00:00Z",
            type: { name: "Full-Time" },
            location: { name: "London, UK", is_remote: true },
            company: { name: "Acme Labs" },
          },
        ]),
      });
    }
    if (url === "https://acme.breezy.hr/") {
      return Promise.resolve({
        finalUrl: url,
        html: "<html><head><title>Acme Labs Jobs</title></head><body></body></html>",
      });
    }
    return Promise.reject(new Error(`Unexpected URL ${url}`));
  });

  const pinpoint = await collectPublicFeed({
    source: {
      id: "pp",
      label: "In Tandem",
      url: "https://intandem.pinpointhq.com/",
    },
    readPage,
  });
  expect(pinpoint).toMatchObject({ provider: "pinpoint", complete: true });
  expect(pinpoint?.cards[0]?.providerFacts?.company).toBe("In Tandem");
  expect(pinpoint?.cards[0]?.listingText).toContain(
    "Lead architecture reviews.",
  );

  const recruitee = await collectPublicFeed({
    source: { id: "rc", label: "bunq", url: "https://bunq.recruitee.com/" },
    readPage,
  });
  expect(recruitee).toMatchObject({ provider: "recruitee", complete: true });
  expect(recruitee?.cards).toHaveLength(1);
  expect(recruitee?.cards[0]?.providerFacts?.company).toBe("bunq");
  expect(recruitee?.cards[0]?.providerFacts?.workModes).toEqual(["hybrid"]);
  expect(recruitee?.cards[0]?.listingText).toContain(
    "5+ years backend engineering.",
  );

  const recruiteeProbe = await probeStructuredAtsPosting(
    { readPage },
    "https://bunq.recruitee.com/o/backend-engineer",
  );
  expect(recruiteeProbe.status).toBe("found");

  const breezy = await collectPublicFeed({
    source: { id: "bz", label: "Acme Labs", url: "https://acme.breezy.hr/" },
    readPage,
  });
  expect(breezy).toMatchObject({ provider: "breezy", complete: true });
  expect(breezy?.cards[0]?.title).toBe("Product Engineer");
  const breezyProbe = await probeStructuredAtsPosting(
    { readPage },
    "https://acme.breezy.hr/p/b1-product-engineer",
  );
  expect(breezyProbe.status).toBe("unsupported");
});

test.each(["de", "com"])(
  "Personio .%s keeps section names separate from titles, all offices and contract facts",
  async (tld) => {
    const url = `https://sample.jobs.personio.${tld}/`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><workzag-jobs><position>
    <id>42</id><subcompany>Sample &amp; Co.</subcompany>
    <office>Berlin</office><additionalOffices><office>Paris</office><office>Madrid</office></additionalOffices>
    <jobDescriptions>
      <jobDescription><name>What you&#039;ll do</name><value><![CDATA[<p>Build R&amp;D tools.</p>]]></value></jobDescription>
      <jobDescription><name>Benefits</name><value>&lt;p&gt;Flexible hours.&lt;/p&gt;</value></jobDescription>
    </jobDescriptions>
    <name>Engineer &amp; Architect</name><department>Platform</department>
    <recruitingCategory>Technology</recruitingCategory><seniority>senior</seniority>
    <employmentType>permanent</employmentType><schedule>full-time</schedule>
    <createdAt>2026-12-04T12:00:00+01:00</createdAt>
  </position></workzag-jobs>`;
    const readPage = vi.fn((finalUrl: string) =>
      Promise.resolve({ finalUrl, html: xml }),
    );
    const inventory = await collectPublicFeed({
      source: { id: "p", label: "Board", url },
      readPage,
    });
    expect(inventory).toMatchObject({
      complete: true,
      provider: "personio",
      pagesRead: 1,
      listsOnlyActiveOpenings: true,
      cards: [
        {
          url: url + "job/42",
          title: "Engineer & Architect",
          sourceJobId: "42",
          locationHint: "Berlin / Paris / Madrid",
          listsOnlyActiveOpenings: true,
          providerFacts: {
            company: "Sample & Co.",
            employmentType: "permanent",
            postedAt: "2026-12-04T11:00:00.000Z",
            facts: {
              employerPosting: {
                metadata: {
                  customMetadata: {
                    recruitingCategory: "Technology",
                    department: "Platform",
                    seniority: "senior",
                    schedule: "full-time",
                  },
                },
              },
            },
          },
        },
      ],
    });
    const description =
      "What you'll do\nBuild R&D tools.\n\nBenefits\nFlexible hours.";
    expect(inventory?.cards[0].listingText).toContain(description);
    expect(
      await probeStructuredAtsPosting({ readPage }, url + "job/42?language=en"),
    ).toMatchObject({
      status: "found",
      posting: {
        canonicalUrl: url + "job/42",
        sourceJobId: "42",
        description,
        department: "Platform",
        company: "Sample & Co.",
        jobLocations: ["Berlin", "Paris", "Madrid"],
      },
    });
    expect(
      await probeStructuredAtsPosting({ readPage }, url + "job/43"),
    ).toMatchObject({
      status: "unavailable",
      evidence: { reason: "not_listed", observedUrl: url + "xml" },
    });
    expect(readPage.mock.calls.map(([endpoint]) => endpoint)).toEqual([
      url + "xml",
      url + "xml",
    ]);
  },
);

test("Personio fills missing descriptions by ID without replacing localized bodies or adding other jobs", async () => {
  const url = "https://sample.jobs.personio.com/";
  const position = (
    id: number,
    body: string,
  ) => `<position><id>${id}</id><name>Engineer ${id}</name>
    ${id === 1 ? "<subcompany>Sample Ltd</subcompany>" : ""}
    <jobDescriptions>${body ? `<jobDescription><value>${body}</value></jobDescription>` : ""}</jobDescriptions></position>`;
  const readPage = vi.fn((finalUrl: string) =>
    Promise.resolve({
      finalUrl,
      html: `<workzag-jobs>${
        finalUrl.endsWith("?language=en")
          ? position(3, "Extra") +
            position(2, "Build APIs") +
            position(1, "Plan")
          : position(1, "Planen") + position(2, "")
      }</workzag-jobs>`,
    }),
  );
  const inventory = await collectPublicFeed({
    source: { id: "s", label: "Board", url },
    readPage,
  });
  expect(inventory).toMatchObject({
    complete: true,
    pagesRead: 2,
    cards: [
      {
        listingText: "Engineer 1\n\nPlanen",
        providerFacts: { company: "Sample Ltd" },
      },
      {
        listingText: "Engineer 2\n\nBuild APIs",
        providerFacts: { company: "Sample" },
      },
    ],
  });
  expect(readPage.mock.calls.map(([endpoint]) => endpoint)).toEqual([
    url + "xml",
    url + "xml?language=en",
  ]);
});

test("Teamtailor resolves a changed slug by numeric ID and reads RSS dates, work modes, locations and rich text", async () => {
  const url = "https://career.teamtailor.com/";
  const xml = `<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>
    <title>Teamtailor</title><link>${url}jobs</link>
    <item><title><![CDATA[R&amp;D Lead]]></title><link>${url}jobs/42-new-title</link>
      <description><![CDATA[<p>Build &amp; ship.</p><p>Own the roadmap.</p>]]></description>
      <pubDate>Fri, 04 Dec 2026 22:43:09 +0100</pubDate><remoteStatus>hybrid</remoteStatus>
      <tt:locations><tt:location><tt:name>HQ</tt:name><tt:city>Stockholm</tt:city><tt:country>Sweden</tt:country></tt:location>
      <tt:location><tt:name/><tt:city>Berlin</tt:city><tt:country>Germany</tt:country></tt:location></tt:locations>
      <tt:department>Product</tt:department><tt:role>Lead</tt:role><tt:division/>
    </item>
    <item><title>Designer</title><link>${url}jobs/43</link><tt:remote>true</tt:remote>
      <tt:location><tt:name>Europe</tt:name></tt:location>
      <description>&lt;p&gt;Design &amp;amp; research.&lt;/p&gt;</description>
    </item></channel></rss>`;
  const readPage = vi.fn((finalUrl: string) =>
    Promise.resolve({ finalUrl, html: xml }),
  );
  const inventory = await collectPublicFeed({
    source: { id: "t", label: "Board", url },
    readPage,
  });
  expect(inventory).toMatchObject({
    provider: "teamtailor",
    complete: true,
    listsOnlyActiveOpenings: true,
    cards: [
      {
        title: "R&D Lead",
        sourceJobId: "42",
        postedAt: "2026-12-04T21:43:09.000Z",
        providerFacts: {
          company: "Teamtailor",
          workModes: ["hybrid"],
          location: "HQ, Stockholm, Sweden / Berlin, Germany",
        },
      },
      {
        locationHint: "Europe",
        providerFacts: { workModes: ["remote"] },
      },
    ],
  });
  expect(inventory?.cards[1].listingText).toContain("Design & research.");
  expect(
    await probeStructuredAtsPosting({ readPage }, url + "jobs/42-old-title"),
  ).toMatchObject({
    status: "found",
    posting: {
      company: "Teamtailor",
      department: "Product",
      metadata: { customMetadata: { "tt:role": "Lead" } },
      description: "Build & ship.\n\nOwn the roadmap.",
      canonicalUrl: url + "jobs/42-new-title",
    },
  });
  expect(
    await probeStructuredAtsPosting({ readPage }, url + "jobs/4"),
  ).toMatchObject({
    status: "unavailable",
    evidence: { reason: "not_listed", observedUrl: url + "jobs.rss" },
  });
  expect(readPage.mock.calls.map(([endpoint]) => endpoint)).toEqual([
    url + "jobs.rss",
    url + "jobs.rss",
  ]);
});

test("rejects a Pinpoint catalog redirected to another tenant", async () => {
  const url = "https://sample.pinpointhq.com/";
  const readPage = () =>
    Promise.resolve({
      finalUrl: "https://other.pinpointhq.com/postings.json",
      html: JSON.stringify({ data: [] }),
    });
  await expect(
    collectPublicFeed({
      source: { id: "p", label: "Sample", url },
      readPage,
    }),
  ).rejects.toThrow();
  expect(
    await probeStructuredAtsPosting({ readPage }, url + "postings/p1"),
  ).toMatchObject({ status: "error" });
});

test.each([
  [{ id: 42 }, "error"],
  [{ id: 42, careers_url: "https://other.recruitee.com/o/another" }, "error"],
  [{ id: 42, careers_url: "https://sample.recruitee.com/" }, "error"],
  [{ id: 42, slug: "another" }, "unavailable"],
  [
    { id: 42, careers_url: "https://sample.recruitee.com/o/another" },
    "unavailable",
  ],
  [{ id: 42, careers_url: "https://sample.recruitee.com/o/engineer" }, "found"],
  [
    {
      id: 42,
      careers_apply_url: "https://sample.recruitee.com/o/engineer/c/new",
    },
    "found",
  ],
] as const)(
  "requires comparable Recruitee slug identities for absence %#",
  async (identity, status) => {
    const readPage = (finalUrl: string) =>
      Promise.resolve({
        finalUrl,
        html: JSON.stringify({
          offers: [
            { id: 12, slug: "other", title: "Other" },
            { ...identity, title: "Engineer", description: "Build APIs." },
          ],
        }),
      });
    expect(
      await probeStructuredAtsPosting(
        { readPage },
        "https://sample.recruitee.com/o/engineer",
      ),
    ).toMatchObject({ status });
  },
);

test("keeps fetched Pinpoint jobs while a partial catalog cannot prove absence", async () => {
  const url = "https://sample.pinpointhq.com/";
  const readPage = (finalUrl: string) =>
    Promise.resolve({
      finalUrl,
      html:
        finalUrl === url
          ? "<title>Careers at Sample</title>"
          : JSON.stringify({
              data: [
                {
                  id: "p1",
                  title: "Engineer",
                  url: url + "postings/p1",
                  description: "Build APIs.",
                },
              ],
              meta: {
                pagination: { current_page: 1, total_pages: 2, total_count: 2 },
              },
            }),
    });
  expect(
    await collectPublicFeed({
      source: { id: "p", label: "Sample", url },
      readPage,
    }),
  ).toMatchObject({
    complete: false,
    cutShort: true,
    cards: [{ title: "Engineer" }],
  });
  expect(
    await probeStructuredAtsPosting({ readPage }, url + "postings/p2"),
  ).toMatchObject({ status: "error" });
});

test.each([
  ["https://sample.jobs.personio.de/job/42", "<workzag-jobs><position>"],
  [
    "https://sample.jobs.personio.de/job/42",
    "<workzag-jobs><error>Denied</error></workzag-jobs>",
  ],
  ["https://sample.jobs.personio.de/job/42", "<workzag-jobs></WORKZAG-JOBS>"],
  ["https://sample.jobs.personio.de/job/42", "<WORKZAG-JOBS/>"],
  ["https://sample.jobs.personio.de/job/42", "<workzag-jobs/><partial"],
  [
    "https://sample.jobs.personio.de/job/42",
    "<workzag-jobs><position><id>23</id></position></workzag-jobs>",
  ],
  [
    "https://sample.teamtailor.com/jobs/42",
    '<rss><channel><atom:link rel="next" href="page2"/></channel></rss>',
  ],
  [
    "https://sample.jobs.personio.de/job/42",
    "<workzag-jobs><unexpected/></workzag-jobs>",
  ],
  [
    "https://sample.teamtailor.com/jobs/42",
    "<rss><channel><error/></channel></rss>",
  ],
  [
    "https://sample.recruitee.com/o/engineer",
    JSON.stringify({ offers: [null] }),
  ],
  ["https://sample.recruitee.com/o/engineer", JSON.stringify({ offers: [{}] })],
  [
    "https://sample.pinpointhq.com/postings/p1",
    JSON.stringify({ data: [], meta: { total: 2, total_pages: 2 } }),
  ],
  [
    "https://sample.pinpointhq.com/postings/p1",
    JSON.stringify({ data: [], links: { next: "/postings.json?page=2" } }),
  ],
  [
    "https://sample.pinpointhq.com/postings/p1",
    JSON.stringify({
      data: [],
      pagination: { current_page: 2, total_pages: 2 },
    }),
  ],
  ["https://sample.jobs.personio.com/job/42", "<html>Blocked</html>"],
  [
    "https://sample.teamtailor.com/jobs/42-dev",
    "<rss><channel><item><link/></item></channel></rss>",
  ],
  ["https://sample.teamtailor.com/jobs/42", "<rss><channel></rss>"],
])(
  "a malformed catalog or unavailable endpoint cannot prove that %s closed",
  async (url, html) => {
    expect(
      await probeStructuredAtsPosting(
        { readPage: (finalUrl) => Promise.resolve({ finalUrl, html }) },
        url,
      ),
    ).toMatchObject({ status: "error" });
    expect(
      await probeStructuredAtsPosting(
        {
          readPage: (endpoint) =>
            Promise.reject(new DiscoveryPageReadError(404, endpoint)),
        },
        url,
      ),
    ).toMatchObject({ status: "error", httpStatus: 404 });
  },
);

const bambooBoard = "https://sample.bamboohr.com/careers";
const bambooList = bambooBoard + "/list";
const bambooPosting = bambooBoard + "/74";
const bambooRow = {
  id: 74,
  jobOpeningName: "Fully remote engineer",
  departmentLabel: "Engineering",
  employmentStatusLabel: "Full Time",
  atsLocation: {
    city: "Remote",
    state: null,
    province: "ON",
    country: "Canada",
  },
  location: { city: "Toronto", state: "ON", addressCountry: "Canada" },
  locationType: "1",
};
const bambooSource = { id: "b", label: "Sample", url: bambooBoard };
const missingBambooDetail = { result: { jobOpening: null } };

function bambooReader(detail: unknown, list?: unknown) {
  return vi.fn((url: string) => {
    const result = url === bambooList ? list : detail;
    if (typeof result === "number")
      return Promise.reject(new DiscoveryPageReadError(result, url));
    return Promise.resolve({
      finalUrl: url,
      html: typeof result === "string" ? result : JSON.stringify(result),
    });
  });
}

test.each([true, false, null, undefined])(
  "BambooHR keeps both location records and uses only isRemote=%s for work modes",
  async (isRemote) => {
    const row = { ...bambooRow, isRemote };
    const readPage = bambooReader(
      {
        result: {
          jobOpening: {
            ...row,
            jobOpeningShareUrl: bambooPosting,
            jobOpeningStatus: "Open",
            description:
              "<p>Build <strong>APIs</strong> &amp; tools.</p><script>ignore()</script>",
          },
        },
      },
      { meta: { totalCount: 1 }, result: [row] },
    );
    const inventory = await collectPublicFeed({
      source: { ...bambooSource, url: bambooList },
      readPage,
    });
    expect(inventory).toMatchObject({
      complete: true,
      provider: "bamboohr",
      listsOnlyActiveOpenings: true,
      cards: [
        {
          title: row.jobOpeningName,
          url: bambooPosting,
          sourceJobId: "74",
          locationHint: "Remote, ON, Canada; Toronto, ON, Canada",
        },
      ],
    });
    expect(inventory?.cards[0]?.listingText).toBeUndefined();
    expect(readPage).toHaveBeenCalledTimes(1);
    expect(
      await probeStructuredAtsPosting(
        { readPage },
        bambooPosting + "/detail?source=jobs",
        { companyHint: "Sample" },
      ),
    ).toMatchObject({
      status: "found",
      posting: {
        provider: "bamboohr",
        company: "Sample",
        sourceJobId: "74",
        canonicalUrl: bambooPosting,
        applicationUrl: bambooPosting,
        description: "Build APIs & tools.",
        department: "Engineering",
        employmentType: "Full Time",
        locationDetails: ["Remote, ON, Canada", "Toronto, ON, Canada"],
        metadata: {
          location: row.location,
          atsLocation: row.atsLocation,
          locationType: "1",
        },
        workModes: isRemote === true ? ["remote"] : [],
      },
    });
    expect(readPage.mock.calls.map(([url]) => url)).toEqual([
      bambooList,
      bambooPosting + "/detail",
    ]);
  },
);

test.each([
  "https://www.bamboohr.com/careers/74",
  "https://bamboohr.com/careers/74",
  "https://sample.bamboohr.com.invalid/careers/74",
  "https://nested.sample.bamboohr.com/careers/74",
  "https://sample.bamboohr.com/jobs/74",
  bambooBoard + "/list/detail",
  bambooBoard + "/74/other",
])("ignores unsupported BambooHR URL %s", async (url) => {
  const readPage = vi.fn();
  expect(
    await collectPublicFeed({ source: { ...bambooSource, url }, readPage }),
  ).toBeNull();
  expect(await probeStructuredAtsPosting({ readPage }, url)).toEqual({
    status: "unsupported",
  });
  expect(readPage).not.toHaveBeenCalled();
});

test.each([404, 410])(
  "distinguishes BambooHR detail and list HTTP %i",
  async (status) => {
    expect(
      await probeStructuredAtsPosting(
        { readPage: bambooReader(status) },
        bambooPosting,
      ),
    ).toMatchObject({
      status: "unavailable",
      evidence: {
        status,
        reason: "http_not_found",
        observedUrl: bambooPosting + "/detail",
      },
    });
    expect(
      await probeStructuredAtsPosting(
        { readPage: bambooReader(missingBambooDetail, status) },
        bambooPosting,
      ),
    ).toMatchObject({ status: "error", httpStatus: status });
  },
);

test.each([
  [42, "Open", "error"],
  ["42", "Closed", "error"],
  [false, "Closed", "error"],
  ["74", "Open", "found"],
] as const)(
  "checks BambooHR detail ID %s before using %s status or content",
  async (id, jobOpeningStatus, status) => {
    const readPage = bambooReader({
      result: {
        jobOpening: {
          ...bambooRow,
          id,
          jobOpeningStatus,
          description: "Build APIs.",
        },
      },
    });
    expect(
      await probeStructuredAtsPosting({ readPage }, bambooPosting),
    ).toMatchObject({ status });
    expect(readPage).toHaveBeenCalledTimes(1);
  },
);

test.each(["Closed", "Filled", "Draft", "Canceled", "Cancelled"])(
  "honors an explicit BambooHR %s status without a description",
  async (jobOpeningStatus) => {
    const readPage = bambooReader({
      result: { jobOpening: { jobOpeningStatus } },
    });
    expect(
      await probeStructuredAtsPosting({ readPage }, bambooPosting),
    ).toMatchObject({
      status: "unavailable",
      evidence: {
        reason: "not_listed",
        observedUrl: bambooPosting + "/detail",
      },
    });
    expect(readPage).toHaveBeenCalledTimes(1);
  },
);

test.each([
  "<html>Sign in</html>",
  "{",
  { result: {} },
  { result: { jobOpening: { jobOpeningStatus: "Pending" } } },
  {
    result: {
      jobOpening: {
        jobOpeningStatus: "Closed",
        jobOpeningShareUrl: bambooBoard + "/42",
      },
    },
  },
  {
    result: {
      jobOpening: {
        id: 74,
        jobOpeningStatus: "Closed",
        shareUrl: bambooBoard + "/42",
      },
    },
  },
  { result: { jobOpening: { ...bambooRow, jobOpeningStatus: "Open" } } },
])(
  "does not infer closure from malformed BambooHR detail %#",
  async (detail) => {
    const readPage = bambooReader(detail);
    expect(
      await probeStructuredAtsPosting({ readPage }, bambooPosting),
    ).toMatchObject({ status: "error" });
    expect(readPage).toHaveBeenCalledTimes(1);
  },
);

test.each([
  "<html>Redirected to login</html>",
  { meta: { totalCount: 0 }, result: {} },
  { result: [] },
  { meta: { totalCount: "0" }, result: [] },
  { meta: { totalCount: 0 }, result: [{ ...bambooRow, id: 42 }] },
  {
    meta: { totalCount: 2 },
    result: [
      { ...bambooRow, id: 42 },
      { ...bambooRow, id: "42" },
    ],
  },
  { meta: { totalCount: 0 }, result: [], error: "Denied" },
  { meta: { totalCount: 0 }, result: [], errors: ["Unavailable"] },
  { meta: { totalCount: 0 }, result: [], message: "Request failed" },
  { meta: { totalCount: 0, hasMore: true }, result: [] },
  { meta: { totalCount: 0, pagination: { totalPages: 2 } }, result: [] },
  {
    meta: { totalCount: 0 },
    result: [],
    links: { next: "/careers/list?page=2" },
  },
  { meta: { totalCount: -1 }, result: [] },
  ...[
    null,
    {},
    { ...bambooRow, id: " " },
    { ...bambooRow, id: false },
    { id: "42", jobOpeningName: " " },
    { id: 42, title: "Wrong field" },
  ].map((row) => ({ meta: { totalCount: 1 }, result: [row] })),
])(
  "rejects malformed BambooHR catalog %# for discovery and verification",
  async (list) => {
    const readPage = bambooReader(missingBambooDetail, list);
    await expect(
      collectPublicFeed({ source: bambooSource, readPage }),
    ).rejects.toThrow();
    expect(
      await probeStructuredAtsPosting({ readPage }, bambooPosting),
    ).toMatchObject({ status: "error" });
  },
);

test("keeps a partial BambooHR page without certifying complete inventory", async () => {
  const readPage = bambooReader(missingBambooDetail, {
    meta: { totalCount: 2 },
    result: [bambooRow],
  });
  expect(
    await collectPublicFeed({ source: bambooSource, readPage }),
  ).toMatchObject({
    complete: false,
    cards: [{ url: bambooPosting }],
  });
});

test("a missing BambooHR record needs a validated complete catalog proving absence", async () => {
  const other = { ...bambooRow, id: "42" };
  for (const [totalCount, result] of [
    [2, [other]],
    [2, [other, other]],
    [1, [bambooRow]],
  ] as const) {
    const readPage = bambooReader(missingBambooDetail, {
      meta: { totalCount },
      result,
    });
    expect(
      await probeStructuredAtsPosting({ readPage }, bambooPosting),
    ).toMatchObject({ status: "error" });
  }
  const readPage = bambooReader(missingBambooDetail, {
    meta: { totalCount: 1 },
    result: [other],
  });
  expect(
    await probeStructuredAtsPosting({ readPage }, bambooPosting, {
      singlePostingOnly: true,
    }),
  ).toMatchObject({ status: "error" });
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(
    await probeStructuredAtsPosting({ readPage }, bambooPosting),
  ).toMatchObject({
    status: "unavailable",
    evidence: { reason: "not_listed", observedUrl: bambooList },
  });
});

test("a redirect away from BambooHR cannot establish closure even with HTTP 404 or a valid catalog", async () => {
  const login = "https://www.bamboohr.com/login";
  const readPage = (url: string) =>
    Promise.resolve(
      url === bambooList
        ? {
            finalUrl: login,
            html: JSON.stringify({ meta: { totalCount: 0 }, result: [] }),
          }
        : { finalUrl: url, html: JSON.stringify(missingBambooDetail) },
    );
  await expect(
    collectPublicFeed({ source: bambooSource, readPage }),
  ).rejects.toThrow("redirected");
  expect(
    await probeStructuredAtsPosting({ readPage }, bambooPosting),
  ).toMatchObject({ status: "error" });
  expect(
    await probeStructuredAtsPosting(
      {
        readPage: () => Promise.reject(new DiscoveryPageReadError(404, login)),
      },
      bambooPosting,
    ),
  ).toMatchObject({ status: "error", httpStatus: 404 });
});
