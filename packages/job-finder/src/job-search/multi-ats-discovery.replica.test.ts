import {
  collectSource,
  probeStructuredAtsPosting,
  readListings,
} from "@nestor/browser-agent";
import { createHttpPageReader } from "@nestor/browser-runtime";
import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";

const employer = "Replica Labs";
const title = "Platform Engineer";
const body = "Design distributed services for our data platform.";
const smart = "https://jobs.smartrecruiters.com/Replica";
const smartApi =
  "https://api.smartrecruiters.com/v1/companies/Replica/postings";
const rippling = "https://ats.rippling.com/replica/jobs";
const ripplingApi =
  "https://api.rippling.com/platform/api/ats/v1/board/replica/jobs";
const pinpoint = "https://replica.pinpointhq.com/";
const recruitee = "https://replica.recruitee.com/";
const breezy = "https://replica.breezy.hr/";
const personio = "https://replica.jobs.personio.de/";
const teamtailor = "https://replica.teamtailor.com/";
const bamboo = "https://replica.bamboohr.com/careers";
const greenhouse = "https://job-boards.greenhouse.io/replica";
const lever = "https://jobs.lever.co/replica";
const ashby = "https://jobs.ashbyhq.com/replica";
const workday = "https://replica.wd1.myworkdayjobs.com";
const workable = "https://apply.workable.com";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

// Route only the transport to loopback. The adapters still choose the host,
// method, path, query and JSON body, and the real reader handles HTTP errors.
async function replica(routes: Record<string, object | string | number>) {
  const requests: Array<{ route: string; body: string }> = [];
  const server = createServer((request, response) => {
    const route = `${request.method} https:/${request.url}`;
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({ route, body });
      const reply = routes[route] ?? 501;
      response.writeHead(typeof reply === "number" ? reply : 200, {
        "Content-Type":
          typeof reply !== "string"
            ? "application/json"
            : route.endsWith(".rss")
              ? "application/rss+xml"
              : route.endsWith("/xml")
                ? "application/xml"
                : "text/html",
      });
      response.end(typeof reply === "string" ? reply : JSON.stringify(reply));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing HTTP port");
  const origin = `http://127.0.0.1:${address.port}`;
  const readRendered = vi.fn(() =>
    Promise.reject(new Error("Unexpected rendered tab")),
  );
  const navigateFallback = vi.fn(() =>
    Promise.reject(new Error("Unexpected navigation")),
  );
  const chatWithTools = vi.fn(() =>
    Promise.reject(new Error("Unexpected model call")),
  );
  const readPage = createHttpPageReader({
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const response = await fetch(`${origin}/${url.host}${url.pathname}${url.search}`, init);
      // Transport routing alone is not an HTTP redirect.
      if (!response.redirected)
        Object.defineProperty(response, "url", { value: url.href });
      return response;
    },
    readRendered,
  });
  const collect = async (provider: string, url: string) => {
    const inventory = await collectSource({
      source: { id: provider, label: employer, url },
      readPage,
      navigateFallback,
    });
    expect(inventory).toMatchObject({
      provider,
      complete: true,
      listsOnlyActiveOpenings: true,
    });
    return inventory;
  };
  const read = async (inventory: Awaited<ReturnType<typeof collect>>) => {
    const result = await readListings({
      cards: inventory.cards,
      readPage,
      client: { chatWithTools },
    });
    expect(result.failures).toEqual([]);
    expect(result.jobs).toHaveLength(inventory.cards.length);
    return result.jobs;
  };
  function verifyRequests() {
    expect(requests.map(({ route }) => route).sort()).toEqual(
      Object.keys(routes).sort(),
    );
    expect(readRendered).not.toHaveBeenCalled();
    expect(navigateFallback).not.toHaveBeenCalled();
    expect(chatWithTools).not.toHaveBeenCalled();
  }
  return { readPage, collect, read, verifyRequests, requests };
}

const heading = `<title>Careers at ${employer}</title>`;
const hiddenPinpoint = {
  id: "hidden",
  title,
  url: pinpoint + "postings/hidden",
  description: body,
  isListed: false,
};
const draftOffer = {
  id: 12,
  slug: "draft",
  title,
  careers_url: recruitee + "o/draft",
  description: body,
  status: "draft",
};

it.each([
  {
    provider: "personio",
    board: personio,
    url: personio + "job/14",
    routes: {
      [`GET ${personio}xml`]: `<workzag-jobs><position>
        <id>14</id><subcompany>${employer}</subcompany><name>${title}</name><office>Berlin</office>
        <jobDescriptions>
          <jobDescription><name>Role</name><value><![CDATA[<p>${body}</p>]]></value></jobDescription>
          <jobDescription><name>Requirements</name><value>Operate Kubernetes clusters.</value></jobDescription>
        </jobDescriptions>
      </position></workzag-jobs>`,
    },
    section: "Operate Kubernetes clusters.",
  },
  {
    provider: "teamtailor",
    board: teamtailor + "jobs",
    url: teamtailor + "jobs/15-platform",
    routes: {
      [`GET ${teamtailor}jobs.rss`]: `<rss xmlns:tt="https://teamtailor.com/locations">
        <channel><title>${employer}</title><item>
          <link>${teamtailor}jobs/15-platform</link><title>${title}</title>
          <tt:locations><tt:location><tt:city>Berlin</tt:city></tt:location></tt:locations>
          <description>&lt;p&gt;${body}&lt;/p&gt;&lt;p&gt;Run incident reviews.&lt;/p&gt;</description>
        </item></channel></rss>`,
    },
    section: "Run incident reviews.",
  },
  {
    provider: "pinpoint",
    board: pinpoint,
    url: pinpoint + "postings/p1",
    routes: {
      [`GET ${pinpoint}`]: heading,
      [`GET ${pinpoint}postings.json`]: {
        data: [
          {
            id: "p1",
            title,
            url: pinpoint + "postings/p1",
            location: { name: "Berlin" },
            description: body,
            key_responsibilities: "<p>Lead architecture reviews.</p>",
          },
          hiddenPinpoint,
        ],
      },
    },
    section: "Lead architecture reviews.",
  },
  {
    provider: "recruitee",
    board: recruitee,
    url: recruitee + "o/platform",
    routes: {
      [`GET ${recruitee}`]: heading,
      [`GET ${recruitee}api/offers/`]: {
        offers: [
          {
            id: 11,
            slug: "platform",
            title,
            status: "published",
            location: "Berlin",
            careers_url: recruitee + "o/platform",
            careers_apply_url: recruitee + "o/platform/c/new",
            description: body,
            requirements: "<p>Experience with Node.js.</p>",
          },
          draftOffer,
        ],
      },
    },
    section: "Experience with Node.js.",
  },
  {
    provider: "greenhouse",
    board: greenhouse,
    url: greenhouse + "/jobs/13",
    routes: {
      "GET https://boards-api.greenhouse.io/v1/boards/replica": {
        name: employer,
      },
      "GET https://boards-api.greenhouse.io/v1/boards/replica/jobs?content=true":
        {
          jobs: [
            {
              id: 13,
              title,
              absolute_url: greenhouse + "/jobs/13",
              location: { name: "Berlin" },
              content: `&lt;p&gt;${body} Own on-call rotations.&lt;/p&gt;`,
            },
          ],
        },
    },
    section: "Own on-call rotations.",
  },
  {
    provider: "lever",
    board: lever,
    url: lever + "/l1",
    routes: {
      [`GET ${lever}`]: heading,
      "GET https://api.lever.co/v0/postings/replica?mode=json&limit=250&skip=0":
        [
          {
            id: "l1",
            text: title,
            hostedUrl: lever + "/l1",
            categories: { location: "Berlin" },
            descriptionPlain: body,
            lists: [{ text: "Duties", content: "<li>Mentor engineers.</li>" }],
          },
        ],
    },
    section: "Mentor engineers.",
  },
  {
    provider: "ashby",
    board: ashby,
    url: ashby + "/a1",
    routes: {
      [`GET ${ashby}`]: heading,
      "GET https://api.ashbyhq.com/posting-api/job-board/replica?includeCompensation=true":
        {
          jobs: [
            {
              id: "a1",
              title,
              jobUrl: ashby + "/a1",
              location: "Berlin",
              isListed: true,
              descriptionHtml: `<p>${body}</p><p>Improve API latency.</p>`,
            },
          ],
        },
    },
    section: "Improve API latency.",
  },
])(
  "reads $provider bodies directly from the active feed without tabs or page_read",
  async ({ provider, board, url, routes, section }) => {
    const http = await replica(routes);
    const inventory = await http.collect(provider, board);
    expect(inventory.cards.map((card) => card.url)).toEqual([url]);
    const [job] = await http.read(inventory);
    expect(job).toMatchObject({ title, company: employer, url });
    expect(job?.description).toContain(body);
    expect(job?.description).toContain(section);
    http.verifyRequests();
  },
);

it("collects Breezy HR cards without opening the hosted job or treating a card as a full posting", async () => {
  const url = breezy + "p/b1-platform";
  const http = await replica({
    [`GET ${breezy}`]: heading,
    [`GET ${breezy}json`]: [
      {
        id: "b1",
        friendly_id: "b1-platform",
        name: title,
        url,
        location: { name: "Berlin" },
      },
    ],
  });
  const inventory = await http.collect("breezy", breezy);
  expect(inventory.cards).toMatchObject([{ title, url }]);
  expect(inventory.cards[0]?.listingText).toBeUndefined();
  expect(await probeStructuredAtsPosting(http, url)).toEqual({
    status: "unsupported",
  });
  http.verifyRequests();
});

it("follows SmartRecruiters offsets and reads all four jobAd sections for both pages via JSON alone", async () => {
  const row = (id: string) => ({
    id,
    name: title + " " + id,
    company: { name: employer },
    location: { fullLocation: "Berlin" },
  });
  const detail = (id: string) => ({
    ...row(id),
    active: true,
    postingUrl: smart + "/" + id + "-engineer",
    jobAd: {
      sections: {
        companyDescription: { text: "<p>About Replica Labs.</p>" },
        jobDescription: { text: `<p>Build service ${id}.</p>` },
        qualifications: { text: "<p>TypeScript experience.</p>" },
        additionalInformation: { text: "<p>Flexible hours.</p>" },
      },
    },
  });
  const http = await replica({
    [`GET ${smartApi}?limit=100&offset=0`]: {
      totalFound: 2,
      content: [row("31")],
    },
    [`GET ${smartApi}?limit=100&offset=1`]: {
      totalFound: 2,
      content: [row("32")],
    },
    [`GET ${smartApi}/31`]: detail("31"),
    [`GET ${smartApi}/32`]: detail("32"),
  });
  const inventory = await http.collect("smartrecruiters", smart);
  expect(inventory.pagesRead).toBe(2);
  expect(inventory.cards.map((card) => card.sourceJobId)).toEqual(["31", "32"]);
  const jobs = await http.read(inventory);
  for (const id of ["31", "32"]) {
    const job = jobs.find((job) => job.sourceJobId === id);
    for (const part of [
      "About Replica Labs.",
      `Build service ${id}.`,
      "TypeScript experience.",
      "Flexible hours.",
    ])
      expect(job?.description).toContain(part);
  }
  http.verifyRequests();
});

it("merges Rippling location rows into one complete posting and fetches its detail once", async () => {
  const url = rippling + "/r1";
  const locations = ["Berlin, DE", "Remote - EU"];
  const http = await replica({
    [`GET ${ripplingApi}`]: [...locations, locations[0]].map((label) => ({
      uuid: "r1",
      name: title,
      url,
      workLocation: { label },
    })),
    [`GET ${ripplingApi}/r1`]: {
      uuid: "r1",
      name: title,
      url,
      workLocations: locations,
      companyName: employer,
      description: { company: "About Replica Labs.", role: body },
      activeJobApplication: true,
    },
  });
  const inventory = await http.collect("rippling", rippling);
  expect(inventory.cards).toMatchObject([
    { url, locationHint: "Berlin, DE; Remote - EU" },
  ]);
  const [job] = await http.read(inventory);
  expect(job?.description).toContain(body);
  expect(job?.description).toContain("About Replica Labs.");
  http.verifyRequests();
});

it("uses Workday and Workable JSON search POSTs and structured detail GETs", async () => {
  const wdApi = workday + "/wday/cxs/replica/Careers";
  const http = await replica({
    [`POST ${wdApi}/jobs`]: {
      total: 1,
      jobPostings: [
        {
          title,
          externalPath: "/job/Berlin/Engineer_41",
          locationsText: "Berlin",
          bulletFields: ["REQ41"],
        },
      ],
    },
    [`GET ${wdApi}/job/Berlin/Engineer_41`]: {
      jobPostingInfo: {
        title,
        jobReqId: "REQ41",
        jobDescription: body,
        location: "Berlin",
        canApply: true,
        posted: true,
      },
      hiringOrganization: { name: employer },
    },
    [`POST ${workable}/api/v3/accounts/replica/jobs`]: {
      total: 1,
      results: [{ title, shortcode: "WK42", location: { city: "Berlin" } }],
    },
    [`GET ${workable}/api/v1/accounts/replica`]: { name: employer },
    [`GET ${workable}/api/v2/accounts/replica/jobs/WK42`]: {
      title,
      shortcode: "WK42",
      description: body,
      state: "published",
      location: { city: "Berlin" },
    },
  });
  for (const [provider, board, sourceJobId] of [
    ["workday", workday + "/en-US/Careers", "REQ41"],
    ["workable", workable + "/replica", "WK42"],
  ] as const) {
    const inventory = await http.collect(provider, board);
    const jobs = await http.read(inventory);
    expect(jobs).toMatchObject([{ title, sourceJobId, company: employer }]);
    expect(jobs[0]?.description).toContain(body);
  }
  expect(
    http.requests
      .filter((r) => r.route.startsWith("POST"))
      .map((r) => JSON.parse(r.body) as unknown),
  ).toEqual([{ appliedFacets: {}, limit: 20, offset: 0, searchText: "" }, {}]);
  http.verifyRequests();
});

it.each([404, 410, 500, 503])(
  "distinguishes removal from outages on SmartRecruiters, Rippling and BambooHR (HTTP %i)",
  async (status) => {
    const http = await replica({
      [`GET ${smartApi}/51`]: status,
      [`GET ${ripplingApi}/r2`]: status,
      [`GET ${bamboo}/74/detail`]: status,
    });
    for (const [provider, requestedUrl] of [
      ["smartrecruiters", smart + "/51-engineer"],
      ["rippling", rippling + "/r2/apply"],
      ["bamboohr", bamboo + "/74"],
    ] as const) {
      const probe = await probeStructuredAtsPosting(http, requestedUrl);
      expect(probe).toMatchObject(
        status === 404 || status === 410
          ? {
              status: "unavailable",
              evidence: {
                provider,
                requestedUrl,
                reason: "http_not_found",
                status,
              },
            }
          : { status: "error", provider, requestedUrl, httpStatus: status },
      );
    }
    http.verifyRequests();
  },
);

it.each([404, 410])(
  "treats HTTP %i on a catalog as a retrieval failure",
  async (status) => {
    const http = await replica({
      [`GET ${pinpoint}postings.json`]: status,
      [`GET ${recruitee}api/offers/`]: status,
      [`GET ${personio}xml`]: status,
      [`GET ${bamboo}/74/detail`]: { result: { jobOpening: null } },
      [`GET ${bamboo}/list`]: status,
    });
    for (const url of [
      pinpoint + "postings/p1",
      recruitee + "o/platform",
      personio + "job/42",
      bamboo + "/74",
    ]) {
      expect(await probeStructuredAtsPosting(http, url)).toMatchObject({
        status: "error",
        httpStatus: status,
        requestedUrl: url,
      });
    }
    http.verifyRequests();
  },
);

it("keeps catalog and posting identity failures distinct from removal over HTTP", async () => {
  const http = await replica({
    [`GET ${recruitee}api/offers/`]: { offers: [{ id: 1, title }] },
    [`GET ${bamboo}/74/detail`]: {
      result: { jobOpening: { id: 42, jobOpeningStatus: "Closed" } },
    },
    [`GET ${bamboo}/75/detail`]: { result: { jobOpening: null } },
    [`GET ${bamboo}/list`]: {
      meta: { totalCount: 0 },
      result: [{ id: 42, jobOpeningName: title }],
    },
  });
  for (const url of [
    recruitee + "o/platform",
    bamboo + "/74",
    bamboo + "/75",
  ]) {
    expect(await probeStructuredAtsPosting(http, url)).toMatchObject({
      status: "error",
    });
  }
  http.verifyRequests();
});

it("reports unlisted Pinpoint and unpublished Recruitee postings despite retained full text", async () => {
  const http = await replica({
    [`GET ${pinpoint}postings.json`]: { data: [hiddenPinpoint] },
    [`GET ${recruitee}api/offers/`]: { offers: [draftOffer] },
  });
  for (const [provider, requestedUrl] of [
    ["pinpoint", hiddenPinpoint.url],
    ["recruitee", draftOffer.careers_url + "/c/new"],
  ] as const) {
    const result = await probeStructuredAtsPosting(http, requestedUrl);
    expect(result).toMatchObject({
      status: "unavailable",
      evidence: { provider, requestedUrl, reason: "not_listed" },
    });
    if (result.status === "unavailable")
      expect(result.evidence.detail).toContain(
        "marked this posting unlisted/unpublished",
      );
  }
  http.verifyRequests();
});

it("reads BambooHR summaries and separate posting bodies without tabs or model calls", async () => {
  const rows = [
    {
      id: "74",
      jobOpeningName: title,
      atsLocation: { city: "Berlin", country: "Germany" },
      isRemote: true,
    },
    {
      id: 75,
      jobOpeningName: "Engineer (Fully remote)",
      location: { city: "Remote", state: "OR" },
      isRemote: null,
      locationType: "1",
    },
  ];
  const http = await replica({
    [`GET ${bamboo}/list`]: { meta: { totalCount: 2 }, result: rows },
    ...Object.fromEntries(
      rows.map((row) => [
        `GET ${bamboo}/${row.id}/detail`,
        {
          result: {
            jobOpening: {
              ...row,
              jobOpeningStatus: "Open",
              jobOpeningShareUrl: bamboo + "/" + row.id,
              description: `<p>${body}</p><p>Build &amp; <b>deploy.</b></p>`,
            },
          },
        },
      ]),
    ),
  });
  const inventory = await http.collect("bamboohr", bamboo);
  expect(http.requests).toHaveLength(1);
  expect(inventory.cards).toMatchObject([
    { url: bamboo + "/74", locationHint: "Berlin, Germany" },
    { url: bamboo + "/75", locationHint: "Remote, OR" },
  ]);
  for (const card of inventory.cards) expect(card.listingText).toBeUndefined();
  const jobs = await http.read(inventory);
  expect(jobs.find((job) => job.sourceJobId === "74")).toMatchObject({
    company: employer,
    location: "Berlin, Germany",
    workModes: ["remote"],
  });
  expect(jobs.find((job) => job.sourceJobId === "75")).toMatchObject({
    company: employer,
    location: "Remote, OR",
    workModes: [],
  });
  for (const job of jobs) {
    expect(job.description).toContain(body);
    expect(job.description).toContain("Build & deploy.");
    expect(job.description).not.toContain("<b>");
  }
  http.verifyRequests();
});

it.each([
  "<html>Sign in</html>",
  { meta: { totalCount: 1 }, result: [null] },
  { meta: { totalCount: 1 }, result: [{ id: "75", jobOpeningName: "" }] },
  { meta: { totalCount: 2 }, result: [{ id: "75", jobOpeningName: title }] },
])(
  "cannot infer a closed BambooHR job from an invalid or partial catalog %#",
  async (list) => {
    const http = await replica({
      [`GET ${bamboo}/74/detail`]: { result: { jobOpening: null } },
      [`GET ${bamboo}/list`]: list,
    });
    expect(await probeStructuredAtsPosting(http, bamboo + "/74")).toMatchObject(
      {
        status: "error",
        provider: "bamboohr",
      },
    );
    http.verifyRequests();
  },
);

it("distinguishes an HTML BambooHR detail response from explicit closure and confirmed absence", async () => {
  const http = await replica({
    [`GET ${bamboo}/74/detail`]: "<html>Sign in</html>",
    [`GET ${bamboo}/75/detail`]: {
      result: { jobOpening: { jobOpeningStatus: "Filled" } },
    },
    [`GET ${bamboo}/76/detail`]: { result: { jobOpening: null } },
    [`GET ${bamboo}/list`]: {
      meta: { totalCount: 1 },
      result: [{ id: "74", jobOpeningName: title }],
    },
  });
  expect(await probeStructuredAtsPosting(http, bamboo + "/74")).toMatchObject({
    status: "error",
  });
  for (const id of ["75", "76"]) {
    const requestedUrl = bamboo + "/" + id;
    expect(await probeStructuredAtsPosting(http, requestedUrl)).toMatchObject({
      status: "unavailable",
      evidence: { provider: "bamboohr", requestedUrl, reason: "not_listed" },
    });
  }
  http.verifyRequests();
});
