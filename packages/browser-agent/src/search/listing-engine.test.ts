import { describe, expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  DiscoveryPageReadError,
  JobDetailSchema,
  type ListingCard,
  type SeenListingCard,
} from "@nestor/contracts";
import {
  buildRoleScreenWorkPlaces,
  collectSource,
  listingInventoryReady,
  fitJobs,
  readListings,
  roleGoalsKey,
  screenCards,
  selectRelevantDirectories,
} from "./listing-engine";
import { SHARED_WORK_ELIGIBILITY_RULES } from "../shared-eligibility";
import {
  readInventoryHtml,
  readListingHtml,
  listingSignInRequired,
} from "./listing-html";
import { htmlToPlainText } from "./listing-detail-extraction";
import { publicBoardFeed } from "./public-board-feed";
import type { LLMClient } from "../agent/contracts";

const source = {
  id: "source",
  label: "Board brand",
  url: "https://board.example/",
};
const card = (title: string, id = title): ListingCard => ({
  title,
  url: `https://board.example/${id}`,
  text: `${title}\nReal Employer\nBerlin · Part-time`,
  cardFingerprint: id,
  sourceId: source.id,
  sourceLabel: source.label,
});

test("structured search reads all visible frame facts in parts and recovers an input-limit rejection", async () => {
  const visibleText =
    "Visible frame requirement. ".repeat(4000) + "FINAL VISIBLE REQUIREMENT";
  let calls = 0;
  let id = "";
  let offset: number | null = null;
  let exact = "";
  const client: LLMClient = {
    chatWithTools: (messages, tools) => {
      calls++;
      if (calls === 1)
        return Promise.reject(
          Error(
            "Upstream request failed: [invalid_request_error] Input too long",
          ),
        );
      expect(
        tools.some((tool) => tool.function.name === "read_context_part"),
      ).toBe(true);
      const last = messages.at(-1)!;
      if (last.role === "tool") {
        const part = JSON.parse(last.content) as {
          text: string;
          nextOffset: number | null;
        };
        exact += part.text;
        offset = part.nextOffset;
      } else {
        const content = messages.find((message) =>
          message.content.includes("Exact content in ordered parts"),
        )!.content;
        id = /parts: ([^;]+);/u.exec(content)![1]!;
        offset = Number(/characters 0\.\.(\d+)/u.exec(content)![1]);
        exact = content.slice(content.indexOf("\n") + 1);
      }
      if (offset !== null)
        return Promise.resolve({
          toolCalls: [
            {
              id: `part-${calls}`,
              type: "function",
              function: {
                name: "read_context_part",
                arguments: JSON.stringify({ id, offset }),
              },
            },
          ],
        });
      const facts = JSON.parse(exact) as {
        listings: { pageText: string; description?: string }[];
      };
      expect(facts.listings[0].pageText).toBe(visibleText);
      // The body is this page text; it is sent once.
      expect(facts.listings[0]).not.toHaveProperty("description");
      expect(exact).not.toContain("HIDDEN_SOURCE");
      return Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: "Engineer",
              company: "Employer",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: null,
              seniority: null,
              salaryText: null,
              closed: false,
            },
          ],
        }),
      });
    },
  };
  const result = await readListings({
    client,
    lane: "browser",
    cards: [card("Engineer")],
    readPage: () =>
      Promise.resolve({
        html: "<main><h1>Engineer</h1><p>Old parser text</p><script>HIDDEN_SOURCE</script></main>",
        finalUrl: card("Engineer").url,
        visibleText,
      }),
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0].description).toBe(visibleText);
  expect(calls).toBeGreaterThan(3);
});

function metadataClient(
  company = "Real Employer",
  location = "Remote, Worldwide",
  workModes: string[] = ["remote"],
  fullListingRead = true,
) {
  return {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const data = JSON.parse(String(messages[1].content)) as {
        listings: {
          id: number;
          title: string;
          links: { label: string; url: string }[];
        }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          jobs: data.listings.map(({ id, title, links }) => ({
            id,
            title,
            company,
            location,
            workModes,
            fullListingRead,
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            closed: false,
            applyUrl:
              links.find(
                (link) => link.label === "Apply now" || link.label === "Apply",
              )?.url ?? null,
          })),
        }),
      });
    }),
  };
}

test.each(["http", "browser"] as const)(
  "the %s listing read retains the places behind a tooltip even if the reader only reports the count",
  async (lane) => {
    const client = metadataClient("Real Employer", "3 Locations");
    const html = `<main><h1>Engineer</h1>
      <span data-bs-toggle="tooltip" data-html="true"
        title="&lt;div&gt;Dublin, IRL&lt;/div&gt;&lt;div&gt;Lisbon, PRT&lt;/div&gt;&lt;div&gt;Zürich, CHE&lt;/div&gt;">3 Locations</span>
      <span hidden title="Hidden text">Other</span>
      <p>Build platform tools.</p></main>`;
    const result = await readListings({
      cards: [card("Engineer")],
      lane,
      client,
      readPage: (url) =>
        Promise.resolve({
          html:
            lane === "browser"
              ? html.replace("title=", "data-bs-original-title=")
              : html,
          finalUrl: url,
          ...(lane === "browser"
            ? {
                visibleText:
                  "Engineer\n3 Locations\nBuild platform tools.\nAdditional frame content: Maintain high-availability services across regions and support the on-call team.",
              }
            : {}),
        }),
    });
    const request = client.chatWithTools.mock.calls[0][0][1].content;
    const saved = result.jobs[0];
    expect(saved.location).toBe("3 Locations");
    if (lane === "browser")
      expect(saved.description).toContain("Additional frame content");
    for (const evidence of [request, saved.description]) {
      expect(evidence).toContain("Dublin, IRL · Lisbon, PRT · Zürich, CHE");
      expect(evidence).not.toContain("Hidden text");
      expect(evidence).not.toContain("<div>");
    }
  },
);

test.each(["&#x2B;", "&#43;", "&plus;"])(
  "HTML-encoded %s in a JSON-LD type keeps inventory, duties and page metadata readable",
  async (plus) => {
    const listing = card("Engineer", "jobs/45");
    const client = metadataClient();
    const record = {
      "@type": "JobPosting",
      title: listing.title,
      hiringOrganization: { name: "Real Employer" },
      url: listing.url,
      description: "<p>Develop secure integrations with C++.</p>",
      datePosted: "2026-12-08",
      validThrough: "2027-01-01",
    };
    const script =
      '<script type="application/ld' +
      plus +
      'json">' +
      JSON.stringify({ "@graph": [record] }) +
      "</script>";
    expect(readInventoryHtml(script, source.url, source).cards).toMatchObject([
      { url: listing.url, title: listing.title },
    ]);
    expect(readListingHtml(script, listing.title).renderSuggested).toBe(false);
    const result = await readListings({
      cards: [listing],
      lane: "http",
      client,
      readPage: (url) =>
        Promise.resolve({
          html: script + '<main></main><script src="/app.js"></script>',
          finalUrl: url,
        }),
    });
    expect(result.failures).toEqual([]);
    expect(result.jobs).toMatchObject([
      {
        description: "Develop secure integrations with C++.",
        postedAt: "2026-12-08T00:00:00.000Z",
      },
    ]);
    const request = JSON.parse(
      client.chatWithTools.mock.calls[0][0][1].content,
    ) as unknown;
    expect(request).toMatchObject({
      listings: [
        {
          published: {
            company: "Real Employer",
            postedAt: "2026-12-08T00:00:00.000Z",
            validThrough: "2027-01-01T00:00:00.000Z",
          },
        },
      ],
    });
  },
);

test.each(["http", "browser"] as const)(
  "the %s reader sees a description published in the head of a script shell, once, and decides completeness",
  async (lane) => {
    const listing = card("Engineer");
    const description =
      "Build APIs & tools.\n\nRequirements: SQL and Go.\nBenefits: annual leave.";
    const html =
      "<title>Engineer at Real Employer</title>" +
      [
        'name="description"',
        'property="og:description"',
        'property="twitter:description"',
      ]
        .map(
          (attr) =>
            '<meta content="' +
            description.replace("&", "&amp;") +
            '" ' +
            attr +
            ">",
        )
        .join("") +
      '<main></main><script src="/app.js"></script>';
    const client = metadataClient();
    const input = {
      cards: [listing],
      lane,
      continueInBrowser: lane === "browser",
      client,
      readPage: (url: string) => Promise.resolve({ html, finalUrl: url }),
    };
    const result = await readListings(input);
    expect(result.jobs).toMatchObject([
      { description, facts: { fullListingRead: true } },
    ]);
    const request = JSON.parse(
      client.chatWithTools.mock.calls[0][0][1].content,
    ) as unknown;
    expect(request).toMatchObject({
      listings: [{ metaDescriptions: [description] }],
    });
    const preview = await readListings({
      ...input,
      client: metadataClient("Employer", "Europe", [], false),
    });
    expect(preview.jobs).toEqual([]);
    expect(preview.failures).toMatchObject([
      { url: listing.url, requiresBrowser: true },
    ]);
  },
);

test("duty screening and the later detail read share a page with only a published description", async () => {
  const listing = card("Engineer");
  const description = "Design, test and maintain distributed services.";
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValueOnce({ content: '{"keep":{"0":2}}' })
    .mockResolvedValueOnce({ content: '{"keep":{"0":1}}' });
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      html:
        '<meta property="og:description" content="' +
        description +
        '"><main></main>',
      finalUrl: url,
    }),
  );
  const screened = await screenCards({
    cards: [listing],
    goals: {
      targetRoles: ["Software Engineer"],
      relatedRoles: [],
      strategy: "target_roles",
    },
    client: { chatWithTools },
    readPage,
  });
  expect(chatWithTools.mock.calls[1][0][1].content).toContain(description);
  const result = await readListings({
    cards: screened.related,
    client: metadataClient(),
    readPage,
  });
  expect(result.jobs[0]?.description).toBe(description);
  expect(readPage).toHaveBeenCalledOnce();
});

test("a rendered non-vacancy decision does not claim a complete read or override the reader's interaction decision", async () => {
  const listing = card("Engineer");
  const client = metadataClient();
  client.chatWithTools.mockResolvedValueOnce({
    content: JSON.stringify({
      jobs: [
        {
          id: 0,
          title: "",
          company: "",
          location: "",
          workModes: [],
          sourceJobId: null,
          employmentType: null,
          seniority: null,
          salaryText: null,
          isListing: false,
          fullListingRead: false,
          requiresInteraction: false,
        },
      ],
    }),
  });
  const result = await readListings({
    cards: [listing],
    client,
    lane: "browser",
    continueInBrowser: true,
    readPage: (url) =>
      Promise.resolve({ html: "<main>Company blog</main>", finalUrl: url }),
  });
  expect(result.jobs).toEqual([]);
  expect(result.failures).toEqual([
    {
      url: listing.url,
      reason:
        "The reader did not identify the requested vacancy on the page it received.",
    },
  ]);
});

test("an HTTP detail page with only a preview goes to the browser without a full-read claim", async () => {
  const requested = card("Backend Engineer");
  const client = metadataClient("Employer", "Europe", ["remote"], false);
  const readPage = () =>
    Promise.resolve({
      finalUrl: requested.url,
      html: "<main><h1>Backend Engineer</h1><p>Backend Engineer at Employer. Sign in for the full description.</p></main>",
    });
  const request = { cards: [requested], client, readPage };
  const deferred = await readListings({ ...request, lane: "http" });
  expect(deferred.jobs).toEqual([]);
  expect(deferred.failures).toMatchObject([
    { url: requested.url, requiresBrowser: true },
  ]);
  const afterBrowser = await readListings({ ...request, lane: "browser" });
  expect(afterBrowser.jobs).toMatchObject([
    { url: requested.url, facts: { fullListingRead: false } },
  ]);
});

test("the model sees a closed listing's landed board and keeps the requested identity as closed", async () => {
  const requested = card("Backend Engineer");
  const finalUrl = "https://employer.example/board";
  const client = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const data = JSON.parse(String(messages[1].content)) as {
        listings: { url: string; finalUrl: string; pageText: string }[];
      };
      expect(data.listings[0]).toMatchObject({ url: requested.url, finalUrl });
      expect(data.listings[0].pageText).toContain(
        "The job you are looking for is no longer open",
      );
      return Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: requested.title,
              company: "Employer",
              location: "",
              workModes: [],
              sourceJobId: null,
              employmentType: null,
              seniority: null,
              salaryText: null,
              closed: true,
              isListing: true,
            },
          ],
        }),
      });
    }),
  };
  const result = await readListings({
    cards: [requested],
    client,
    readPage: () =>
      Promise.resolve({
        finalUrl,
        html: '<main><h1>Open jobs</h1><p>The job you are looking for is no longer open</p><a href="/other">Another vacancy</a></main>',
      }),
  });
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    url: requested.url,
    hiddenReason: "Closed: this vacancy is no longer accepting applications.",
  });
});

test("card location restrictions and separate posting notes survive a complete listing read", async () => {
  const listing = {
    ...card("Backend Engineer"),
    locationHint: "Croatia",
    text: "Backend Engineer · Hiring only in Croatia",
  };
  const duties = "Maintain the employer's APIs and data services.";
  const notes =
    "Candidates must reside in Croatia. We do not sponsor work permits.";
  const client = metadataClient();
  client.chatWithTools.mockImplementationOnce((messages) => {
    expect(messages[1]?.content).toContain(notes);
    return Promise.resolve({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: listing.title,
            company: "Employer",
            location: "Remote",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            fullListingRead: true,
            descriptionSupplement: notes,
          },
        ],
      }),
    });
  });
  const result = await readListings({
    cards: [listing],
    client,
    readPage: () =>
      Promise.resolve({
        finalUrl: listing.url,
        html:
          "<main><article><h1>Backend Engineer</h1><p>" +
          duties +
          "</p></article><aside><h2>Where we hire</h2><p>" +
          notes +
          "</p></aside></main>",
      }),
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0]?.description).toContain(duties);
  expect(result.jobs[0]?.description).toContain(notes);
  expect(result.jobs[0]?.facts).toMatchObject({
    listingLocation: listing.locationHint,
    listingCardText: `${listing.text}\n\nListing card location: Croatia`,
    fullListingRead: true,
  });
});

test("a cached full body keeps conflicting inventory, detail and visible work requirements", async () => {
  const listing = card("Backend Engineer", "7");
  const posting = {
    "@type": "JobPosting",
    title: listing.title,
    url: listing.url,
    jobLocationType: "TELECOMMUTE",
  };
  const script = (country: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      ...posting,
      applicantLocationRequirements: { name: country },
    })}</script>`;
  const [inventory] = readInventoryHtml(
    script("Uruguay"),
    source.url,
    source,
  ).cards;
  const listingText = "100% Remote. Build the engineering platform.";
  const notes = "Argentina only\nTime zone: UTC−3\nTravel: 10%";
  const html = `${script("Argentina")}<main><article>${listingText}</article>
    <aside><div>Argentina only</div><div>Time zone: UTC−3</div><div>Travel: 10%</div></aside>
    </main>`;
  const client = metadataClient();
  client.chatWithTools.mockImplementationOnce((messages) => {
    expect(messages[0].content).toContain("Even when fullListingRead=true");
    expect(messages[0].content).toContain("travel, time zones");
    for (const field of [
      "hiringPlaceEvidence",
      "timeZoneEvidence",
      "travelEvidence",
    ])
      expect(messages[0].content).toContain(`"${field}":string|null`);
    const { listings } = JSON.parse(messages[1].content) as {
      listings: { pageText: string; published: unknown; card: string }[];
    };
    expect(listings[0].card).toContain("Uruguay");
    for (const note of notes.split("\n"))
      expect(listings[0].pageText).toContain(note);
    expect(listings[0].published).toMatchObject({
      location: "Remote (Argentina)",
      applicantLocationRequirements: { name: "Argentina" },
      jobLocationType: "TELECOMMUTE",
    });
    return Promise.resolve({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: listing.title,
            company: "Employer",
            location: "Argentina",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            fullListingRead: true,
            hiringPlaceEvidence: "Argentina only",
            timeZoneEvidence: "Time zone: UTC−3",
            travelEvidence: "Travel: 10%",
            descriptionSupplement: null,
          },
        ],
      }),
    });
  });
  const readPage = vi.fn(() => Promise.reject(new Error("Already read")));
  const result = await readListings({
    cards: [
      {
        ...inventory,
        listingPage: { html, finalUrl: listing.url },
        listingText,
      },
    ],
    client,
    readPage,
  });
  expect(result.failures).toEqual([]);
  expect(readPage).not.toHaveBeenCalled();
  const [job] = result.jobs;
  expect(job?.location).toBe("Argentina");
  expect(job?.description).toBe(listingText);
  expect(job?.facts?.listingCardText).toContain(
    "Listing hiring place: Argentina only",
  );
  expect(job?.facts?.listingCardText).toContain(
    "Listing time zone: Time zone: UTC−3",
  );
  expect(job?.facts?.listingCardText).toContain("Listing travel: Travel: 10%");
  expect(job).not.toHaveProperty("hiringPlaceEvidence");
  expect(job?.facts?.listingCardText).toContain(
    'Inventory JobPosting: {"applicantLocationRequirements":{"name":"Uruguay"}',
  );
  expect(job?.facts?.listingCardText).toContain(
    'Detail JobPosting: {"applicantLocationRequirements":{"name":"Argentina"}',
  );
});

test("rendered repeat reads replace each labeled quote while keeping the full body", async () => {
  const listing = {
    ...card("Engineer", "7"),
    listingText: "Cached preview",
    listingPage: {
      html: "<main>Cached preview</main>",
      finalUrl: "https://board.example/7",
    },
  };
  const duties =
    "100% Remote. Build and maintain payment services. Own deployment tooling and production reliability. Work with engineering teams on incident response.";
  const current = {
    hiringPlaceEvidence: "Hiring locations\nArgentina only",
    timeZoneEvidence: "Hiring time zone: UTC−3",
    travelEvidence: "Quarterly travel",
  };
  const readPage = vi.fn(() =>
    Promise.resolve({
      finalUrl: listing.url,
      html: `<main><article><h1>Engineer</h1><p>${duties}</p></article></main>`,
      visibleText: [
        listing.title,
        duties,
        ...Object.values(current),
        "No sponsorship",
      ].join("\n"),
    }),
  );
  const client = metadataClient();
  client.chatWithTools.mockImplementation((messages) => {
    const { listings } = JSON.parse(messages[1].content) as {
      listings: { pageText: string }[];
    };
    for (const value of Object.values(current))
      expect(listings[0].pageText).toContain(value);
    return Promise.resolve({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: listing.title,
            company: "Employer",
            location: "Argentina",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            fullListingRead: true,
            ...current,
            descriptionSupplement: "No sponsorship",
          },
        ],
      }),
    });
  });
  const read = async () => {
    const { jobs, failures } = await readListings({
      cards: [listing],
      client,
      readPage,
      lane: "browser",
      continueInBrowser: true,
    });
    expect(failures).toEqual([]);
    expect(jobs[0].description).toBe(
      `Engineer\n\n${duties}\n\nListing page metadata:\nNo sponsorship`,
    );
    return jobs[0].facts?.listingCardText;
  };
  const original = await read();
  expect(original).toContain(
    "Listing hiring place: Hiring locations Argentina only",
  );
  current.hiringPlaceEvidence = "Hiring locations\nArgentina or Uruguay";
  current.timeZoneEvidence = "Overlap 10:00–13:00 UTC";
  current.travelEvidence = "Annual travel";
  const revised = await read();
  expect(revised).toContain(
    "Listing hiring place: Hiring locations Argentina or Uruguay",
  );
  expect(revised).toContain("Listing time zone: Overlap 10:00–13:00 UTC");
  expect(revised).toContain("Listing travel: Annual travel");
  expect(revised).not.toContain("Argentina only");
  expect(await read()).toBe(revised);
  expect(readPage).toHaveBeenCalledTimes(3);
});

test("a complete reread can remove the last labeled restriction when the card repeats the body", async () => {
  const listing = { ...card("Engineer", "7"), text: "Engineer" };
  const result = await readListings({
    cards: [listing],
    client: metadataClient(),
    readPage: () =>
      Promise.resolve({
        html: "<main><h1>Engineer</h1><p>Build APIs.</p></main>",
        finalUrl: listing.url,
      }),
  });
  expect(result.jobs[0].facts).toMatchObject({
    fullListingRead: true,
    listingCardText: "",
  });
});

test("a visible byline leaves the full published body available alongside the sidebar", async () => {
  const listing = card("Engineer", "7");
  const description =
    "Own the deployment tools. Work with our infrastructure team.";
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: listing.title,
    description,
    jobLocation: "Remote",
    applicantLocationRequirements: { name: "Argentina" },
    jobLocationType: "TELECOMMUTE",
  })}</script><main><h1>Engineer</h1><p>100% Remote</p><aside>Argentina only</aside></main>`;
  const client = metadataClient();
  const result = await readListings({
    cards: [listing],
    client,
    readPage: () =>
      Promise.resolve({ html, finalUrl: listing.url, visibleText: "" }),
  });
  expect(result.failures).toEqual([]);
  const input = client.chatWithTools.mock.calls[0][0][1].content;
  expect(input).toContain("Argentina only");
  expect(input).toContain(description);
  expect(result.jobs[0].description).toContain("100% Remote");
  expect(result.jobs[0].description).toContain(description);
  expect(result.jobs[0].facts?.listingCardText).toContain(
    'Detail JobPosting: {"jobLocation":"Remote","applicantLocationRequirements":{"name":"Argentina"},"jobLocationType":"TELECOMMUTE"}',
  );
});

test("complete provider reads retain the original card and provider facts together", async () => {
  const listing = {
    ...card("Engineer", "1"),
    text: "Engineer · Berlin only",
    locationHint: "Berlin",
    listingText: "Build APIs from home.",
    providerFacts: {
      company: "Employer",
      location: "Remote in Germany",
      workModes: ["remote"] as const,
      employmentType: null,
      salaryText: null,
      postedAt: null,
      applyUrl: null,
      facts: {
        listingCardText: "Travel: Twice a month to Munich",
        listingLocation: "Bavaria",
      },
    },
  };
  const client = metadataClient();
  const readPage = vi.fn(() => Promise.reject(new Error("Provider complete")));
  const { jobs } = await readListings({ cards: [listing], client, readPage });
  expect(readPage).not.toHaveBeenCalled();
  expect(client.chatWithTools).not.toHaveBeenCalled();
  expect(jobs[0]?.location).toBe("Remote in Germany");
  expect(jobs[0]?.facts?.listingLocation).toBe("Berlin");
  const evidence = jobs[0]?.facts?.listingCardText;
  expect(evidence).toContain(listing.text);
  expect(evidence).toContain("Provider card: Travel: Twice a month to Munich");
  expect(evidence).toContain("Listing card location: Berlin");
  expect(evidence).toContain("Provider card location: Bavaria");
  expect(evidence).toContain("Provider location: Remote in Germany");
});

test.each([
  [
    "Remote OK",
    "<nav>Remote jobs by category</nav><aside>Upgrade your account</aside>",
    "Upgrade your account",
  ],
  [
    "Remotive",
    '<link rel="stylesheet" href="/site.css"><div role="banner">BLACK FRIDAY</div>',
    "BLACK FRIDAY",
  ],
  [
    "Working Nomads",
    "<footer>Get the premium jobs newsletter</footer>",
    "Get the premium jobs newsletter",
  ],
])(
  "stores the %s listing body without rendered page chrome",
  async (_board, chrome, promotion) => {
    const listing = card("Backend Engineer");
    const duties =
      "Build and maintain the API for a growing product. Own production reliability and help the team improve its deployment workflow.";
    const result = await readListings({
      cards: [listing],
      lane: "browser",
      client: metadataClient(),
      readPage: (url) =>
        Promise.resolve({
          finalUrl: url,
          html: `<main>${chrome}<article><h1>${listing.title}</h1><p>${duties}</p></article></main>`,
          visibleText: `All jobs\n${listing.title}\n${duties}\n${promotion}\n<link rel="stylesheet" href="/site.css">`,
        }),
    });
    expect(result.failures).toEqual([]);
    expect(result.jobs[0]?.description).toBe(`${listing.title}\n\n${duties}`);
  },
);

test("cleans rendered text when a client-rendered listing has no HTML body", async () => {
  const listing = card("Backend Engineer");
  const result = await readListings({
    cards: [listing],
    lane: "browser",
    client: metadataClient(),
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: `<main><h1>${listing.title}</h1><div id="app"></div></main><script src="/app.js"></script>`,
        visibleText:
          '&lt;link rel="stylesheet" href="/site.css"&gt;\n<nav>All jobs</nav><p>Build reliable APIs.</p><script>promo()</script><footer>Upgrade now</footer>',
      }),
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0]?.description).toBe("Build reliable APIs.");
});

test("keeps the browser's security-check result through inventory fallback", async () => {
  const navigateFallback = vi.fn(() =>
    Promise.resolve({
      cards: [],
      pagesRead: 1,
      complete: false,
      needsYou: true,
      blockedBy: "security_check" as const,
      notes: ["Cloudflare asked for browser verification."],
    }),
  );
  const result = await collectSource({
    source: { ...source, url: "https://himalayas.app/jobs" },
    lane: "browser",
    readPage: (url) =>
      Promise.resolve({
        html: "<title>Just a moment...</title><main>Verifying you are human</main>",
        finalUrl: url,
      }),
    navigateFallback,
  });
  expect(navigateFallback).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ needsYou: true, blockedBy: "security_check" });
});

test("the model can keep a login link's real listing destination without storing the login wall as its URL", async () => {
  const listingUrl = "https://board.example/job/123";
  const login = `https://board.example/auth/login?destination=${encodeURIComponent("/job/123")}`;
  const client = metadataClient();
  client.chatWithTools.mockResolvedValueOnce({
    content: JSON.stringify({
      jobs: [
        {
          id: 0,
          title: "Backend Engineer",
          company: "Employer",
          location: "Europe",
          workModes: [],
          fullListingRead: true,
          sourceJobId: null,
          employmentType: null,
          seniority: null,
          salaryText: null,
          canonicalUrl: listingUrl,
          applyUrl: null,
        },
      ],
    }),
  });
  const result = await readListings({
    cards: [{ ...card("Backend Engineer"), url: login }],
    client,
    readPage: () =>
      Promise.resolve({
        html: "<main><h1>Backend Engineer</h1><p>Employer's complete vacancy text.</p></main>",
        finalUrl: login,
      }),
  });
  expect(result.jobs[0]).toMatchObject({ url: listingUrl, applyUrl: null });
});

test("one malformed metadata row never loses a complete sibling listing", async () => {
  const client = metadataClient();
  client.chatWithTools.mockResolvedValueOnce({
    content: JSON.stringify({
      jobs: [
        {
          id: 0,
          title: "Backend Engineer",
          company: "Employer",
          location: "Europe",
          workModes: [],
          fullListingRead: true,
          sourceJobId: null,
          employmentType: null,
          seniority: null,
          salaryText: null,
        },
        { id: 1, title: 123 },
      ],
    }),
  });
  const cards = [
    card("Backend Engineer", "one"),
    card("Platform Engineer", "two"),
  ];
  const result = await readListings({
    cards,
    client,
    readPage: (url) =>
      Promise.resolve({
        html: "<main><h1>Engineer</h1><p>Full listing duties and requirements.</p></main>",
        finalUrl: url,
      }),
  });
  expect(result.jobs.map((job) => job.url)).toEqual([cards[0].url]);
  expect(result.failures).toMatchObject([
    { url: cards[1].url, requiresBrowser: true },
  ]);
});

test("an unusual title the model asks to read is judged with its full duties and its page is reused", async () => {
  const cards = [card("Trend Steward"), card("Metrics Caretaker")];
  const pages = new Map(
    cards.map((row) => [
      row.url,
      {
        html: `<article><h1>${row.title}</h1><p>Analyse revenue with SQL joins, R extracts and Tableau dashboards. Check data quality and report findings to stakeholders. Remote in Germany, part time.</p></article>`,
        finalUrl: row.url,
      },
    ]),
  );
  const readPage = vi.fn((url: string) => Promise.resolve(pages.get(url)!));
  let calls = 0;
  const client: LLMClient = {
    chatWithTools: (messages) => {
      const data = JSON.parse(String(messages[1].content)) as {
        titles?: unknown[][];
        evidenceBlocks: string[];
        listings: { id: number; title: string }[];
      };
      if (data.titles) {
        calls++;
        if (data.titles.every((row) => row[3] === null))
          return Promise.resolve({ content: '{"keep":{"0":2,"1":2}}' });
        for (const row of data.titles)
          expect(
            (row[3] as number[])
              .map((id) => data.evidenceBlocks[id])
              .join("\n"),
          ).toContain("Analyse revenue with SQL joins");
        return Promise.resolve({
          content: JSON.stringify({
            keep: { 0: 1, 1: 1 },
          }),
        });
      }
      return Promise.resolve({
        content: JSON.stringify({
          jobs: data.listings.map((row: { id: number; title: string }) => ({
            id: row.id,
            title: row.title,
            company: "Real Employer",
            location: "Germany",
            workModes: ["remote"],
            fullListingRead: true,
            sourceJobId: null,
            employmentType: "part_time",
            seniority: null,
            salaryText: null,
            closed: false,
          })),
        }),
      });
    },
  };
  const result = await screenCards({
    cards,
    client,
    readPage,
    goals: {
      targetRoles: ["Data Analyst"],
      relatedRoles: [],
      strategy: "wide_net",
    },
  });
  expect(result.related.map((row) => row.url)).toEqual(
    cards.map((row) => row.url),
  );
  expect(result.seen).toEqual([]);
  expect(result.failed).toEqual([]);
  expect(readPage).toHaveBeenCalledTimes(2);
  expect(calls).toBe(2);
  expect(result.related[0].listingPage).toEqual(pages.get(cards[0].url));
  const downstream = vi.fn(() =>
    Promise.reject(new Error("The verified page should be reused")),
  );
  const read = await readListings({
    cards: result.related,
    client,
    readPage: downstream,
  });
  expect(downstream).not.toHaveBeenCalled();
  expect(read.jobs).toHaveLength(2);
});

test("a failed duty read is evidence for the model, not a code-side profession veto", async () => {
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":1}}' }),
    ),
  };
  const result = await screenCards({
    cards: [card("Trend Steward")],
    goals: {
      targetRoles: ["Data Analyst"],
      relatedRoles: [],
      strategy: "wide_net",
    },
    client,
    readPage: () => Promise.reject(new Error("Temporary source failure")),
  });
  expect(result.related).toHaveLength(1);
  expect(result.failed).toEqual([]);
  expect(client.chatWithTools.mock.calls).toHaveLength(1);
});

test.each([{ "0": 1, "1": 0 }, { "keep{": { "0": 1, "1": 0 } }])(
  "B2 retains unambiguous indexed decisions despite a wrong wrapper: %j",
  async (answer) => {
    const cards = [card("Data Quality Assistant"), card("Dental Nurse")];
    const result = await screenCards({
      cards,
      goals: {
        targetRoles: ["Data Analyst"],
        relatedRoles: [],
        strategy: "target_roles",
      },
      client: {
        chatWithTools: vi.fn(() =>
          Promise.resolve({ content: JSON.stringify(answer) }),
        ),
      },
    });
    expect(result.related).toEqual([cards[0]]);
    expect(result.seen.map((row) => row.url)).toEqual([cards[1].url]);
    expect(result.failed).toEqual([]);
  },
);

test.each([
  { issue: "missing", middle: [] },
  { issue: "invalid", middle: [{ index: 1, verdict: "invalid" }] },
  {
    issue: "duplicated",
    middle: [
      { index: 1, verdict: 0 },
      { index: 1, verdict: 1 },
    ],
  },
])(
  "B2 repairs only the $issue screen judgment in a small batch",
  async ({ middle }) => {
    const requests: unknown[][] = [];
    const result = await screenCards({
      cards: [
        card("Research Assistant"),
        card("Dental Nurse"),
        card("Data Quality Assistant"),
      ],
      goals: {
        targetRoles: ["Data Analyst"],
        relatedRoles: [],
        strategy: "target_roles",
      },
      client: {
        chatWithTools: vi.fn(
          (messages: Parameters<LLMClient["chatWithTools"]>[0]) => {
            const titles = (
              JSON.parse(messages[1].content) as { titles: unknown[][] }
            ).titles;
            requests.push(titles);
            return Promise.resolve({
              content: JSON.stringify({
                keep:
                  requests.length === 1
                    ? [
                        { index: 2, verdict: 1 },
                        ...middle,
                        { index: 0, verdict: 1 },
                      ]
                    : [{ index: 0, verdict: 0 }],
              }),
            });
          },
        ),
      },
    });
    expect(requests.map((rows) => rows.length)).toEqual([3, 1]);
    expect(JSON.stringify(requests[1])).toContain("dental nurse");
    expect(result.related.map((row) => row.title)).toEqual([
      "Research Assistant",
      "Data Quality Assistant",
    ]);
    expect(result.seen).toHaveLength(1);
    expect(result.failed).toEqual([]);
  },
);

test("B2 title cache distinguishes actual duties and preserves evidence beyond a short byline", async () => {
  const decisions = new Map<string, boolean>();
  const client = {
    chatWithTools: vi.fn(
      (messages: Parameters<LLMClient["chatWithTools"]>[0]) =>
        Promise.resolve({
          content: JSON.stringify({
            keep: {
              "0": messages[1].content.includes("SQL validation") ? 1 : 0,
            },
          }),
        }),
    ),
  };
  const goals = {
    targetRoles: ["Data Analyst"],
    relatedRoles: [],
    strategy: "target_roles" as const,
  };
  await screenCards({
    client,
    goals,
    decisions,
    cards: [
      { ...card("Research Assistant", "lab"), text: "Laboratory animal care" },
    ],
  });
  const analytical = {
    ...card("Research Assistant", "data"),
    text:
      "Berlin office. ".repeat(24) +
      "SQL validation and recurring reporting duties.",
  };
  const result = await screenCards({
    client,
    goals,
    decisions,
    cards: [analytical],
  });
  expect(result.related).toEqual([analytical]);
  expect(client.chatWithTools).toHaveBeenCalledTimes(2);
});

test.each(["No open positions", "No current vacancies", "0 open jobs"])(
  "an explicit empty HTML inventory is complete: %s",
  async (message) => {
    const navigateFallback = vi.fn(() =>
      Promise.reject(new Error("No navigation needed")),
    );
    const inventory = await collectSource({
      source,
      readPage: () =>
        Promise.resolve({
          finalUrl: source.url,
          html: `<main><h1>Careers</h1><p>${message}</p></main>`,
        }),
      navigateFallback,
    });
    expect(inventory).toMatchObject({
      cards: [],
      pagesRead: 1,
      complete: true,
      emptyConfirmed: true,
      requiresBrowser: false,
    });
    expect(inventory.notes.join(" ")).toContain("all observed pages covered");
    expect(inventory.notes.join(" ")).toContain("1 page address attempted");
    expect(navigateFallback).not.toHaveBeenCalled();
  },
);

test("an empty shell is incomplete and explicit emptiness cannot hide a failed page", async () => {
  const shell = await collectSource({
    source,
    readPage: () =>
      Promise.resolve({
        finalUrl: source.url,
        html: '<main>Loading</main><script>{"message":"No open positions"}</script>',
      }),
  });
  expect(shell.complete).toBe(false);
  expect(shell.emptyConfirmed).not.toBe(true);
  const attempts: string[] = [];
  const failed = await collectSource({
    source,
    readPage: (url) => {
      attempts.push(url);
      return url === source.url
        ? Promise.resolve({
            finalUrl: url,
            html: '<main>No open positions<a rel="next" href="/page/2">Next</a></main>',
          })
        : Promise.reject(new DiscoveryPageReadError(503));
    },
  });
  expect(failed).toMatchObject({
    cards: [],
    complete: false,
    emptyConfirmed: true,
  });
  expect(attempts).toEqual([source.url, "https://board.example/page/2"]);
  expect(failed.notes.join(" ")).toContain("2 page addresses attempted");
  expect(failed.notes.join(" ")).not.toContain("collected from 2 pages");
});

test("browser navigation owns its completion judgment even with an empty inventory", async () => {
  for (const emptyConfirmed of [true, false]) {
    const inventory = await collectSource({
      source,
      readPage: () =>
        Promise.resolve({
          finalUrl: source.url,
          html: '<main>Loading</main><script src="app.js"></script>',
        }),
      navigateFallback: () =>
        Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: true,
          emptyConfirmed,
          notes: emptyConfirmed
            ? ["The site explicitly reports no open positions."]
            : [],
        }),
    });
    expect(inventory.complete).toBe(true);
    expect(
      inventory.notes.join(" ").includes("coverage could not be confirmed"),
    ).toBe(false);
  }
});

test("detail reads retain all visible requirements and interactive controls without parsing script payloads", () => {
  const detail = readListingHtml(
    `<style>.hidden { display:none }</style><script>window.state=${JSON.stringify({ payload: "script-only ".repeat(25000) })}</script><main><article><h1>Engineer</h1><p>First requirement: TypeScript.</p><p>Final requirement: German B1.</p><a href="/apply">Apply</a></article></main>`,
    "Engineer",
  );
  expect(detail.text).toContain("First requirement: TypeScript.");
  expect(detail.text).toContain("Final requirement: German B1.");
  expect(detail.text).not.toContain("script-only");
  expect(detail).toMatchObject({
    detailHeading: true,
    renderSuggested: false,
    hasInteractiveContent: true,
  });
  expect(
    readListingHtml(
      '<main>Loading</main><script src="app.js"></script>',
      "Engineer",
    ).renderSuggested,
  ).toBe(true);
  expect(
    readListingHtml(
      '<main>No open jobs</main><script type="application/ld+json">{}</script>',
      "Engineer",
    ).renderSuggested,
  ).toBe(false);
});

test("collects all observed pages without AI, ignoring editorial links and preserving query identities", async () => {
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: url.includes("page=2")
        ? '<article><p>Employer B</p><h2><a href="/posting?id=2">Senior Analyst</a></h2><p>Berlin</p></article>'
        : '<aside><a href="/salary-guide">Salary guide</a></aside><article><p>Employer A</p><h2><a href="/posting?id=1">Data Analyst</a></h2><p>Berlin</p></article><nav><a href="/?page=2" rel="next">Next</a></nav>',
    }),
  );
  const inventory = await collectSource({ source, readPage });
  expect(inventory.complete).toBe(true);
  expect(inventory.cards.map((card) => card.url)).toEqual([
    "https://board.example/posting?id=1",
    "https://board.example/posting?id=2",
  ]);
  expect(readPage).toHaveBeenCalledTimes(2);
});

test("reads a category section's own page for its postings and never keeps the category as a vacancy", async () => {
  const job = (slug: string, title: string, employer: string) =>
    `<li class="job"><a href="/remote-jobs/${slug}"><h3>${title}</h3><p class="company">${employer}</p><span>Remote</span></a></li>`;
  const pages: Record<string, string> = {
    "https://board.example/": `<ul><li class="category"><h2><a href="/categories/design">Design Jobs</a> Latest post 1 day ago</h2><ul>${job("acme-designer", "Product Designer", "Acme")}${job("beta-ux", "UX Designer", "Beta")}</ul><a href="/categories/design">View all 3 jobs</a></li></ul>`,
    "https://board.example/categories/design": `<ul>${job("acme-designer", "Product Designer", "Acme")}${job("beta-ux", "UX Designer", "Beta")}${job("gamma-ui", "UI Designer", "Gamma")}</ul>`,
  };
  const readPage = vi.fn((url: string) =>
    Promise.resolve({ finalUrl: url, html: pages[url] ?? "" }),
  );
  const inventory = await collectSource({ source, readPage });
  expect(inventory.cards.map((card) => card.url).sort()).toEqual([
    "https://board.example/remote-jobs/acme-designer",
    "https://board.example/remote-jobs/beta-ux",
    "https://board.example/remote-jobs/gamma-ui",
  ]);
  expect(readPage.mock.calls.map(([url]) => url)).toEqual([
    "https://board.example/",
    "https://board.example/categories/design",
  ]);
  expect(inventory.complete).toBe(true);
});

test("an expired listing that redirects to an index this search already read collects nothing again", async () => {
  const job = (slug: string, title: string) =>
    `<li class="job"><a href="/remote-jobs/${slug}"><h3>${title}</h3><p class="company">Acme</p><span>Remote</span></a></li>`;
  const pages: Record<string, string> = {
    "https://board.example/": `<ul><li class="category"><h2><a href="/categories/design">Design Jobs</a></h2><ul>${job("acme-designer", "Product Designer")}</ul><a href="/categories/design">View all 2 jobs</a></li></ul>`,
    "https://board.example/categories/design": `<ul>${job("acme-designer", "Product Designer")}${job("beta-ux", "UX Designer")}</ul>`,
  };
  const readPage = vi.fn((url: string) =>
    Promise.resolve(
      url === "https://board.example/remote-jobs/expired"
        ? {
            finalUrl: "https://board.example/categories/design",
            html: pages["https://board.example/categories/design"],
          }
        : { finalUrl: url, html: pages[url] ?? "" },
    ),
  );
  const indexPages = new Set<string>();
  const first = await collectSource({ source, readPage, indexPages });
  expect(first.cards).toHaveLength(2);
  expect([...indexPages].sort()).toEqual([
    "https://board.example/",
    "https://board.example/categories/design",
  ]);
  readPage.mockClear();
  const redirected = await collectSource({
    source: { ...source, url: "https://board.example/remote-jobs/expired" },
    readPage,
    indexPages,
    skipReadIndexPages: true,
  });
  expect(readPage.mock.calls.map(([url]) => url)).toEqual([
    "https://board.example/remote-jobs/expired",
  ]);
  expect(redirected).toMatchObject({ cards: [], complete: true });
  expect(redirected.requiresBrowser).toBe(false);
  readPage.mockClear();
  const category = await collectSource({
    source: { ...source, url: "https://board.example/categories/design" },
    readPage,
    indexPages,
    skipReadIndexPages: true,
  });
  expect(readPage).not.toHaveBeenCalled();
  expect(category).toMatchObject({ cards: [], complete: true });
});

test("screens titles once, refreshes only named saved postings and skips unchanged saved cards", async () => {
  const cards = [
    card("Data Analyst"),
    card("Senior Data Analyst"),
    card("Nurse"),
    card("Saved"),
  ];
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":1,"1":1,"2":0}}' }),
    ),
  };
  const goals = {
    targetRoles: ["Data Analyst"],
    relatedRoles: ["Analytics Engineer"],
    strategy: "related_roles" as const,
  };
  const first = await screenCards({
    client,
    cards,
    goals,
    lookupKnownUrls: () => Promise.resolve([cards[3].url]),
    refreshUrls: [cards[3].url],
  });
  expect(first.related.map((card) => card.title)).toEqual([
    "Data Analyst",
    "Senior Data Analyst",
    "Saved",
  ]);
  expect(first.seen.map((card) => card.verdict)).toEqual(["unrelated"]);
  const again = await screenCards({
    client,
    cards: cards.slice(0, 3),
    goals,
    lookupSeenCards: () => Promise.resolve(first.seen),
    lookupKnownUrls: () =>
      Promise.resolve(first.related.map((card) => card.url)),
  });
  expect(again.related).toEqual([]);
  expect(again.skipped).toBe(3);
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test("a changing age badge does not make a rejected listing cost another model call", async () => {
  let age = "1 day ago";
  const readPage = () =>
    Promise.resolve({
      finalUrl: source.url,
      html: `<article><p>Employer</p><h2><a href="/jobs/nurse">Nurse</a></h2><p>Berlin</p><span class="age">${age}</span></article>`,
    });
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":0}}' }),
    ),
  };
  const goals = {
    targetRoles: ["Data Analyst"],
    relatedRoles: [],
    strategy: "wide_net" as const,
  };
  const first = await screenCards({
    client,
    cards: (await collectSource({ source, readPage })).cards,
    goals,
  });
  age = "2 days ago";
  const second = await screenCards({
    client,
    cards: (await collectSource({ source, readPage })).cards,
    goals,
    lookupSeenCards: () => Promise.resolve(first.seen),
  });
  expect(second.related).toEqual([]);
  expect(second.skipped).toBe(1);
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test("a rejected card cannot be streamed on a remembered related verdict", async () => {
  const kept = card("Data Analyst");
  const rejected = {
    ...kept,
    searchRejection: {
      category: "place" as const,
      reason: "On-site elsewhere.",
    },
  };
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>();
  const onRelated = vi.fn(() => Promise.resolve());
  const result = await screenCards({
    cards: [kept, rejected],
    client: { chatWithTools },
    goals: {
      targetRoles: [kept.title],
      relatedRoles: [],
      strategy: "wide_net",
    },
    lookupSeenCards: (cards, roleGoalsKey) =>
      Promise.resolve(
        cards.map((card) => ({
          url: card.url,
          cardFingerprint: card.cardFingerprint,
          roleGoalsKey,
          verdict: "related",
        })),
      ),
    onRelated,
  });
  expect(chatWithTools).not.toHaveBeenCalled();
  expect(onRelated).toHaveBeenCalledExactlyOnceWith([kept]);
  expect(result.related).toEqual([kept]);
});

test("returns full visible requirements beyond sparse JSON-LD and reads metadata for all bodies in one call", async () => {
  const cards = [
    card("Data Analyst", "one"),
    card("Senior Data Analyst", "two"),
  ];
  const lastRequirement = "Final requirement: SQL and German B1.";
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: `<header>Board brand</header><main><article><h1>${cards.find((card) => card.url === url)!.title}</h1><p>Real Employer</p><p>${"Useful duties. ".repeat(2000)}</p><h2>Requirements</h2><p>${lastRequirement}</p><a href="/application/one">Apply now</a></article></main>`,
    }),
  );
  const client = {
    chatWithTools: vi.fn((messages: { content: string }[]) => {
      const input = JSON.parse(messages[1].content) as {
        listings: { id: number; title: string }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          jobs: input.listings.map((card) => ({
            id: card.id,
            title: card.title,
            company: "Real Employer",
            location: "Berlin",
            workModes: ["onsite"],
            fullListingRead: true,
            sourceJobId: null,
            employmentType: "Part-time",
            seniority: null,
            salaryText: null,
          })),
        }),
      });
    }),
  };
  const result = await readListings({ cards, readPage, client });
  expect(result.failures).toEqual([]);
  expect(result.jobs).toHaveLength(2);
  expect(
    result.jobs.every(
      (job) =>
        job.description.endsWith("Apply now") &&
        job.description.includes(lastRequirement) &&
        job.description.length > 24000,
    ),
  ).toBe(true);
  expect(result.jobs[0].company).toBe("Real Employer");
  expect(readPage).toHaveBeenCalledTimes(2);
  // Each model request receives complete bodies. Batching never truncates them.
  expect(client.chatWithTools).toHaveBeenCalledTimes(2);
});

test("provider endpoints are reusable across boards and never claimed from lookalike hosts", () => {
  expect(publicBoardFeed("https://jobs.lever.co/example")?.url).toBe(
    "https://api.lever.co/v0/postings/example?mode=json&limit=250&skip=0",
  );
  expect(publicBoardFeed("https://job-boards.greenhouse.io/acme")?.url).toBe(
    "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true",
  );
  expect(
    publicBoardFeed("https://job-boards.greenhouse.io/acme/jobs")?.url,
  ).toBe("https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true");
  expect(
    publicBoardFeed("https://job-boards.greenhouse.io/ex%61mple/jobs")?.url,
  ).toBe(
    "https://boards-api.greenhouse.io/v1/boards/example/jobs?content=true",
  );
  expect(
    publicBoardFeed("https://boards.greenhouse.io/embed/job_board?for=example")
      ?.url,
  ).toBe(
    "https://boards-api.greenhouse.io/v1/boards/example/jobs?content=true",
  );
  expect(
    publicBoardFeed("https://job-boards.greenhouse.io/%ZZ/jobs"),
  ).toBeNull();
  expect(publicBoardFeed("https://boards.greenhouse.io/embed")).toBeNull();
  expect(publicBoardFeed("https://boards.greenhouse.io/v1")).toBeNull();
  expect(publicBoardFeed("https://jobs.ashbyhq.com/acme")?.provider).toBe(
    "ashby",
  );
  expect(
    publicBoardFeed("https://jobs.ashbyhq.com/embed/job_board?for=example"),
  ).toBeNull();
  expect(publicBoardFeed("https://jobs.ashbyhq.com/example/jobs")).toBeNull();
  expect(publicBoardFeed("https://jobs.lever.co.evil.test/acme")).toBeNull();
  expect(
    publicBoardFeed("https://jobs.lever.co/acme/exact-vacancy"),
  ).toBeNull();
});

test("identical cards on different sources retain each URL's own full read and application link", async () => {
  const first = { ...card("Backend Engineer"), sourceJobId: "7" };
  const alias = {
    ...first,
    sourceId: "other",
    url: "https://other.example/jobs/abc",
    sourceJobId: "abc",
  };
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: `<main><h1>Backend Engineer</h1><p>Real Employer</p><p>Complete duties unique to ${url}</p><a href="/apply">Apply now</a></main>`,
    }),
  );
  const result = await readListings({
    cards: [first, alias],
    readPage,
    client: metadataClient(),
  });
  expect(result.failures).toEqual([]);
  expect(readPage).toHaveBeenCalledTimes(2);
  for (const job of result.jobs) {
    expect(job.description).toContain(`unique to ${job.url}`);
    expect(job.applyUrl).toBe(new URL("/apply", job.url).href);
  }
});

test.each([undefined, null, "https://employer.example/forms/one"])(
  "the metadata model gets own-page links, and code never guesses an application link when it returns %s",
  async (applyUrl) => {
    const client = metadataClient();
    client.chatWithTools.mockResolvedValueOnce({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: "Backend Engineer",
            company: "Own Employer",
            location: "Remote",
            workModes: ["remote"],
            fullListingRead: true,
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            ...(applyUrl !== undefined ? { applyUrl } : {}),
          },
        ],
      }),
    });
    const result = await readListings({
      cards: [card("Backend Engineer")],
      client,
      readPage: (finalUrl) =>
        Promise.resolve({
          finalUrl,
          html: '<main><h1>Backend Engineer</h1><p>Own employer and full duties.</p><a href="/blog/applying-for-citizenship">Applying for citizenship</a><a href="https://employer.example/forms/one">Send your application</a></main>',
        }),
    });
    const payload = JSON.parse(
      String(client.chatWithTools.mock.calls[0][0][1].content),
    ) as { listings: { links: { label: string; url: string }[] }[] };
    expect(payload.listings[0]?.links).toEqual([
      {
        label: "Applying for citizenship",
        url: "https://board.example/blog/applying-for-citizenship",
      },
      {
        label: "Send your application",
        url: "https://employer.example/forms/one",
      },
    ]);
    expect(result.jobs[0]?.applyUrl).toBe(applyUrl ?? null);
  },
);

test("an authenticated listing is deferred to the browser lane after HTTP refuses it", async () => {
  const listing = {
    ...card("Backend Engineer"),
    companyHint: "Real Employer",
    locationHint: "Remote, Worldwide",
  };
  const readPage = vi.fn((url: string, options: { rendered?: boolean }) =>
    options.rendered
      ? Promise.resolve({
          finalUrl: url,
          html: "<main><h1>Backend Engineer</h1><p>Real Employer</p><p>Own APIs and SQL production services.</p></main>",
        })
      : Promise.reject(new DiscoveryPageReadError(401)),
  );
  const client = metadataClient();
  const http = await readListings({
    cards: [listing],
    readPage,
    client,
    lane: "http",
  });
  expect(http.jobs).toEqual([]);
  expect(http.failures[0]).toMatchObject({ requiresBrowser: true });
  const full = await readListings({
    cards: [listing],
    readPage,
    client,
    lane: "browser",
  });
  expect(full.failures).toEqual([]);
  expect(full.jobs[0]?.description).toContain(
    "Own APIs and SQL production services.",
  );
  expect(
    readPage.mock.calls.map(([, options]) => options.rendered ?? false),
  ).toEqual([false, true]);
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test("judges merged unscored jobs once, retaining low scores and all three explanations", async () => {
  const now = "2026-10-25T08:00:00Z";
  const profile = CandidateProfileSchema.parse({
    id: "synthetic",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    headline: "Data analyst",
    summary: null,
    currentLocation: "Berlin",
    currentCountry: "Germany",
    yearsExperience: 2,
    workEligibility: { authorizedWorkCountries: ["Germany"] },
    baseResume: { id: "resume", fileName: "synthetic.txt", uploadedAt: now },
  });
  const job = JobDetailSchema.parse({
    id: 1,
    stage: "found",
    stageNote: null,
    stageChangedAt: now,
    title: "Senior Data Analyst",
    company: "Employer",
    location: "Berlin",
    workModes: ["onsite"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    postedAt: null,
    foundAt: now,
    searchId: null,
    sourceLabel: "Board",
    sourceCount: 2,
    url: "https://board.example/1",
    applyUrl: null,
    seenAt: now,
    description: "Full duties and requirements.",
    summary: null,
    seniority: "Senior",
    employmentType: "Part-time",
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
  const verdict = {
    score: 28,
    summary: "Related work with a substantial seniority gap.",
    reasons: [],
    gaps: [],
    role: {
      assessment: "stretch",
      explanation: "Same profession, more responsibility.",
    },
    preferences: { assessment: "aligned", explanation: "Part-time in Berlin." },
    coverage: {
      assessment: "partial",
      explanation:
        "Analytics skills established; senior ownership not evidenced.",
    },
  };
  const client = {
    chatWithTools: vi.fn((...args: Parameters<LLMClient["chatWithTools"]>) => {
      void args;
      return Promise.resolve({
        content: JSON.stringify({
          fits: [
            {
              id: 1,
              s: verdict.score,
              why: verdict.summary,
              r: [verdict.role.assessment, verdict.role.explanation],
              p: [
                verdict.preferences.assessment,
                verdict.preferences.explanation,
              ],
              c: [verdict.coverage.assessment, verdict.coverage.explanation],
              e: {
                status: "compatible",
                quote: "Berlin",
                explanation: "The employer offers Berlin, where you live.",
                kind: "onsite",
                countries: "DE",
              },
            },
          ],
        }),
      });
    }),
  };
  const postingDateEvidence = {
    card: { text: "Posted last week", observedAt: "2026-12-05T15:00:00.000Z" },
    detail: { text: "Reposted yesterday", observedAt: "2026-12-06T12:00:00.000Z" },
  };
  const employerPageLocation = {
    pageUrl: "https://employer.example/apply/analyst",
    quote: "All applicants must be based in Germany.",
  };
  const employerPosting = {
    pageUrl: "https://employer.example/jobs/analyst",
    title: job.title,
    jobLocations: ["Berlin"],
    metadata: { offices: [{ name: "Dublin" }] },
  };
  const fits = await fitJobs({
    client,
    profile,
    goals: { targetRoles: ["Data Analyst"], locations: ["Berlin"] },
    jobs: [
      { ...job, facts: { ...job.facts, employerPageLocation, employerPosting, postingDateEvidence } },
      { ...job, id: 2, fit: { ...verdict, scoredAt: now } },
    ],
  });
  expect(fits).toHaveLength(1);
  expect(fits[0]).toMatchObject({ id: 1, ...verdict });
  expect(fits[0]?.eligibility).toEqual({
    quote: "Berlin",
    explanation: "The employer offers Berlin, where you live.",
    assessment: "compatible",
    kind: "onsite",
    countries: ["DE"],
  });
  expect(typeof fits[0].scoredAt).toBe("string");
  expect(
    await fitJobs({
      client,
      profile,
      goals: { targetRoles: ["Data Analyst"], locations: ["Berlin"] },
      jobs: [{ ...job, fit: { ...verdict, scoredAt: now } }],
    }),
  ).toEqual([]);
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  const fitInput = JSON.parse(
    client.chatWithTools.mock.calls[0][0][1].content,
  ) as { listings: unknown[] };
  expect(fitInput.listings[0]).toMatchObject({
    description: job.description,
    savedLocationSummary: job.location,
    employerPageLocation,
    employerPosting,
    postingDateEvidence,
  });
  expect(fitInput).not.toHaveProperty("passages");
  const [fitSystem] = client.chatWithTools.mock.calls[0][0];
  expect(fitSystem.content).toContain(
    "every reachable option requires existing authorization the person lacks",
  );
  expect(fitSystem.content).toContain(
    "Treat age on an active open listing as a modest tie-breaker (a few points, never a cap below Good)",
  );
  const fit = {
    id: 1,
    s: verdict.score,
    why: verdict.summary,
    r: [verdict.role.assessment, verdict.role.explanation],
    p: [verdict.preferences.assessment, verdict.preferences.explanation],
    c: [verdict.coverage.assessment, verdict.coverage.explanation],
    e: ["compatible", "Berlin", "unknown", "DE"],
  };
  const requests: number[][] = [];
  const secondDescription =
    "An unusual title\n\nBuild SQL extracts and explain weekly trends.\n\nEUR 26 per hour.";
  const retryClient = {
    chatWithTools: vi.fn(
      (messages: Parameters<LLMClient["chatWithTools"]>[0]) => {
        const data = JSON.parse(messages[1].content) as {
          listings: { id: number; description: string }[];
        };
        for (const listing of data.listings)
          expect(listing.description).toBe(
            listing.id === 1 ? job.description : secondDescription,
          );
        requests.push(data.listings.map((item) => item.id));
        return Promise.resolve({
          content: JSON.stringify({
            fits: [{ ...fit, id: requests.length === 1 ? 1 : 2 }],
          }),
        });
      },
    ),
  };
  const repaired = await fitJobs({
    client: retryClient,
    profile,
    goals: { targetRoles: ["Data Analyst"], locations: ["Berlin"] },
    jobs: [job, { ...job, id: 2, description: secondDescription }],
  });
  expect(requests).toEqual([[1, 2], [2]]);
  expect(repaired.map((fit) => fit.id)).toEqual([1, 2]);
  const duplicateRequests: number[][] = [];
  const duplicates = await fitJobs({
    profile,
    goals: { targetRoles: ["Data Analyst"], locations: ["Berlin"] },
    jobs: [job, { ...job, id: 2 }],
    client: {
      chatWithTools: (messages) => {
        duplicateRequests.push(
          (
            JSON.parse(messages[1].content) as { listings: { id: number }[] }
          ).listings.map((row) => row.id),
        );
        return Promise.resolve({
          content: JSON.stringify({
            fits:
              duplicateRequests.length === 1
                ? [fit, fit, { ...fit, id: 2 }]
                : [fit],
          }),
        });
      },
    },
  });
  expect(duplicateRequests).toEqual([[1, 2], [1]]);
  expect(duplicates.map((fit) => fit.id)).toEqual([2, 1]);
  const mixedRequests: number[][] = [];
  const partial = await fitJobs({
    profile,
    goals: { targetRoles: ["Data Analyst"], locations: ["Berlin"] },
    jobs: [job, { ...job, id: 2 }, { ...job, id: 3 }],
    client: {
      chatWithTools: (messages) => {
        const ids = (
          JSON.parse(messages[1].content) as {
            listings: { id: number }[];
          }
        ).listings.map((row) => row.id);
        mixedRequests.push(ids);
        return Promise.resolve({
          content: JSON.stringify({
            fits:
              mixedRequests.length === 1
                ? [fit, { ...fit, id: 2, s: "invalid" }, { ...fit, id: 999 }]
                : ids.map((id) => ({ ...fit, id })),
          }),
        });
      },
    },
  });
  expect(mixedRequests).toEqual([[1, 2, 3], [2], [3]]);
  expect(partial.map((fit) => fit.id)).toEqual([1, 2, 3]);
  const resumeText = "Synthetic candidate evidence. ".repeat(500);
  const goals = { targetRoles: ["Data Analyst"], locations: ["Berlin"] };
  let finishLead!: (reply: { content: string }) => void;
  const leadResponse = new Promise<{ content: string }>((resolve) => {
    finishLead = resolve;
  });
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>((messages) => {
    const data = JSON.parse(messages[1].content) as {
      listings: { id: number }[];
    };
    if (data.listings[0]?.id === 1) return leadResponse;
    return Promise.resolve({
      content: JSON.stringify({ fits: [{ ...fit, id: 2 }] }),
    });
  });
  const input = {
    profile: {
      ...profile,
      baseResume: { ...profile.baseResume, textContent: resumeText },
    },
    goals,
    client: { chatWithTools },
    signal: new AbortController().signal,
    conversationKey: "fit:synthetic",
    onStreamEvent: vi.fn(),
    assessmentDate: now.slice(0, 10),
  };
  const wave = Promise.all([
    fitJobs({ ...input, jobs: [job] }),
    fitJobs({
      ...input,
      jobs: [{ ...job, id: 2, description: secondDescription }],
    }),
  ]);
  await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledTimes(1));
  const onStream = chatWithTools.mock.calls[0]?.[2]?.onStreamEvent;
  expect(onStream).toBeDefined();
  onStream?.({ type: "attempt_started", attempt: 1 });
  await Promise.resolve();
  expect(chatWithTools).toHaveBeenCalledTimes(1);
  const reasoning = {
    type: "reasoning_delta",
    text: "Comparing the listings.",
  } as const;
  onStream?.(reasoning);
  await Promise.resolve();
  expect(chatWithTools).toHaveBeenCalledTimes(1);
  expect(input.onStreamEvent).toHaveBeenLastCalledWith(reasoning);
  finishLead({ content: JSON.stringify({ fits: [fit] }) });
  expect((await wave).flat().map(({ id }) => id)).toEqual([1, 2]);
  const openings = chatWithTools.mock.calls.map(([messages, , options]) => {
    const prefix = (options?.stableLead ?? "") + (options?.stableLeadEnd ?? "");
    expect(messages[1].content.startsWith(`${prefix},"assessmentDate"`)).toBe(
      true,
    );
    expect(JSON.parse(prefix + "}")).toMatchObject({
      person: { resume: resumeText },
      goals,
    });
    return prefix;
  });
  expect(openings[0]).toBe(openings[1]);
  const requestSchema =
    client.chatWithTools.mock.calls[0][2]?.jsonSchema?.schema;
  expect(requestSchema).toMatchObject({
    properties: {
      fits: {
        type: "array",
        items: { properties: { id: { type: "integer", minimum: 1 } } },
      },
    },
  });
});

test("fit_batch sends explicit ageDays/olderThanPostedWithin per listing and keeps a byte-identical shared prefix across varying postedWithin, request, date and jobs", async () => {
  const calls: Array<{
    system: string;
    user: string;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
  }> = [];
  const client = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        calls.push({
          system: messages[0].content,
          user: messages[1].content,
          stableSystem: options?.stableSystem,
          stableLead: options?.stableLead,
          stableLeadEnd: options?.stableLeadEnd,
        });
        const parsed = JSON.parse(messages[1].content) as {
          listings: Array<{ id: number }>;
        };
        return Promise.resolve({
          content: JSON.stringify({
            fits: parsed.listings.map(({ id }) => ({
              id,
              s: 55,
              why: "Stale repost needs verification.",
              r: ["related", "Data analyst work"],
              p: ["aligned", "Remote"],
              c: ["strong", "SQL experience"],
              e: ["compatible", "Remote", "broader_remote", ""],
            })),
          }),
        });
      },
    ),
  };
  const now = "2026-11-30T08:00:00.000Z";
  const resumeText = "Synthetic resume evidence. ".repeat(100);
  const fullProfile = CandidateProfileSchema.parse({
    id: "synthetic",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    headline: "Data analyst",
    summary: null,
    currentLocation: "Berlin",
    currentCountry: "Germany",
    yearsExperience: 2,
    workEligibility: { authorizedWorkCountries: ["Germany"] },
    baseResume: {
      id: "resume",
      fileName: "synthetic.txt",
      uploadedAt: now,
      textContent: resumeText,
    },
  });
  const goals = { targetRoles: ["Data Analyst"], locations: ["Berlin"] };
  const baseJob = JobDetailSchema.parse({
    id: 1,
    stage: "found",
    stageChangedAt: now,
    stageNote: null,
    title: "Data Analyst",
    company: "Northwind",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    fitShort: null,
    fitStale: false,
    postedAt: "2026-09-21T00:00:00.000Z",
    foundAt: now,
    searchId: "search-1",
    sourceLabel: "Board",
    sourceCount: 1,
    url: "https://board.example/jobs/7026",
    applyUrl: null,
    seenAt: now,
    description: "Build SQL dashboards and analytics pipelines.",
    summary: null,
    seniority: null,
    employmentType: "Full-time",
    salary: null,
    facts: { fullListingRead: true },
    fit: null,
    sightings: [],
  });

  await fitJobs({
    client,
    profile: fullProfile,
    goals,
    assessmentDate: "2026-11-30",
    postedWithin: "week",
    request: "Prefer analytics engineering",
    jobs: [
      baseJob,
      {
        ...baseJob,
        id: 2,
        url: "https://board.example/jobs/fresh",
        postedAt: "2026-11-27T00:00:00.000Z",
      },
    ],
  });
  await fitJobs({
    client,
    profile: fullProfile,
    goals,
    assessmentDate: "2026-12-01",
    postedWithin: "month",
    jobs: [
      {
        ...baseJob,
        id: 3,
        url: "https://board.example/jobs/month-fresh",
        postedAt: "2026-11-15T00:00:00.000Z",
      },
    ],
  });
  await fitJobs({
    client,
    profile: fullProfile,
    goals,
    assessmentDate: "2026-12-02",
    jobs: [
      {
        ...baseJob,
        id: 4,
        url: "https://board.example/jobs/undated",
        postedAt: null,
      },
    ],
  });

  expect(calls).toHaveLength(3);
  expect(calls[0].system).toBe(calls[1].system);
  expect(calls[1].system).toBe(calls[2].system);
  expect(calls[0].system).toContain("ageDays");
  expect(calls[0].system).toContain("olderThanPostedWithin");

  // Shared user prefix (stableLead + stableLeadEnd) is byte-identical across
  // all three calls regardless of postedWithin, request, assessmentDate or jobs.
  const prefixes = calls.map(
    (call) => (call.stableLead ?? "") + (call.stableLeadEnd ?? ""),
  );
  expect(prefixes[0]).toBeTruthy();
  expect(prefixes[0]).toBe(prefixes[1]);
  expect(prefixes[1]).toBe(prefixes[2]);
  for (const call of calls) {
    const prefix = (call.stableLead ?? "") + (call.stableLeadEnd ?? "");
    expect(call.user.startsWith(prefix)).toBe(true);
    expect(prefix).not.toContain("postedWithin");
    expect(prefix).not.toContain("ageDays");
    expect(prefix).not.toContain("olderThanPostedWithin");
    expect(prefix).not.toContain("Prefer analytics engineering");
  }

  const firstPayload = JSON.parse(calls[0].user) as {
    postedWithin?: string;
    listings: Array<{
      id: number;
      ageDays?: number;
      olderThanPostedWithin?: boolean;
    }>;
  };
  expect(firstPayload.postedWithin).toBe("week");
  expect(firstPayload.listings[0]).toMatchObject({
    id: 1,
    ageDays: 70,
    olderThanPostedWithin: true,
  });
  expect(firstPayload.listings[1]).toMatchObject({ id: 2, ageDays: 3 });
  expect(firstPayload.listings[1]).not.toHaveProperty("olderThanPostedWithin");

  const thirdPayload = JSON.parse(calls[2].user) as {
    listings: Array<{
      id: number;
      ageDays?: number;
      olderThanPostedWithin?: boolean;
    }>;
  };
  expect(thirdPayload.listings[0]).not.toHaveProperty("ageDays");
  expect(thirdPayload.listings[0]).not.toHaveProperty("olderThanPostedWithin");
});

test("consecutive page_read calls keep a byte-identical system prompt and shared page-header lead across varying listings", async () => {
  const sharedHeader =
    "Northwind Careers Portal\nBrowse all open engineering roles worldwide\nSign in to manage alerts";
  const htmlFor = (id: number, body: string) =>
    `<html><body><header>${sharedHeader.replaceAll("\n", "<br>")}</header><main><h1>Role ${id}</h1><p>${body}</p></main></body></html>`;
  const captured: Array<{
    system: string;
    user: string;
    stableSystem?: string;
    stableLead?: string;
  }> = [];
  const client = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        captured.push({
          system: messages[0].content,
          user: messages[1].content,
          stableSystem: options?.stableSystem,
          stableLead: options?.stableLead,
        });
        const data = JSON.parse(messages[1].content) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        return Promise.resolve({
          content: JSON.stringify({
            jobs: data.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: null,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
              descriptionSupplement: null,
            })),
          }),
        });
      },
    ),
  };
  const makeCard = (id: number): ListingCard => ({
    url: `https://northwind.example/jobs/${id}`,
    title: `Role ${id}`,
    text: `Role ${id} at Northwind`,
    cardFingerprint: `fp-${id}`,
    sourceId: "northwind",
    sourceLabel: "Northwind",
  });
  const readPage = vi.fn((url: string) => {
    const id = Number(url.split("/").at(-1));
    return Promise.resolve({
      html: htmlFor(id, `Unique listing duties for vacancy ${id}.`),
      finalUrl: url,
      visibleText: `${sharedHeader}\nRole ${id}\nUnique listing duties for vacancy ${id}.`,
    });
  });

  await readListings({
    cards: [makeCard(1), makeCard(2)],
    readPage,
    client,
  });
  await readListings({
    cards: [makeCard(3), makeCard(4)],
    readPage,
    client,
  });

  expect(captured).toHaveLength(2);
  expect(captured[0].system).toBe(captured[1].system);
  expect(captured[0].stableSystem).toBe(captured[1].stableSystem);
  expect(captured[0].stableLead).toBeTruthy();
  expect(captured[0].stableLead).toBe(captured[1].stableLead);
  expect(captured[0].user.startsWith(captured[0].stableLead!)).toBe(true);
  expect(captured[1].user.startsWith(captured[1].stableLead!)).toBe(true);
});

test("a source can be an unlinked single vacancy; its complete page is reused for metadata and full text", async () => {
  const direct = { ...source, url: "https://board.example/a-vacancy" };
  const html =
    '<main><p>Real Employer · Remote</p><h1>Frontend Engineer</h1><h2>About the role</h2><p>Build reliable software with TypeScript and SQL. Collaborate across product and engineering on accessible interfaces.</p><h2>What you bring</h2><p>Professional development experience and clear communication.</p><a href="/apply">Apply now</a></main>';
  const readPage = vi.fn(() => Promise.resolve({ html, finalUrl: direct.url })),
    fallback = vi.fn(() => Promise.reject(new Error("No navigation needed")));
  const inventory = await collectSource({
    source: direct,
    readPage,
    navigateFallback: fallback,
  });
  expect(inventory.complete).toBe(true);
  expect(inventory.needsYou).not.toBe(true);
  expect(inventory.cards).toHaveLength(1);
  expect(inventory.cards[0]?.url).toBe(direct.url);
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: "Frontend Engineer",
              company: "Real Employer",
              location: "Remote",
              workModes: ["remote"],
              fullListingRead: true,
              sourceJobId: null,
              employmentType: null,
              seniority: null,
              salaryText: null,
            },
          ],
        }),
      }),
    ),
  };
  const detail = await readListings({
    cards: inventory.cards,
    readPage,
    client,
  });
  expect(detail.jobs[0]?.description).toContain(
    "Professional development experience",
  );
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(fallback).not.toHaveBeenCalled();
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  expect(detail.jobs[0]).toMatchObject({
    company: "Real Employer",
    location: "Remote",
  });
});

test.each(["http", "browser"] as const)(
  "a readable %s company page without evidence of zero vacancies requests navigation without asking for sign-in",
  async (lane) => {
    const fallback = vi.fn(() => Promise.resolve({
      lane: "browser" as const,
      complete: false,
      cards: [],
      pagesRead: 1,
      notes: ["coverage incomplete"],
    }));
    const inventory = await collectSource({
      source,
      lane,
      readPage: () =>
        Promise.resolve({
          html: `${lane === "browser" ? '<head><script src="/app.js"></script></head>' : ""}<main><h1>About our company</h1><p>We make useful products with a thoughtful team.</p></main>`,
          finalUrl: source.url,
        }),
      navigateFallback: fallback,
    });
    expect(inventory.cards).toEqual([]);
    expect(inventory.complete).toBe(false);
    expect(inventory.notes.join(" ")).toContain("coverage incomplete");
    expect(inventory.needsYou).not.toBe(true);
    expect(fallback).toHaveBeenCalledExactlyOnceWith(source.url);
  },
);

test("follows an observed jobs portal without counting the surrounding navigation or product cards", async () => {
  expect(
    listingInventoryReady(
      '<main><a href="https://portal.example/">View open roles</a></main>',
      source.url,
    ),
  ).toBe(true);
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: url.endsWith("/careers")
        ? '<nav><article><h2><a href="/products">Infrastructure</a></h2><p>Our products</p></article></nav><main><article><h2><a href="/blog">Engineering stories</a></h2><p>Meet the team</p></article><a href="https://portal.example/openings">View open roles</a></main>'
        : '<main><article class="job"><h2><a href="/jobs/1">Data Analyst</a></h2><p>Berlin</p></article></main>',
    }),
  );
  const result = await collectSource({
    source: { ...source, url: "https://company.example/careers" },
    readPage,
  });
  expect(result.cards.map((row) => row.title)).toEqual(["Data Analyst"]);
  expect(result.complete).toBe(true);
  expect(readPage.mock.calls.map(([url]) => url)).toEqual([
    "https://company.example/careers",
    "https://portal.example/openings",
  ]);
});

test("a script-only portal reports incomplete coverage, and a public login widget is not an access wall", async () => {
  const html =
    "<main><h1>Careers</h1><p>" +
    "Learn about our work. ".repeat(200) +
    '</p></main><aside><form><input type="password"></form></aside>';
  expect(listingSignInRequired(html)).toBe(false);
  expect(
    listingSignInRequired(
      '<main><h1>Sign in</h1><form><input type="password"></form></main>',
    ),
  ).toBe(true);
  const result = await collectSource({
    source,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: '<div id="app"></div><script src="/app.js"></script>',
      }),
  });
  expect(result.cards).toEqual([]);
  expect(result.complete).toBe(false);
  expect(result.needsYou).toBeUndefined();
});

test("reads public embedded vacancy JSON and encoded provider descriptions without executing scripts or using AI", async () => {
  const content =
    "&lt;div&gt;&lt;p&gt;Build &lt;strong&gt;SQL reports&lt;/strong&gt; &amp; dashboards.&lt;/p&gt;&lt;/div&gt;";
  expect(htmlToPlainText(content)).toBe("Build SQL reports & dashboards.");
  const embedded = readInventoryHtml(
    `<script>const publicJobs = ${JSON.stringify([{ id: 1, internal_job_id: 2, title: "Data Analyst", href: "/jobs/1", content }])};</script>`,
    source.url,
    source,
  );
  expect(embedded.cards[0]?.listingText).toBe(
    "Build SQL reports & dashboards.",
  );
  const feedSource = { ...source, url: "https://boards.greenhouse.io/sample" };
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: JSON.stringify(
        url.includes("content=true")
          ? {
              jobs: [
                {
                  id: 1,
                  title: "Data Analyst",
                  absolute_url: "https://boards.greenhouse.io/sample/jobs/1",
                  location: { name: "Remote" },
                  metadata: [
                    { name: "Hiring places", value: "Argentina only" },
                    { name: "Hiring time zone", value: "UTC−3" },
                    { name: "Travel", value: "Quarterly" },
                  ],
                  first_published: "2025-08-27T10:34:20-04:00",
                  updated_at: "2026-11-19T10:12:25-05:00",
                  content,
                },
              ],
            }
          : { name: "Hiring Employer" },
      ),
    }),
  );
  const cards = (await collectSource({ source: feedSource, readPage })).cards;
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.reject(Error("Provider already publishes these fields")),
    ),
  };
  const result = await readListings({ cards, readPage, client });
  expect(result.jobs[0]).toMatchObject({
    company: "Hiring Employer",
    location: "Remote",
    postedAt: "2025-08-27T14:34:20.000Z",
  });
  expect(result.jobs[0]?.description).toContain(
    "Build SQL reports & dashboards.",
  );
  expect(result.jobs[0]?.facts?.listingCardText).toContain(
    "Hiring places: Argentina only",
  );
  expect(result.jobs[0]?.facts?.listingCardText).toContain(
    "Hiring time zone: UTC−3",
  );
  expect(result.jobs[0]?.facts?.listingCardText).toContain("Travel: Quarterly");
  expect(client.chatWithTools).not.toHaveBeenCalled();
  expect(readPage).toHaveBeenCalledTimes(2);
});

test.each(["boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"])(
  "recognizes %s as a Greenhouse public board",
  (host) => {
    expect(publicBoardFeed(`https://${host}/sample`)).toMatchObject({
      provider: "greenhouse",
      listsOnlyActiveOpenings: true,
      url: "https://boards-api.greenhouse.io/v1/boards/sample/jobs?content=true",
    });
  },
);

test.each([
  {
    label: "Greenhouse",
    url: "https://job-boards.greenhouse.io/sample",
    payload: (oldIso: string, freshIso: string) => ({
      jobs: [
        {
          id: 101,
          title: "Evergreen Staff Engineer",
          absolute_url: "https://job-boards.greenhouse.io/sample/jobs/101",
          location: { name: "Remote" },
          first_published: oldIso,
          content: "<p>Build distributed backend services.</p>",
        },
        {
          id: 102,
          title: "Fresh Full-Stack Engineer",
          absolute_url: "https://job-boards.greenhouse.io/sample/jobs/102",
          location: { name: "Remote" },
          first_published: freshIso,
          content: "<p>Build TypeScript web applications.</p>",
        },
      ],
    }),
    metadataResponse: JSON.stringify({ name: "Sample Co" }),
  },
  {
    label: "Ashby",
    url: "https://jobs.ashbyhq.com/sample",
    payload: (oldIso: string, freshIso: string) => ({
      jobs: [
        {
          id: "ash-1",
          title: "Evergreen Staff Engineer",
          jobUrl: "https://jobs.ashbyhq.com/sample/ash-1",
          location: "Remote",
          publishedAt: oldIso,
          descriptionPlain: "Build distributed backend services.",
        },
        {
          id: "ash-2",
          title: "Fresh Full-Stack Engineer",
          jobUrl: "https://jobs.ashbyhq.com/sample/ash-2",
          location: "Remote",
          publishedAt: freshIso,
          descriptionPlain: "Build TypeScript web applications.",
        },
      ],
    }),
    metadataResponse: "<title>Jobs at Sample Co</title>",
  },
  {
    label: "Lever",
    url: "https://jobs.lever.co/sample",
    payload: (oldIso: string, freshIso: string) => [
      {
        id: "lev-1",
        text: "Evergreen Staff Engineer",
        hostedUrl: "https://jobs.lever.co/sample/lev-1",
        categories: { location: "Remote" },
        createdAt: Date.parse(oldIso),
        descriptionPlain: "Build distributed backend services.",
      },
      {
        id: "lev-2",
        text: "Fresh Full-Stack Engineer",
        hostedUrl: "https://jobs.lever.co/sample/lev-2",
        categories: { location: "Remote" },
        createdAt: Date.parse(freshIso),
        descriptionPlain: "Build TypeScript web applications.",
      },
    ],
    metadataResponse: "<title>Careers @ Sample Co</title>",
  },
])(
  "$label public active-openings feed ingests >7d active postings without dropping them under postedWithin=week",
  async ({ url, payload, metadataResponse }) => {
    const nowMs = Date.now();
    const oldIso = new Date(nowMs - 45 * 86_400_000).toISOString();
    const freshIso = new Date(nowMs - 2 * 86_400_000).toISOString();
    const readPage = vi.fn((targetUrl: string) =>
      Promise.resolve({
        finalUrl: targetUrl,
        html:
          targetUrl === url || targetUrl.endsWith("/boards/sample")
            ? metadataResponse
            : JSON.stringify(payload(oldIso, freshIso)),
      }),
    );

    const inventory = await collectSource({
      source: { id: "ats-board", label: "Sample ATS", url },
      readPage,
      postedWithinCutoffMs: nowMs - 7 * 86_400_000,
      postedWithinDays: 7,
      depth: "quick",
    });

    expect(inventory.complete).toBe(true);
    expect(inventory.listsOnlyActiveOpenings).toBe(true);
    expect(inventory.outsideWindowCount).toBeUndefined();
    expect(inventory.cards).toHaveLength(2);
    expect(
      inventory.cards.every((c) => c.listsOnlyActiveOpenings === true),
    ).toBe(true);
    expect(inventory.cards[0]?.postedAt).toBe(oldIso);
    expect(inventory.cards[1]?.postedAt).toBe(freshIso);
  },
);

test("a public feed card without a description follows its posting before it can count as a full read", async () => {
  const feedSource = { ...source, url: "https://boards.greenhouse.io/sample" };
  const listingUrl = feedSource.url + "/jobs/1";
  const duties = "Develop and operate the employer's API.";
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html:
        url === listingUrl
          ? "<main><h1>Backend Engineer</h1><p>" + duties + "</p></main>"
          : JSON.stringify(
              url.includes("content=true")
                ? {
                    jobs: [
                      {
                        id: 1,
                        title: "Backend Engineer",
                        absolute_url: listingUrl,
                        location: { name: "Remote" },
                        first_published: "2025-08-27T10:34:20-04:00",
                        content: "<p> </p>",
                      },
                    ],
                  }
                : { name: "Hiring Employer" },
            ),
    }),
  );
  const { cards } = await collectSource({ source: feedSource, readPage });
  expect(cards[0]?.postedAt).toBe("2025-08-27T14:34:20.000Z");
  const result = await readListings({
    cards,
    readPage,
    client: metadataClient(),
  });
  expect(readPage).toHaveBeenCalledWith(listingUrl, expect.anything());
  expect(result.jobs[0]?.description).toContain(duties);
  expect(result.jobs[0]?.postedAt).toBe("2025-08-27T14:34:20.000Z");
  expect(result.jobs[0]?.facts?.fullListingRead).toBe(true);
});

test.each([
  {
    address: "https://jobs.lever.co/synthetic",
    payload: [
      {
        text: "Backend Engineer",
        hostedUrl: "https://jobs.lever.co/synthetic/1",
        categories: {
          location: "Paris, France",
          allLocations: ["Paris, France", "Lisbon, Portugal"],
        },
        descriptionPlain: "Build and maintain the employer's APIs.",
        workplaceType: "on-site",
        salaryRange: {
          min: 65000,
          max: 80000,
          currency: "EUR",
          interval: "per-year-salary",
        },
      },
    ],
    locations: "Paris, France / Lisbon, Portugal",
    workMode: "onsite",
    pay: "EUR 65000–80000 per year",
    titleHtml: "<title>Careers @ ExampleJobs</title>",
    expectedCompany: "ExampleJobs",
  },
  {
    address: "https://jobs.ashbyhq.com/synthetic",
    payload: {
      jobs: [
        {
          title: "Backend Engineer",
          jobUrl: "https://jobs.ashbyhq.com/synthetic/1",
          location: "Paris, France",
          secondaryLocations: [{ location: "Lisbon, Portugal" }],
          descriptionPlain: "Maintain the employer's APIs.",
          workplaceType: "Hybrid",
          isRemote: true,
          compensation: {
            scrapeableCompensationSalarySummary: "€65K – €80K",
          },
        },
      ],
    },
    locations: "Paris, France / Lisbon, Portugal",
    workMode: "hybrid",
    pay: "€65K – €80K",
    titleHtml: "<title>Jobs at Synthetic Employer</title>",
    expectedCompany: "Synthetic Employer",
  },
])(
  "preserves the published locations, work mode and pay from $address",
  async ({
    address,
    payload,
    locations,
    workMode,
    pay,
    titleHtml,
    expectedCompany,
  }) => {
    const readPage = vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html:
          url === address
            ? (titleHtml ?? "<title>Synthetic Employer Careers</title>")
            : JSON.stringify(payload),
      }),
    );
    const client = metadataClient();
    const { cards } = await collectSource({
      source: { ...source, url: address },
      readPage,
    });
    const result = await readListings({ cards, readPage, client });
    expect(result.jobs[0]).toMatchObject({
      company: expectedCompany,
      location: locations,
      workModes: [workMode],
      salaryText: pay,
    });
    expect(result.jobs[0]?.description).toContain(locations);
    expect(client.chatWithTools).not.toHaveBeenCalled();
    expect(readPage).toHaveBeenCalledTimes(2);
  },
);

test("a truncated screen batch is left retryable while other title batches complete", async () => {
  const cards = Array.from({ length: 251 }, (_, n) =>
    card(`Analyst specialty ${n}`),
  );
  let count = 0;
  const result = await screenCards({
    cards,
    goals: {
      targetRoles: ["Analyst"],
      relatedRoles: [],
      strategy: "target_roles",
    },
    client: {
      chatWithTools: vi.fn(
        (messages: Parameters<LLMClient["chatWithTools"]>[0]) =>
          ++count === 1
            ? Promise.reject(Error("incomplete response"))
            : Promise.resolve({
                content: JSON.stringify({
                  keep: Object.fromEntries(
                    (
                      JSON.parse(messages[1].content) as { titles: unknown[] }
                    ).titles.map((_, index) => [String(index), 1]),
                  ),
                }),
              }),
      ),
    },
  });
  expect(result.failed).toHaveLength(25);
  expect(result.seen).toEqual([]);
  expect(result.related.map((row) => row.title)).toEqual(
    cards.slice(25).map((row) => row.title),
  );
});

test("even exact role-title prefixes are decided by the model", async () => {
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":0,"1":1}}' }),
    ),
  };
  const result = await screenCards({
    client,
    goals: {
      targetRoles: ["Backend Engineer"],
      relatedRoles: ["Platform Engineer"],
      strategy: "related_roles",
    },
    cards: [card("Staff Backend Engineer"), card("Senior Platform Engineer")],
  });
  expect(result.related.map((card) => card.title)).toEqual([
    "Senior Platform Engineer",
  ]);
  expect(result.seen).toHaveLength(1);
  expect(client.chatWithTools).toHaveBeenCalledOnce();
});

test("hands a directory choice to browser navigation without crawling all categories", async () => {
  const directory =
    '<nav><h3>Jobs by teams</h3><ul><li><a href="/bogus1">Product 3</a></li><li><a href="/bogus2">News 4</a></li></ul></nav><main><h3>Openings By Teams</h3><ul><li><a href="/engineering"><span>Engineering</span><span>2</span></a></li><li><a href="/design">Design (1)</a></li></ul></main>';
  const parsed = readInventoryHtml(directory, source.url, source);
  expect(parsed.cards).toEqual([]);
  expect(parsed.portals).toEqual([
    "https://board.example/engineering",
    "https://board.example/design",
  ]);
  expect(listingInventoryReady(directory, source.url)).toBe(true);
  const result = await collectSource({
    source,
    lane: "browser",
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html:
          url === source.url
            ? directory
            : '<main><a href="/jobs/1"><h4>Data Analyst</h4><p>London</p></a></main>',
      }),
  });
  expect(result.cards).toEqual([]);
  expect(result.complete).toBe(false);
  expect(result.requiresBrowser).toBe(true);
});

test("malformed screening retries only its unfinished titles in small groups", async () => {
  let calls = 0;
  const cards = Array.from({ length: 121 }, (_, i) =>
    card(`Analyst specialty ${i}`),
  );
  const result = await screenCards({
    cards,
    goals: {
      targetRoles: ["Analyst"],
      relatedRoles: [],
      strategy: "target_roles",
    },
    client: {
      chatWithTools: vi.fn(
        (messages: Parameters<LLMClient["chatWithTools"]>[0]) => {
          const data = JSON.parse(messages[1].content) as { titles: unknown[] };
          calls++;
          return Promise.resolve({
            content:
              calls === 1
                ? "broken"
                : JSON.stringify({
                    keep: Object.fromEntries(
                      data.titles.map((_, index) => [String(index), 1]),
                    ),
                  }),
          });
        },
      ),
    },
  });
  expect(result.failed).toEqual([]);
  expect(result.related).toHaveLength(121);
  expect(calls).toBe(7);
});

test("ambiguous provider titles stay compact in Stage-1 and reuse cached full duties on verdict 2 without refetching", async () => {
  const listing = {
    ...card("Software Engineer - Marketplaces"),
    listingText: "Our team develops and operates backend services.",
  };
  const readPage = vi.fn(() =>
    Promise.reject(new Error("Should reuse cached listingText without HTTP fetch")),
  );
  const requests: string[] = [];
  const client = {
    chatWithTools: vi.fn(
      (messages: Parameters<LLMClient["chatWithTools"]>[0]) => {
        const content = String(messages[1].content);
        requests.push(content);
        return Promise.resolve({
          content: JSON.stringify({
            keep: {
              0: content.includes(
                "Our team develops and operates backend services",
              )
                ? 1
                : 2,
            },
          }),
        });
      },
    ),
  };
  const result = await screenCards({
    client,
    readPage,
    cards: [listing],
    goals: {
      targetRoles: ["Backend Engineer"],
      relatedRoles: [],
      strategy: "target_roles",
    },
  });
  expect(result.related).toEqual([listing]);
  expect(result.related[0]?.listingText).toBe(listing.listingText);
  expect(result.seen).toEqual([]);
  expect(readPage).not.toHaveBeenCalled();
  expect(client.chatWithTools).toHaveBeenCalledTimes(2);
  expect(requests[0]).not.toContain(
    "Our team develops and operates backend services",
  );
  expect(requests[1]).toContain(
    "Our team develops and operates backend services",
  );
});

test("uncertain metadata receives the complete listing on its first model call", async () => {
  const description =
    "Useful duties. ".repeat(1000) +
    "Northstar Trellis" +
    "Useful duties. ".repeat(1000);
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: `<main><h1>Data Analyst</h1><p>${description}</p></main>`,
    }),
  );
  const client = {
    chatWithTools: vi.fn(
      (messages: Parameters<LLMClient["chatWithTools"]>[0]) =>
        Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: "Data Analyst",
                company: messages[1].content.includes("Northstar Trellis")
                  ? "Northstar Trellis"
                  : "",
                location: "Berlin",
                workModes: [],
                fullListingRead: true,
                sourceJobId: null,
                employmentType: null,
                seniority: null,
                salaryText: null,
                closed: false,
              },
            ],
          }),
        }),
    ),
  };
  const result = await readListings({
    client,
    cards: [card("Data Analyst")],
    readPage,
  });
  expect(result.jobs[0]?.company).toBe("Northstar Trellis");
  expect(result.jobs[0]?.description).toContain(description.trim());
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  expect(readPage).toHaveBeenCalledTimes(1);
});

test("single vacancies also preserve explicitly labelled employer and location after their heading", async () => {
  const html =
    '<header>ATS brand</header><main><article><h1>Backend Engineer</h1><p class="company">Hiring Employer</p><p class="job-location">Berlin · Hybrid</p><h2>Responsibilities</h2><p>Build reliable production APIs and maintain scalable data services with a cross-functional engineering team.</p><a href="/apply">Apply</a></article></main>';
  const readPage = vi.fn(() => Promise.resolve({ html, finalUrl: source.url }));
  const inventory = await collectSource({ source, readPage });
  const client = metadataClient("Hiring Employer", "Berlin", ["hybrid"]);
  const detail = await readListings({
    cards: inventory.cards,
    readPage,
    client,
  });
  expect(detail.failures).toEqual([]);
  expect(detail.jobs[0]).toMatchObject({
    title: "Backend Engineer",
    company: "Hiring Employer",
    location: "Berlin",
    workModes: ["hybrid"],
  });
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  expect(readPage).toHaveBeenCalledTimes(1);
});

test("a breadcrumb above a vacancy is not its hiring employer", () => {
  const html =
    '<main><p>Home · Careers</p><h1>Backend Engineer</h1><h2>About the role</h2><p>Build production services and collaborate with engineers on reliable software, APIs and data systems.</p><a href="/apply">Apply</a></main>';
  const [card] = readInventoryHtml(html, source.url, source).cards;
  expect(card?.companyHint).toBeUndefined();
  expect(card?.locationHint).toBeUndefined();
});

test("a known employer beside a breadcrumb still needs the real location read", async () => {
  const html =
    '<main><p>Home · Careers</p><h1>Backend Engineer</h1><p class="company">Real Employer</p><p>Berlin</p><h2>About the role</h2><p>Build production services and collaborate with engineers on reliable software, APIs and data systems.</p><a href="/apply">Apply</a></main>';
  const cards = readInventoryHtml(html, source.url, source).cards;
  expect(cards[0]?.companyHint).toBe("Real Employer");
  expect(cards[0]?.locationHint).toBeUndefined();
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({
        content: JSON.stringify({
          jobs: [
            {
              id: 0,
              title: "Backend Engineer",
              company: "Real Employer",
              location: "Berlin",
              workModes: [],
              fullListingRead: true,
              sourceJobId: null,
              employmentType: null,
              seniority: null,
              salaryText: null,
              closed: false,
            },
          ],
        }),
      }),
    ),
  };
  const result = await readListings({
    cards,
    client,
    readPage: () => Promise.resolve({ html, finalUrl: source.url }),
  });
  expect(result.jobs[0]?.location).toBe("Berlin");
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test.each([403, 429, 999, 404, 410, 500])(
  "a browser HTTP %s hands its failure to browser navigation",
  async (status) => {
    const navigateFallback = vi.fn(() =>
      Promise.resolve({
        cards: [],
        complete: false,
        pagesRead: 1,
        notes: [`The site returned HTTP ${status} after a browser attempt.`],
      }),
    );
    const result = await collectSource({
      source,
      lane: "browser",
      readPage: () => Promise.reject(new DiscoveryPageReadError(status)),
      navigateFallback,
    });
    expect(navigateFallback).toHaveBeenCalledOnce();
    expect(result.complete).toBe(false);
    expect(result.needsYou).not.toBe(true);
    expect(result.notes.join(" ")).toContain(`HTTP ${status}`);
    return Promise.resolve();
  },
);

test("a model-completed browser inventory can contain zero new cards", async () => {
  const inventory = await collectSource({
    source,
    lane: "browser",
    readPage: () =>
      Promise.resolve({
        html: '<div id="root"></div>',
        finalUrl: source.url,
      }),
    navigateFallback: () =>
      Promise.resolve({
        cards: [],
        pagesRead: 1,
        complete: true,
        notes: ["Finished"],
      }),
  });
  expect(inventory.complete).toBe(true);
  expect(inventory.notes.join(" ")).not.toContain("No listings were read");
});

test("unlabelled paragraphs after a card title are not location evidence", () => {
  const html =
    '<article><h2><a href="/jobs/1">Junior Data Analyst</a></h2><p>Example Analytics</p><p>Berlin, Germany</p><p>20 hours per week</p></article>';
  const cards = readInventoryHtml(html, source.url, source).cards;
  expect(cards).toHaveLength(1);
  expect(cards[0]?.locationHint).toBeUndefined();
});

test("a vacancy's published address overrides an incorrect card location hint", async () => {
  const title = "Junior Data Analyst";
  const html = `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: "Build SQL and Python dashboards with the analytics team in Berlin.", hiringOrganization: { name: "Example Analytics" }, jobLocation: { address: { addressLocality: "Berlin", addressCountry: "DE" } } })}</script><main><h1>${title}</h1><p>Example Analytics</p><p>Berlin, Germany</p><p>Build SQL and Python dashboards with the analytics team in Berlin.</p></main>`;
  const client = metadataClient("Example Analytics", "Berlin, Germany");
  const result = await readListings({
    cards: [{ ...card(title), locationHint: "Example Analytics" }],
    readPage: (url) => Promise.resolve({ html, finalUrl: url }),
    client,
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    company: "Example Analytics",
    location: "Berlin, Germany",
  });
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test("an employer-before-title card keeps its separate location without structured data", async () => {
  const html =
    '<article><p>Example Analytics</p><h2><a href="/jobs/1">Junior Data Analyst</a></h2><p>Berlin, Germany</p></article>';
  const cards = readInventoryHtml(html, source.url, source).cards;
  expect(cards[0]).toMatchObject({
    companyHint: "Example Analytics",
    locationHint: "Berlin, Germany",
  });
  const client = metadataClient("Example Analytics", "Berlin, Germany");
  const detail =
    "<main><h1>Junior Data Analyst</h1><p>Example Analytics</p><p>Berlin, Germany</p><p>Build SQL and Python dashboards with the analytics team.</p></main>";
  const result = await readListings({
    cards,
    readPage: (url) => Promise.resolve({ html: detail, finalUrl: url }),
    client,
  });
  expect(result.jobs[0]?.location).toBe("Berlin, Germany");
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
});

test.each([401, 403])(
  "an access wall at HTTP %s reaches browser navigation with settings as context",
  async (status) => {
    const readPage = () => Promise.reject(new DiscoveryPageReadError(status));
    const fallback = vi.fn(() =>
      Promise.resolve({
        cards: [card("Platform engineer")],
        complete: true,
        pagesRead: 1,
        notes: [],
      }),
    );
    const ordinary = await collectSource({
      source,
      lane: "browser",
      readPage,
      navigateFallback: fallback,
    });
    expect(ordinary.needsYou).not.toBe(true);
    expect(ordinary.complete).toBe(true);
    expect(fallback).toHaveBeenCalledOnce();
    const http = await collectSource({
      source,
      lane: "http",
      readPage,
      browserAccessAuthorized: true,
    });
    expect(http.requiresBrowser).toBe(true);
    expect(http.accessBlocked).not.toBe(true);
    const optedIn = await collectSource({
      source,
      lane: "browser",
      readPage,
      browserAccessAuthorized: true,
      navigateFallback: fallback,
    });
    expect(optedIn.complete).toBe(true);
    expect(optedIn.notes.join(" ")).not.toContain(`HTTP ${status}`);
    expect(optedIn.cards).toHaveLength(1);
    expect(fallback).toHaveBeenCalledTimes(2);
  },
);

test("an access recheck adds cards without replacing the incomplete browser collection", async () => {
  const readPage = vi
    .fn()
    .mockRejectedValueOnce(new DiscoveryPageReadError(401))
    .mockResolvedValue({
      html: '<main><h1>Open jobs</h1><article><h2><a href="/jobs/1">Platform engineer</a></h2><p>Example Company</p><p>Berlin</p></article></main>',
      finalUrl: source.url,
    });
  const result = await collectSource({
    source,
    lane: "browser",
    readPage,
    browserAccessAuthorized: true,
    navigateFallback: () =>
      Promise.resolve({
        cards: [card("Platform engineer", "jobs/other")],
        complete: false,
        pagesRead: 1,
        notes: [],
      }),
  });
  expect(readPage).toHaveBeenCalledTimes(2);
  expect(result.complete).toBe(false);
  expect(result.cards.map((item) => item.url).sort()).toEqual([
    source.url + "jobs/1",
    source.url + "jobs/other",
  ]);
  expect(result.notes.join(" ")).not.toContain("all observed pages covered");
  expect(result.notes.join(" ")).not.toContain("HTTP 401");
});

test("completed browser coverage replaces the initial load-more warning", async () => {
  const result = await collectSource({
    source,
    readPage: () =>
      Promise.resolve({
        finalUrl: source.url,
        html: '<main>Loading</main><script src="app.js"></script>',
      }),
    navigateFallback: () =>
      Promise.resolve({
        cards: [
          {
            sourceId: source.id,
            sourceLabel: source.label,
            url: `${source.url}/job`,
            title: "Analyst",
            text: "Analyst",
            cardFingerprint: "one",
          },
        ],
        pagesRead: 2,
        complete: true,
        notes: ["Every observed forward control was exhausted."],
      }),
  });
  expect(result.complete).toBe(true);
  expect(result.notes).toEqual([
    "Every observed forward control was exhausted.",
  ]);
});

test("missing title/company parses and a different heading still reach the model with the complete listing", async () => {
  const middle = "Special requirement in the middle: Albanian and TypeScript.";
  const text = "Duties ".repeat(8000) + middle + " Details".repeat(8000);
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>((messages) => {
    expect(messages[1].content).toContain(middle);
    expect(messages[1].content).toContain("The last requirement");
    return Promise.resolve({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: "",
            company: "",
            location: "",
            workModes: [],
            fullListingRead: true,
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            isListing: true,
          },
        ],
      }),
    });
  });
  const result = await readListings({
    cards: [card("Inxhinier Softueri")],
    contextWindowTokens: 1_000_000,
    client: { chatWithTools },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: `<main><h2>Përshkrimi</h2><p>${text}</p><p>The last requirement</p></main><script>app()</script>`,
      }),
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0]).toMatchObject({
    title: "Inxhinier Softueri",
    company: "Company not stated",
  });
  expect(result.jobs[0]?.description).toContain(middle);
  expect(result.jobs[0]?.description).toContain("The last requirement");
  expect(chatWithTools).toHaveBeenCalledOnce();
});

test("a page the reader calls an index of vacancies is returned for collection, not saved or failed", async () => {
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
    Promise.resolve({
      content: JSON.stringify({
        jobs: [
          {
            id: 0,
            title: "",
            company: "",
            location: "",
            workModes: [],
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            isListing: false,
            index: true,
          },
        ],
      }),
    }),
  );
  const index = card("DevOps and Sysadmin Jobs");
  const result = await readListings({
    cards: [index],
    client: { chatWithTools },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: "<main><h1>DevOps and Sysadmin Jobs</h1><p>Latest remote DevOps postings from many employers, each with its own page.</p></main>",
      }),
  });
  expect(result).toEqual({
    jobs: [],
    failures: [],
    indexes: [{ requestedUrl: index.url, indexUrl: index.url }],
  });
  expect(chatWithTools.mock.calls[0]?.[0][0]?.content).toContain(
    "Set index=true only for a distinct sub-index the card represents",
  );
});

test("the model screens new cards from the card; a listing is fetched only when it asks", async () => {
  const cards = [card("Kfz-Sachverständiger"), card("Interface Steward")];
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html: "<main><h1>Interface Steward</h1><p>Build React and TypeScript interfaces for a design system.</p></main>",
    }),
  );
  const inputs: { titles: unknown[][] }[] = [];
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>((messages) => {
    const data = JSON.parse(String(messages[1].content)) as {
      titles: unknown[][];
    };
    inputs.push(data);
    return Promise.resolve({
      content:
        inputs.length === 1 ? '{"keep":{"0":0,"1":2}}' : '{"keep":{"0":1}}',
    });
  });
  const result = await screenCards({
    cards,
    client: { chatWithTools },
    readPage,
    goals: {
      targetRoles: ["Frontend Engineer"],
      relatedRoles: [],
      strategy: "wide_net",
    },
  });
  expect(inputs[0].titles.every((row) => row[3] === null)).toBe(true);
  expect(chatWithTools.mock.calls[0]?.[0][0]?.content).toContain(
    "you may also return 2",
  );
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(readPage.mock.calls[0]?.[0]).toBe(cards[1].url);
  expect(inputs[1].titles).toHaveLength(1);
  expect(result.related.map((row) => row.url)).toEqual([cards[1].url]);
  expect(result.seen.map((row) => row.url)).toEqual([cards[0].url]);
  expect(result.gone).toEqual([]);
});

test.each([404, 410])(
  "a listing the site answers HTTP %s for is gone: no browser read and no profession judgment",
  async (status) => {
    const removed = card("Interface Steward");
    const readPage = vi.fn(() =>
      Promise.reject(new DiscoveryPageReadError(status)),
    );
    const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(() =>
      Promise.resolve({ content: '{"keep":{"0":2}}' }),
    );
    const result = await screenCards({
      cards: [removed],
      client: { chatWithTools },
      readPage,
      goals: {
        targetRoles: ["Frontend Engineer"],
        relatedRoles: [],
        strategy: "wide_net",
      },
    });
    expect(readPage).toHaveBeenCalledOnce();
    expect(readPage.mock.calls[0]).not.toContainEqual(
      expect.objectContaining({ rendered: true }),
    );
    expect(chatWithTools).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      related: [],
      seen: [],
      failed: [],
      gone: [removed.url],
    });

    const read = await readListings({
      cards: [removed],
      client: { chatWithTools },
      readPage,
    });
    expect(read).toEqual({ jobs: [], failures: [], closed: [removed.url] });
    expect(chatWithTools).toHaveBeenCalledOnce();
  },
);

test("hidden promotional markup is not a vacancy card, and unlinked published vacancies leave coverage incomplete", async () => {
  const posting = (title: string) =>
    `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: `${title} duties` })}</script>`;
  const html = `<main><table><tr class="placeholder job"><td></td></tr></table>${posting("Backend Engineer")}${posting("Product Designer")}</main><div style="display:none;position:fixed"><a href="/premium"><h2>Unlock remote jobs with Premium</h2><p>Be the first to apply to 100,000+ remote jobs.</p></a></div>`;
  expect(
    readInventoryHtml(html, source.url, source).cards.map((row) => row.url),
  ).toEqual([]);
  const result = await collectSource({
    source,
    lane: "http",
    readPage: (url) => Promise.resolve({ html, finalUrl: url }),
  });
  expect(result.cards).toEqual([]);
  expect(result.complete).toBe(false);
  expect(result.requiresBrowser).toBe(true);
  expect(result.notes.join(" ")).toContain(
    "2 published vacancies at https://board.example/ have no address of their own",
  );
});

test("a page read caches shared navigation and keeps each full listing recoverable", async () => {
  const nav = '<a href="/jobs">All jobs</a><a href="/about">About</a>';
  const html = (title: string, extra: string) =>
    `<body>${nav}<main><h1>${title}</h1><p>Build the synthetic order service for venues.</p>${extra}</main></body>`;
  const pages: Record<string, string> = {
    "https://board.example/one": html("One", '<a href="/apply/one">Apply</a>'),
    "https://board.example/two": html("Two", '<a href="/apply/two">Apply</a>'),
  };
  const requests: Parameters<LLMClient["chatWithTools"]>[0][] = [];
  const leads: Array<string | undefined> = [];
  const visibleText = (title: string) =>
    `All jobs\nAbout\n${title}\nBuild the synthetic order service for venues.\nApply`;
  const client: LLMClient = {
    chatWithTools: (messages, _tools, options) => {
      requests.push(messages);
      leads.push(options?.stableLead);
      return Promise.resolve({
        content: JSON.stringify({
          jobs: [0, 1].map((id) => ({
            id,
            title: id ? "Two" : "One",
            company: "Real Employer",
            location: "Berlin",
            workModes: [],
            fullListingRead: true,
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            closed: false,
          })),
        }),
      });
    },
  };
  await readListings({
    client,
    cards: [card("One", "one"), card("Two", "two")],
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: pages[url],
        visibleText: visibleText(url.endsWith("one") ? "One" : "Two"),
      }),
  });
  expect(requests).toHaveLength(1);
  const input = JSON.parse(requests[0][1].content) as {
    textOnEveryPage: string[];
    linksOnEveryPage: { label: string; url: string }[];
    listings: {
      links: { label: string; url: string }[];
      pageText: Array<string | number>;
      description?: string;
    }[];
  };
  const { textOnEveryPage } = input;
  expect(Object.keys(input)).toEqual([
    "textOnEveryPage",
    "linksOnEveryPage",
    "listings",
  ]);
  expect(leads).toEqual([
    JSON.stringify({
      textOnEveryPage,
    }).slice(0, -1),
  ]);
  expect(textOnEveryPage[0]).toBe("All jobs\nAbout\n");
  expect(input.linksOnEveryPage.map((link) => link.label)).toEqual([
    "All jobs",
    "About",
  ]);
  expect(input.listings.map((listing) => listing.links)).toEqual([
    [{ label: "Apply", url: "https://board.example/apply/one" }],
    [{ label: "Apply", url: "https://board.example/apply/two" }],
  ]);
  for (const [id, listing] of input.listings.entries()) {
    expect(
      listing.pageText
        .map((piece) =>
          typeof piece === "number" ? textOnEveryPage[piece] : piece,
        )
        .join(""),
    ).toBe(visibleText(id === 0 ? "One" : "Two"));
    expect(listing).not.toHaveProperty("description");
  }
});

test("a restarted collection reads no page it had finished and continues from the pages they led to", async () => {
  const page = (n: number) =>
    `<article><p>Employer ${n}</p><h2><a href="/posting?id=${n}">Data Analyst ${n}</a></h2><p>Berlin</p></article>${n < 4 ? `<nav><a href="/?page=${n + 1}" rel="next">Next</a></nav>` : ""}`;
  const number = (url: string) =>
    Number(new URL(url).searchParams.get("page") ?? 1);
  const readPage = vi.fn((url: string) =>
    Promise.resolve({ finalUrl: url, html: page(number(url)) }),
  );
  // A durable log shared by both runs, as the store keeps it.
  const logged = new Map<string, readonly string[]>();
  const pageLog = {
    urls: () => logged.keys(),
    links: (url: string) => logged.get(url) ?? null,
    record: vi.fn((url: string, finalUrl: string, links: readonly string[]) => {
      logged.set(url, links);
      logged.set(finalUrl, links);
    }),
  };
  const accepted: string[] = [];
  const interrupt = new AbortController();
  await expect(
    collectSource({
      source,
      readPage,
      pageLog,
      signal: interrupt.signal,
      onPage: (cards) => {
        accepted.push(...cards.map((card) => card.url));
        // The app quits while page 3's cards are being accepted.
        if (accepted.length === 3) {
          interrupt.abort();
          throw interrupt.signal.reason;
        }
      },
    }),
  ).rejects.toBeDefined();
  // Page 3 is not logged: its acceptance did not finish.
  expect([...logged.keys()]).toEqual([
    "https://board.example/",
    "https://board.example/?page=2",
  ]);
  readPage.mockClear();
  const resumed = await collectSource({
    source,
    readPage,
    pageLog,
    onPage: (cards) => {
      accepted.push(...cards.map((card) => card.url));
    },
  });
  expect(readPage.mock.calls.map(([url]) => url)).toEqual([
    "https://board.example/?page=3",
    "https://board.example/?page=4",
  ]);
  expect(resumed).toMatchObject({ complete: true, resumed: true });
  expect(resumed.cards.map((card) => card.url)).toEqual([
    "https://board.example/posting?id=3",
    "https://board.example/posting?id=4",
  ]);
  expect([...new Set(accepted)]).toHaveLength(4);
});

test("a page another lane must finish is not logged as read", async () => {
  const record = vi.fn();
  const inventory = await collectSource({
    source,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: '<main>Loading</main><script src="app.js"></script>',
      }),
    pageLog: { urls: () => [], links: () => null, record },
  });
  expect(inventory).toMatchObject({ complete: false, requiresBrowser: true });
  expect(record).not.toHaveBeenCalled();
});

test("a finished public feed is logged after acceptance and skipped on restart", async () => {
  const board = { ...source, url: "https://jobs.ashbyhq.com/synthetic" };
  const readPage = vi.fn((url: string) =>
    Promise.resolve({
      finalUrl: url,
      html:
        url === board.url
          ? "<title>Synthetic Careers</title>"
          : JSON.stringify({
              jobs: [
                {
                  id: "7",
                  title: "Platform Engineer",
                  jobUrl: `${board.url}/7`,
                  descriptionPlain: "Build and maintain the release service.",
                },
              ],
            }),
    }),
  );
  const pages = new Map<string, readonly string[]>();
  const onPage = vi.fn();
  const record = vi.fn(
    (url: string, finalUrl: string, links: readonly string[]) => {
      pages.set(url, links);
      pages.set(finalUrl, links);
    },
  );
  const pageLog = {
    urls: () => pages.keys(),
    links: (url: string) => pages.get(url) ?? null,
    record,
  };
  const input = { source: board, readPage, pageLog, onPage };

  expect(await collectSource(input)).toMatchObject({ complete: true });
  expect(onPage).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(board.url, board.url, []);
  expect(onPage.mock.invocationCallOrder[0]).toBeLessThan(
    record.mock.invocationCallOrder[0],
  );
  readPage.mockClear();

  expect(await collectSource(input)).toMatchObject({
    complete: true,
    resumed: true,
    cards: [],
  });
  expect(readPage).not.toHaveBeenCalled();
});

test("an interrupted provider inventory resumes from the next unaccepted API page", async () => {
  const board = { ...source, url: "https://jobs.lever.co/synthetic" };
  const controller = new AbortController();
  const pages = new Map<string, readonly string[]>();
  const pageLog = {
    urls: () => pages.keys(),
    links: (url: string) => pages.get(url) ?? null,
    record: (url: string, _finalUrl: string, links: readonly string[]) => {
      pages.set(url, links);
    },
  };
  const providerRows = (start: number, length: number) =>
    Array.from({ length }, (_, index) => ({
      text: "Platform Engineer",
      hostedUrl: `${board.url}/${start + index}`,
      descriptionPlain: "Maintain the release service.",
    }));
  const readPage = vi.fn((url: string) => {
    if (url === board.url)
      return Promise.resolve({
        finalUrl: url,
        html: "<title>Synthetic Careers</title>",
      });
    const offset = Number(new URL(url).searchParams.get("skip"));
    if (offset === 250 && !controller.signal.aborted) {
      controller.abort();
      return Promise.reject(new Error("The test interrupted the feed."));
    }
    return Promise.resolve({
      finalUrl: url,
      html: JSON.stringify(providerRows(offset, offset === 0 ? 250 : 1)),
    });
  });
  const accepted: number[] = [];
  const input = {
    source: board,
    readPage,
    pageLog,
    onPage: (cards: ListingCard[]) => {
      accepted.push(cards.length);
    },
  };
  await expect(
    collectSource({ ...input, signal: controller.signal }),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(accepted).toEqual([250]);
  expect(pages.has(board.url)).toBe(false);
  readPage.mockClear();

  const resumed = await collectSource(input);
  expect(accepted).toEqual([250, 1]);
  expect(resumed).toMatchObject({ complete: true, resumed: true });
  expect(resumed.cards.map(({ url }) => url)).toEqual([`${board.url}/250`]);
  expect(
    readPage.mock.calls.map(([url]) => url).filter((url) => url !== board.url),
  ).toEqual([
    "https://api.lever.co/v0/postings/synthetic?mode=json&limit=250&skip=250",
  ]);
});

test("an unchanged provider page keeps its cards and leaves inventory for the browser to finish", async () => {
  const board = { ...source, url: "https://jobs.lever.co/synthetic" };
  const items = Array.from({ length: 250 }, (_, index) => ({
    text: "Platform Engineer",
    hostedUrl: `${board.url}/${index}`,
    descriptionPlain: "Maintain the release service.",
  }));
  const readPage = vi.fn((url: string) => {
    if (url === board.url)
      return Promise.resolve({
        finalUrl: url,
        html: "<title>Synthetic Careers</title>",
      });
    // The fixture rejects a request past the repeat to catch an unbounded loop.
    if (Number(new URL(url).searchParams.get("skip")) > 250)
      return Promise.reject(new Error("The same page was requested again."));
    return Promise.resolve({ finalUrl: url, html: JSON.stringify(items) });
  });
  const result = await collectSource({ source: board, readPage });
  expect(result).toMatchObject({ complete: false, requiresBrowser: true });
  expect(result.cards).toHaveLength(250);
  expect(readPage).toHaveBeenCalledTimes(3);
});

test("an empty public feed defers confirmation to the board page", async () => {
  const board = { ...source, url: "https://jobs.ashbyhq.com/synthetic" };
  const result = await collectSource({
    source: board,
    readPage: (url) =>
      Promise.resolve({ finalUrl: url, html: JSON.stringify({ jobs: [] }) }),
  });
  expect(result).toMatchObject({
    cards: [],
    complete: false,
    requiresBrowser: true,
  });
  expect(result.emptyConfirmed).toBeUndefined();
});

test("listing reads hand each finished group over before the other groups end", async () => {
  const cards = [
    { ...card("Data Analyst", "a"), providerFacts: undefined },
    card("Missing", "gone"),
    card("Senior Data Analyst", "b"),
  ];
  const readPage = vi.fn((url: string) =>
    url.endsWith("/gone")
      ? Promise.reject(new DiscoveryPageReadError(404))
      : Promise.resolve({
          finalUrl: url,
          html: `<main><h1>${url.endsWith("/a") ? "Data Analyst" : "Senior Data Analyst"}</h1><p>${"Build reporting. ".repeat(40)}</p></main>`,
        }),
  );
  const groups: { urls: string[]; jobs: number; closed: string[] }[] = [];
  const result = await readListings({
    client: metadataClient(),
    readPage,
    cards,
    onRead: (read, part) => {
      groups.push({
        urls: read.map((card) => card.url),
        jobs: part.jobs.length,
        closed: part.closed ?? [],
      });
    },
  });
  // The removed listing is final after its fetch; the model's batch follows.
  expect(groups[0]).toEqual({
    urls: ["https://board.example/gone"],
    jobs: 0,
    closed: ["https://board.example/gone"],
  });
  expect(
    groups
      .slice(1)
      .flatMap((group) => group.urls)
      .sort(),
  ).toEqual(["https://board.example/a", "https://board.example/b"]);
  expect(groups.reduce((n, group) => n + group.jobs, 0)).toBe(
    result.jobs.length,
  );
  expect(result.jobs).toHaveLength(2);
});

test("screening hands each batch's verdicts, related and unrelated, over as they are decided", async () => {
  const cards = [card("Data Analyst"), card("Nurse"), card("Chef")];
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":1,"1":0,"2":0}}' }),
    ),
  };
  const kept: string[][] = [];
  const result = await screenCards({
    client,
    cards,
    goals: {
      targetRoles: ["Data Analyst"],
      relatedRoles: [],
      strategy: "related_roles",
    },
    onSeen: (seen) => {
      // Handed over before screening returns.
      expect(client.chatWithTools).toHaveBeenCalledOnce();
      kept.push(seen.map((card) => `${card.verdict} ${card.url}`));
    },
  });
  expect(kept).toEqual([
    [
      "unrelated https://board.example/Nurse",
      "unrelated https://board.example/Chef",
    ],
    ["related https://board.example/Data Analyst"],
  ]);
  expect(result.seen.map((card) => card.url)).toEqual([
    "https://board.example/Nurse",
    "https://board.example/Chef",
  ]);
});

test("a card judged related before a restart is read again without another screening call", async () => {
  const cards = [card("Data Analyst"), card("Nurse"), card("Saved")];
  const goals = {
    targetRoles: ["Data Analyst"],
    relatedRoles: [],
    strategy: "related_roles" as const,
  };
  const client = {
    chatWithTools: vi.fn(() =>
      Promise.resolve({ content: '{"keep":{"0":1,"1":0}}' }),
    ),
  };
  const verdicts: SeenListingCard[] = [];
  const first = await screenCards({
    client,
    cards: cards.slice(0, 2),
    goals,
    onSeen: (seen) => {
      verdicts.push(...seen);
    },
  });
  expect(first.related.map((card) => card.title)).toEqual(["Data Analyst"]);
  // The next process: the related card's read had not finished.
  const published: string[] = [];
  const again = await screenCards({
    client,
    cards,
    goals,
    lookupSeenCards: (asked) =>
      Promise.resolve(
        verdicts.filter((verdict) =>
          asked.some(
            (card) =>
              card.url === verdict.url &&
              card.cardFingerprint === verdict.cardFingerprint,
          ),
        ),
      ),
    // A saved posting is not read again, whatever its verdict.
    lookupKnownUrls: () => Promise.resolve([cards[2].url]),
    onRelated: (related) => {
      published.push(...related.map((card) => card.title));
      return Promise.resolve();
    },
  });
  expect(client.chatWithTools).toHaveBeenCalledOnce();
  expect(again.related.map((card) => card.title)).toEqual(["Data Analyst"]);
  expect(published).toEqual(["Data Analyst"]);
  expect(again.seen).toEqual([]);
});

test("an HTTP listing read carries the requested and redirected listing URLs as alternateUrls without polluting closed redirects", async () => {
  const oldUrl = "https://board.example/acme/full-stack-engineer";
  const newUrl = "https://board.example/jobs?id=72023";
  const closedOld = "https://board.example/acme/closed-role";
  const closedLanding = "https://board.example/jobs?notice=unavailable#role";
  const client = metadataClient();
  client.chatWithTools.mockResolvedValueOnce({
    content: JSON.stringify({
      jobs: [
        {
          id: 0,
          title: "Full-stack Engineer",
          company: "Acme",
          location: "Remote",
          workModes: ["remote"],
          sourceJobId: "72023",
          employmentType: null,
          seniority: null,
          salaryText: null,
          canonicalUrl: newUrl,
          applyUrl: "https://board.example/apply-form?id=72023",
          fullListingRead: true,
        },
        {
          id: 1,
          title: "Closed Role",
          company: "Acme",
          location: "Remote",
          workModes: ["remote"],
          sourceJobId: null,
          employmentType: null,
          seniority: null,
          salaryText: null,
          canonicalUrl: closedOld,
          applyUrl: null,
          closed: true,
          fullListingRead: false,
        },
      ],
    }),
  });
  const result = await readListings({
    cards: [
      { ...card("Full-stack Engineer"), url: oldUrl },
      { ...card("Closed Role"), url: closedOld },
    ],
    client,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url === oldUrl ? newUrl : closedLanding,
        html:
          url === oldUrl
            ? "<main><h1>Full-stack Engineer</h1><p>Full vacancy description.</p></main>"
            : "<main><h1>Open jobs</h1><p>This role is no longer open.</p></main>",
      }),
  });
  expect(result.failures).toEqual([]);
  expect(result.indexes).toBeUndefined();
  expect(client.chatWithTools.mock.calls[0]?.[0][0]?.content).toContain(
    "redirects to its main jobs index or search home, return the requested vacancy with its original canonicalUrl, isListing=true, closed=true and index=false",
  );
  expect(result.jobs[0]).toMatchObject({
    url: newUrl,
    alternateUrls: [oldUrl],
  });
  expect(result.jobs[1]).toMatchObject({
    url: closedOld,
    hiddenReason: "Closed: this vacancy is no longer accepting applications.",
  });
  expect(result.jobs[1]?.alternateUrls).toBeUndefined();
});

test("readListings signals structured rateLimited failures on HTTP 429 without deferring them to the browser", async () => {
  const result = await readListings({
    cards: [card("Backend Engineer", "rate-limited")],
    client: metadataClient(),
    readPage: () =>
      Promise.reject(
        new DiscoveryPageReadError(429, "https://board.example/rate-limited", {
          rateLimited: true,
          retryAfterMs: 12_000,
          pacingHost: "board.example",
        }),
      ),
  });
  expect(result.jobs).toEqual([]);
  expect(result.failures).toEqual([
    expect.objectContaining({
      url: "https://board.example/rate-limited",
      rateLimited: true,
      retryAfterMs: 12_000,
      pacingHost: "board.example",
    }),
  ]);
  expect(result.failures[0]?.requiresBrowser).toBeUndefined();
});

test("page_read passes stableSystem and warms the shared system cache across concurrent batches from different sites", async () => {
  const signal = new AbortController().signal;
  let releaseFirst!: () => void;
  const firstPending = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  const seenOptions: Array<Parameters<LLMClient["chatWithTools"]>[2]> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      async (_messages, _tools, options) => {
        calls += 1;
        seenOptions.push(options);
        if (calls === 1) await firstPending;
        return {
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: "Engineer",
                company: "Acme",
                location: "Remote",
                workModes: ["remote"],
                sourceJobId: null,
                employmentType: null,
                seniority: null,
                salaryText: null,
                canonicalUrl: `https://site-${calls}.example/job`,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                fullListingRead: true,
              },
            ],
          }),
        };
      },
    ),
  };

  const first = readListings({
    cards: [{ ...card("Engineer A", "a"), url: "https://site-1.example/job" }],
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: "<main><h1>Engineer A</h1><p>Site 1 unique body text.</p></main>",
      }),
  });
  const second = readListings({
    cards: [{ ...card("Engineer B", "b"), url: "https://site-2.example/job" }],
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: "<main><h1>Engineer B</h1><p>Site 2 completely different body.</p></main>",
      }),
  });

  await vi.waitFor(() => expect(client.chatWithTools).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  await Promise.resolve();
  // Second batch waits for the lead page_read request to complete even though
  // each single-page batch has no shared user stableLead.
  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  expect(seenOptions[0]?.stableSystem).toContain(
    "Read listing metadata faithfully",
  );

  releaseFirst();
  await Promise.all([first, second]);
  expect(client.chatWithTools).toHaveBeenCalledTimes(2);
  expect(seenOptions[1]?.stableSystem).toBe(seenOptions[0]?.stableSystem);
});

test("page_read keeps byte-identical system, textOnEveryPage, and linksOnEveryPage cache prefixes across 5-page, differing-overlap, and 1-page tail batches", async () => {
  const signal = new AbortController().signal;
  const captured: Array<{
    system: string;
    user: string;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
  }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        const user = messages[1].content;
        const parsed = JSON.parse(user) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        captured.push({
          system: messages[0].content,
          user,
          stableSystem: options?.stableSystem,
          stableLead: options?.stableLead,
          stableLeadEnd: options?.stableLeadEnd,
        });
        return Promise.resolve({
          content: JSON.stringify({
            jobs: parsed.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: `https://board.example/apply/${item.id}`,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
            })),
          }),
        });
      },
    ),
  };

  const navHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a><a href="https://board.example/post">Post a job</a></nav>';
  const headerText = "Site name: Example Board\nAll jobs\nAbout\nPost a job\n";
  const footerText =
    "Privacy Policy\nTerms of Service\nCopyright Example Board";
  const makePage = (
    slug: string,
    title: string,
    extraBanner: string,
    extraLink?: string,
  ) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body>${navHtml}${extraLink ? `<a href="${extraLink}">Category</a>` : ""}<main><h1>${title}</h1><p>${extraBanner}</p><p>Build reliable backend services for ${slug}.</p><a href="https://board.example/apply/${slug}">Apply now</a></main></body></html>`,
    visibleText: `${headerText}\n${extraBanner}\n${title}\nBuild reliable backend services for ${slug}.\n\n${footerText}`,
  });

  const makeCard = (slug: string, title: string): ListingCard => ({
    ...card(title, slug),
    url: `https://board.example/jobs/${slug}`,
  });

  const pages = new Map<string, ReturnType<typeof makePage>>();
  const batch1Cards: ListingCard[] = [];
  for (let i = 1; i <= 5; i++) {
    const slug = `b1-${i}`;
    batch1Cards.push(makeCard(slug, `Role B1 ${i}`));
    pages.set(
      `https://board.example/jobs/${slug}`,
      makePage(slug, `Role B1 ${i}`, `Posted ${i} days ago\nListing meta`),
    );
  }
  const batch2Cards: ListingCard[] = [];
  for (let i = 1; i <= 5; i++) {
    const slug = `b2-${i}`;
    batch2Cards.push(makeCard(slug, `Role B2 ${i}`));
    // Every page in batch 2 shares an accidental banner + category link absent from batch 1.
    pages.set(
      `https://board.example/jobs/${slug}`,
      makePage(
        slug,
        `Role B2 ${i}`,
        "Posted 8 days ago\nCategory: DevOps and Sysadmin",
        "https://board.example/categories/devops",
      ),
    );
  }
  const tailCard = makeCard("tail-1", "Role Tail 1");
  pages.set(
    tailCard.url,
    makePage("tail-1", "Role Tail 1", "Posted 2 hours ago\nUnique tail banner"),
  );

  const readPage = (url: string) => Promise.resolve(pages.get(url)!);
  await readListings({
    cards: batch1Cards,
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage,
  });
  await readListings({
    cards: batch2Cards,
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage,
  });
  await readListings({
    cards: [tailCard],
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage,
  });

  expect(captured).toHaveLength(3);
  const [first, second, tail] = captured;
  // All three batches (5-page, differing-overlap 5-page, and 1-page tail) have
  // byte-identical system, stableLead (textOnEveryPage), stableLeadEnd (linksOnEveryPage),
  // and full user prefix right up through the end of linksOnEveryPage!
  expect(first.system).toBe(second.system);
  expect(first.system).toBe(tail.system);
  expect(first.stableLead).toBeTruthy();
  expect(first.stableLeadEnd).toBeTruthy();
  expect(second.stableLead).toBe(first.stableLead);
  expect(tail.stableLead).toBe(first.stableLead);
  expect(second.stableLeadEnd).toBe(first.stableLeadEnd);
  expect(tail.stableLeadEnd).toBe(first.stableLeadEnd);

  const fullPrefix = first.stableLead! + first.stableLeadEnd!;
  expect(first.user.startsWith(fullPrefix)).toBe(true);
  expect(second.user.startsWith(fullPrefix)).toBe(true);
  expect(tail.user.startsWith(fullPrefix)).toBe(true);

  type ParsedPageRead = {
    textOnEveryPage: string[];
    linksOnEveryPage: Array<{ label: string; url: string }>;
    listings: Array<{
      url: string;
      pageText: string | Array<string | number>;
      links: Array<{ label: string; url: string }>;
    }>;
  };
  const firstParsed = JSON.parse(first.user) as ParsedPageRead;
  // Verify lossless pageText and links reconstruction on every batch, including the 1-page tail.
  for (const [reqIndex, req] of captured.entries()) {
    const parsed = JSON.parse(req.user) as ParsedPageRead;
    expect(parsed.textOnEveryPage).toEqual(firstParsed.textOnEveryPage);
    expect(parsed.linksOnEveryPage).toEqual(firstParsed.linksOnEveryPage);
    for (const listing of parsed.listings) {
      const reconstructed = Array.isArray(listing.pageText)
        ? listing.pageText
            .map((piece) =>
              typeof piece === "number" ? parsed.textOnEveryPage[piece] : piece,
            )
            .join("")
        : listing.pageText;
      expect(reconstructed).toBe(pages.get(listing.url)!.visibleText);
      const allLinkUrls = [
        ...parsed.linksOnEveryPage.map((l) => l.url),
        ...listing.links.map((l) => l.url),
      ];
      expect(allLinkUrls).toContain("https://board.example/jobs");
      if (reqIndex === 1) {
        expect(listing.links.map((l) => l.url)).toContain(
          "https://board.example/categories/devops",
        );
      }
    }
  }
});

test("readListings preserves card.closed=true as hiddenReason='Closed: ...' even when the metadata model returns closed=false", async () => {
  const closedCard: ListingCard = {
    ...card("Claims Software Engineer", "claims-8587"),
    closed: true,
  };
  const result = await readListings({
    client: {
      chatWithTools: vi.fn(() =>
        Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: "Claims Software Engineer",
                company: "Claims Co",
                location: "Remote",
                workModes: ["remote"],
                sourceJobId: "8587",
                employmentType: "Full-time",
                seniority: null,
                salaryText: null,
                canonicalUrl: closedCard.url,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                fullListingRead: true,
              },
            ],
          }),
        }),
      ),
    },
    readPage: () =>
      Promise.resolve({
        finalUrl: closedCard.url,
        html: "<html><body><main><h1>Claims Software Engineer</h1><p>Build claims APIs. Application deadline: Nov 16.</p></main></body></html>",
      }),
    cards: [closedCard],
  });

  expect(result.failures).toEqual([]);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.hiddenReason).toMatch(/^Closed:/);
});

test("page_read passes resolvedLandingUrl and redirect facts so non-posting login, error, or blog URLs are not recorded as applyUrl", async () => {
  const requested = card("Frontend Engineer", "fe-redirect");
  const redirectedLogin = "https://accounts.example.test/sign-in?next=%2Fapply";
  let seenSystemPrompt = "";
  let seenListing: Record<string, unknown> | undefined;

  const result = await readListings({
    cards: [requested],
    client: {
      chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
        seenSystemPrompt = String(messages[0]?.content ?? "");
        const payload = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          listings: Array<Record<string, unknown>>;
        };
        seenListing = payload.listings[0];
        return Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: requested.title,
                company: "Example Co",
                location: "Remote",
                workModes: ["remote"],
                sourceJobId: null,
                employmentType: null,
                seniority: null,
                salaryText: null,
                canonicalUrl: requested.url,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                fullListingRead: true,
              },
            ],
          }),
        });
      }),
    },
    readPage: () =>
      Promise.resolve({
        finalUrl: redirectedLogin,
        html: "<html><body><main><h1>Frontend Engineer</h1><p>Build web apps. Sign in to apply.</p><a href='https://accounts.example.test/sign-in'>Sign in</a><a href='https://employer.example/blog/culture'>Engineering blog</a></main></body></html>",
      }),
  });

  expect(seenListing).toMatchObject({
    url: requested.url,
    finalUrl: redirectedLogin,
    resolvedLandingUrl: redirectedLogin,
    redirectedFromRequestedUrl: true,
  });
  expect(seenSystemPrompt).toContain("resolvedLandingUrl");
  expect(seenSystemPrompt).toContain(
    "never record a generic login/account portal, error/unavailable page, blog/news/editorial article, homepage, navigation link, or help article as applyUrl",
  );
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.applyUrl).toBeNull();
});

test("collectSource stops paginated HTTP boards cleanly at the postedWithin boundary without jumping to trailing archive pages", async () => {
  const MS_PER_DAY = 86_400_000;
  const nowMs = Date.now();
  const iso = (daysAgo: number) =>
    new Date(nowMs - daysAgo * MS_PER_DAY).toISOString();
  const pageHtml = (
    pageNum: number,
    cards: Array<{ id: number; daysAgo: number }>,
  ) =>
    `<main>` +
    cards
      .map(
        ({ id, daysAgo }) =>
          `<article class="job"><p class="company">Co ${id}</p><h2><a href="/jobs/${id}">Software Engineer ${id}</a></h2><p>Remote</p><time datetime="${iso(daysAgo)}">${daysAgo}d</time></article>`,
      )
      .join("") +
    `<nav aria-label="Pagination">` +
    `<a href="/jobs?page=${pageNum + 1}" rel="next">Next</a>` +
    `<a href="/jobs?page=201">201</a><a href="/jobs?page=202">202</a>` +
    `</nav></main>`;

  const pages = new Map<string, string>([
    [
      "https://board.example/jobs",
      pageHtml(1, [
        { id: 1, daysAgo: 1 },
        { id: 2, daysAgo: 3 },
      ]),
    ],
    [
      "https://board.example/jobs?page=2",
      pageHtml(2, [
        { id: 3, daysAgo: 10 },
        { id: 4, daysAgo: 12 },
      ]),
    ],
    [
      "https://board.example/jobs?page=3",
      pageHtml(3, [
        { id: 5, daysAgo: 16 },
        { id: 6, daysAgo: 19 },
      ]),
    ],
    [
      "https://board.example/jobs?page=4",
      pageHtml(4, [{ id: 7, daysAgo: 25 }]),
    ],
  ]);
  const visited: string[] = [];
  const inventory = await collectSource({
    source: {
      id: "board",
      label: "Board",
      url: "https://board.example/jobs",
    },
    postedWithinCutoffMs: nowMs - 7 * MS_PER_DAY,
    postedWithinDays: 7,
    depth: "quick",
    readPage: (url) => {
      visited.push(url);
      return Promise.resolve({
        finalUrl: url,
        html: pages.get(url) ?? "<main></main>",
      });
    },
  });

  expect(visited).toEqual([
    "https://board.example/jobs",
    "https://board.example/jobs?page=2",
    "https://board.example/jobs?page=3",
  ]);
  expect(inventory).toMatchObject({
    complete: true,
    requiresBrowser: false,
    stoppedAtBoundary: true,
    outsideWindowCount: 4,
    pagesRead: 3,
  });
  expect(inventory.cards.map((c) => c.title)).toEqual([
    "Software Engineer 1",
    "Software Engineer 2",
  ]);
});

test("collectSource uses model-led selectRelevantDirectories on multi-directory hubs and drops unselected preview cards", async () => {
  const hubHtml = `<main>
    <section class="jobs">
      <h2>Programming</h2>
      <article class="job"><p class="company">Northwind</p><h2><a href="/jobs/eng-preview">Backend Engineer</a></h2><p>Anywhere</p></article>
      <a href="/categories/programming">View all Programming jobs</a>
    </section>
    <section class="jobs">
      <h2>Customer Support</h2>
      <article class="job"><p class="company">SupportCo</p><h2><a href="/jobs/support-preview">Support Specialist</a></h2><p>USA Only</p></article>
      <a href="/categories/customer-support">View all Customer Support jobs</a>
    </section>
  </main>`;
  const programmingHtml = `<main>
    <article class="job"><p class="company">Northwind</p><h2><a href="/jobs/eng-full-1">Staff Platform Engineer</a></h2><p>Worldwide Remote</p></article>
  </main>`;
  const visited: string[] = [];
  const dirClient: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(() =>
      Promise.resolve({
        content: JSON.stringify({ keep: [0] }),
      }),
    ),
  };

  const inventory = await collectSource({
    source: {
      id: "hub",
      label: "Hub",
      url: "https://hub.example/remote-jobs",
    },
    readPage: (url) => {
      visited.push(url);
      if (url === "https://hub.example/remote-jobs")
        return Promise.resolve({ finalUrl: url, html: hubHtml });
      if (url === "https://hub.example/categories/programming")
        return Promise.resolve({ finalUrl: url, html: programmingHtml });
      throw new Error(`Unexpected unselected directory crawl: ${url}`);
    },
    selectDirectories: (directories) =>
      selectRelevantDirectories({
        client: dirClient,
        goals: {
          targetRoles: ["Software Engineer"],
          relatedRoles: ["Backend Engineering"],
          strategy: "related_roles",
          request: "",
        },
        directories,
      }),
  });

  expect(visited).toEqual([
    "https://hub.example/remote-jobs",
    "https://hub.example/categories/programming",
  ]);
  expect(inventory.complete).toBe(true);
  expect(inventory.cards.map((c) => c.title)).toEqual([
    "Backend Engineer",
    "Staff Platform Engineer",
  ]);
  expect(inventory.cards.some((c) => c.title === "Support Specialist")).toBe(
    false,
  );
});

test("screenCards embeds shared eligibility rules, locationHint, and workPlaces into screening and invalidates roleGoalsKey when eligibility changes", async () => {
  const personA = CandidateProfileSchema.parse({
    id: "cand-1",
    currentLocation: "Tirana, Albania",
    currentCountry: "Albania",
    citizenshipCountries: ["Albania"],
    yearsExperience: 5,
    baseResume: {
      id: "resume-1",
      fileName: "resume.txt",
      uploadedAt: "2026-12-01T00:00:00Z",
      textContent: "Software Engineer",
    },
    workEligibility: {
      authorizedWorkCountries: ["Albania"],
      requiresVisaSponsorship: true,
      willingToRelocate: true,
      preferredRelocationRegions: ["United Kingdom"],
      remoteEligible: true,
    },
  });
  const personB = CandidateProfileSchema.parse({
    ...personA,
    workEligibility: {
      ...personA.workEligibility,
      preferredRelocationRegions: ["United Kingdom", "Germany"],
    },
  });
  const goalsA = {
    targetRoles: ["Software Engineer"],
    relatedRoles: ["Full-Stack"],
    strategy: "related_roles" as const,
    request: "",
    workPlaces: buildRoleScreenWorkPlaces({
      profile: personA,
      searchPreferences: {
        locations: ["Remote"],
        excludedLocations: [],
        workModes: ["remote"],
      },
      remoteCountsAsAnyLocation: true,
    }),
  };
  const goalsB = {
    ...goalsA,
    workPlaces: buildRoleScreenWorkPlaces({
      profile: personB,
      searchPreferences: {
        locations: ["Remote"],
        excludedLocations: [],
        workModes: ["remote"],
      },
      remoteCountsAsAnyLocation: true,
    }),
  };
  expect(roleGoalsKey(goalsA)).not.toBe(roleGoalsKey(goalsB));

  let capturedSystem = "";
  let capturedUser = "";
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      capturedSystem = String(messages[0]?.content ?? "");
      capturedUser = String(messages[1]?.content ?? "");
      return Promise.resolve({
        content: JSON.stringify({
          keep: [
            { index: 0, verdict: 1 },
            { index: 1, verdict: 0 },
          ],
        }),
      });
    }),
  };

  const result = await screenCards({
    client,
    goals: goalsA,
    cards: [
      {
        ...card("Senior Software Engineer", "worldwide"),
        text: "Senior Software Engineer\nAcme",
        locationHint: "Remote - Worldwide",
      },
      {
        ...card("Senior Software Engineer", "de-onsite"),
        text: "Senior Software Engineer\nLocal GmbH",
        locationHint: "Onsite - Rostock, Germany (EU permit required)",
      },
    ],
  });

  for (const rule of SHARED_WORK_ELIGIBILITY_RULES) {
    expect(capturedSystem).toContain(rule);
  }
  expect(capturedUser).toContain('"workPlaces"');
  expect(capturedUser).toContain('"United Kingdom"');
  expect(capturedUser).toContain("Location: Remote - Worldwide");
  expect(capturedUser).toContain("Location: Onsite - Rostock, Germany");
  expect(result.related.map((c) => c.url)).toEqual([
    "https://board.example/worldwide",
  ]);
});

test("selectRelevantDirectories fails open on out-of-range indices and Quick already-seen stop preserves pageLog links for Thorough", async () => {
  const outOfRangeClient: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(() =>
      Promise.resolve({ content: JSON.stringify({ keep: [900] }) }),
    ),
  };
  const selected = await selectRelevantDirectories({
    client: outOfRangeClient,
    goals: {
      targetRoles: ["Software Engineer"],
      relatedRoles: [],
      strategy: "related_roles",
      request: "",
    },
    directories: [
      { url: "https://hub.example/categories/eng", label: "Engineering" },
      { url: "https://hub.example/categories/sales", label: "Sales" },
    ],
  });
  expect(selected).toBeNull();

  const MS_PER_DAY = 86_400_000;
  const nowMs = Date.now();
  const iso = (daysAgo: number) =>
    new Date(nowMs - daysAgo * MS_PER_DAY).toISOString();
  const pageHtml = (
    cards: Array<{ id: number; daysAgo: number }>,
    nextPage?: number,
  ) =>
    `<main>` +
    cards
      .map(
        ({ id, daysAgo }) =>
          `<article class="job"><p class="company">Co</p><h2><a href="/jobs/${id}">Engineer ${id}</a></h2><p>Remote</p><time datetime="${iso(daysAgo)}">${daysAgo}d</time></article>`,
      )
      .join("") +
    (nextPage ? `<a href="/jobs?page=${nextPage}" rel="next">Next</a>` : "") +
    `</main>`;
  const pages = new Map<string, string>([
    [
      "https://board.example/jobs",
      pageHtml(
        [
          { id: 1, daysAgo: 1 },
          { id: 2, daysAgo: 2 },
        ],
        2,
      ),
    ],
    [
      "https://board.example/jobs?page=2",
      pageHtml(
        [
          { id: 3, daysAgo: 3 },
          { id: 4, daysAgo: 4 },
        ],
        3,
      ),
    ],
    [
      "https://board.example/jobs?page=3",
      pageHtml([
        { id: 5, daysAgo: 5 },
        { id: 6, daysAgo: 6 },
      ]),
    ],
  ]);
  const loggedLinks = new Map<string, string[]>();
  const pageLog = {
    links: (url: string) => loggedLinks.get(url) ?? null,
    record: (url: string, finalUrl: string, links: readonly string[]) => {
      loggedLinks.set(url, [...links]);
      loggedLinks.set(finalUrl, [...links]);
    },
    urls: () => [...loggedLinks.keys()],
  };
  const known = new Set([
    "https://board.example/jobs/1",
    "https://board.example/jobs/2",
    "https://board.example/jobs/3",
    "https://board.example/jobs/4",
  ]);
  const quick = await collectSource({
    source: { id: "b", label: "Board", url: "https://board.example/jobs" },
    depth: "quick",
    knownUrls: (urls) => urls.filter((u) => known.has(u)),
    pageLog,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: pages.get(url) ?? "<main></main>",
      }),
  });
  expect(quick.stoppedAtBoundary).toBe(true);
  expect(quick.complete).toBe(true);
  expect(quick.notes.join(" ")).toContain("Stopped Quick refresh");
  expect(quick.notes.join(" ")).not.toContain("all in-window pages covered");
  expect(quick.pagesRead).toBe(2);

  // A subsequent Thorough run sharing the same pageLog continues into page 3.
  const thorough = await collectSource({
    source: { id: "b", label: "Board", url: "https://board.example/jobs" },
    depth: "thorough",
    pageLog,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: pages.get(url) ?? "<main></main>",
      }),
  });
  expect(thorough.cards.map((c) => c.title)).toEqual([
    "Engineer 5",
    "Engineer 6",
  ]);
});

test("undated paginated feeds stop cleanly on seen-cursor exhaustion, duplicate loops, and model-led zero-supply decisions with zero hardcoded page caps", async () => {
  const undatedPageHtml = (ids: number[], nextPage?: number) =>
    `<main>` +
    ids
      .map(
        (id) =>
          `<article class="job"><p class="company">Co ${id}</p><h2><a href="/jobs/${id}">Role ${id}</a></h2><p>Remote</p></article>`,
      )
      .join("") +
    (nextPage ? `<a href="/jobs?page=${nextPage}" rel="next">Next</a>` : "") +
    `</main>`;

  // 1. Repeat Quick refresh over an undated 10-page board stops after 3 consecutive already-seen pages
  // and keeps pageLog forward links for a subsequent Thorough run.
  const tenPages = new Map<string, string>();
  for (let p = 1; p <= 10; p++) {
    const url =
      p === 1
        ? "https://undated.example/jobs"
        : `https://undated.example/jobs?page=${p}`;
    tenPages.set(
      url,
      undatedPageHtml([p * 2 - 1, p * 2], p < 10 ? p + 1 : undefined),
    );
  }
  const seenSix = new Set(
    Array.from(
      { length: 6 },
      (_, i) => `https://undated.example/jobs/${i + 1}`,
    ),
  );
  const loggedLinks = new Map<string, string[]>();
  const pageLog = {
    links: (url: string) => loggedLinks.get(url) ?? null,
    record: (url: string, finalUrl: string, links: readonly string[]) => {
      loggedLinks.set(url, [...links]);
      loggedLinks.set(finalUrl, [...links]);
    },
    urls: () => [...loggedLinks.keys()],
  };
  const quickSeen = await collectSource({
    source: { id: "u1", label: "Undated", url: "https://undated.example/jobs" },
    depth: "quick",
    knownUrls: (urls) => urls.filter((u) => seenSix.has(u)),
    pageLog,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: tenPages.get(url) ?? "<main></main>",
      }),
  });
  expect(quickSeen.stoppedAtBoundary).toBe(true);
  expect(quickSeen.pagesRead).toBe(3);
  expect(quickSeen.notes.join(" ")).toContain("3 consecutive undated pages");

  // 2. Duplicate loop: pages 2 and 3 keep returning page 1's cards -> stops cleanly on page 3, emits no duplicates.
  const emittedUrls: string[] = [];
  const loopPages = new Map<string, string>([
    ["https://loop.example/jobs", undatedPageHtml([1, 2], 2)],
    ["https://loop.example/jobs?page=2", undatedPageHtml([1, 2], 3)],
    ["https://loop.example/jobs?page=3", undatedPageHtml([1, 2], 4)],
    ["https://loop.example/jobs?page=4", undatedPageHtml([1, 2], 5)],
  ]);
  const loopResult = await collectSource({
    source: { id: "u2", label: "Loop", url: "https://loop.example/jobs" },
    depth: "thorough",
    onPage: (batch) => {
      emittedUrls.push(...batch.map((c) => c.url));
    },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: loopPages.get(url) ?? "<main></main>",
      }),
  });
  expect(loopResult.stoppedAtBoundary).toBe(true);
  expect(loopResult.pagesRead).toBe(3);
  expect(loopResult.cards).toHaveLength(2);
  expect(emittedUrls).toEqual([
    "https://loop.example/jobs/1",
    "https://loop.example/jobs/2",
  ]);
  expect(loopResult.notes.join(" ")).toContain("zero new unique listing URLs");

  // 3. Model-led undated decision: stops cleanly at page 5 when model says continue=false,
  // and continues across all 12 pages with NO hardcoded cap when model says continue=true.
  const twelvePages = new Map<string, string>();
  for (let p = 1; p <= 12; p++) {
    const url =
      p === 1
        ? "https://deep-undated.example/jobs"
        : `https://deep-undated.example/jobs?page=${p}`;
    twelvePages.set(
      url,
      undatedPageHtml([p * 2 - 1, p * 2], p < 12 ? p + 1 : undefined),
    );
  }
  const stopCheck = vi.fn<
    NonNullable<Parameters<typeof collectSource>[0]["decideUndatedPagination"]>
  >(() =>
    Promise.resolve({
      continue: false,
      reason: "Zero relevant roles across the first 5 undated pages.",
    }),
  );
  const modelStopped = await collectSource({
    source: {
      id: "u3",
      label: "Deep Undated",
      url: "https://deep-undated.example/jobs",
    },
    depth: "quick",
    decideUndatedPagination: stopCheck,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: twelvePages.get(url) ?? "<main></main>",
      }),
  });
  expect(stopCheck).toHaveBeenCalledTimes(1);
  expect(stopCheck.mock.calls[0]?.[0]?.progress).toMatchObject({
    undatedPagesEvaluated: 5,
    undatedUniqueCards: 10,
  });
  expect(modelStopped.stoppedAtBoundary).toBe(true);
  expect(modelStopped.pagesRead).toBe(5);
  expect(modelStopped.cards).toHaveLength(10);

  const continueCheck = vi.fn(() =>
    Promise.resolve({
      continue: true,
      reason: "Relevant roles keep appearing.",
    }),
  );
  const uncapped = await collectSource({
    source: {
      id: "u4",
      label: "Deep Undated",
      url: "https://deep-undated.example/jobs",
    },
    depth: "quick",
    decideUndatedPagination: continueCheck,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: twelvePages.get(url) ?? "<main></main>",
      }),
  });
  expect(continueCheck).toHaveBeenCalledTimes(2); // pages 5 and 10
  expect(uncapped.pagesRead).toBe(12);
  expect(uncapped.cards).toHaveLength(24);
  expect(uncapped.stoppedAtBoundary).toBeUndefined();

  // 4. Undated Lever paginated public feed stops cleanly on Quick already_seen and model decision.
  const leverPage = (skip: number) =>
    Array.from({ length: 250 }, (_, i) => ({
      id: `lever-${skip + i}`,
      text: `Operations Specialist ${skip + i}`,
      hostedUrl: `https://jobs.lever.co/synthetic/lever-${skip + i}`,
      applyUrl: `https://jobs.lever.co/synthetic/lever-${skip + i}/apply`,
      categories: { location: "Remote - US" },
      descriptionPlain: "US operations role.",
    }));
  const leverDecide = vi.fn(() =>
    Promise.resolve({
      continue: false,
      reason: "All sampled roles are US-only operations.",
    }),
  );
  const leverStop = await collectSource({
    source: {
      id: "lever-undated",
      label: "Synthetic Lever",
      url: "https://jobs.lever.co/synthetic",
    },
    depth: "quick",
    decideUndatedPagination: leverDecide,
    readPage: (url) => {
      if (url === "https://jobs.lever.co/synthetic") {
        return Promise.resolve({
          finalUrl: url,
          html: "<html><head><title>Synthetic Jobs</title></head></html>",
        });
      }
      const skip = Number(new URL(url).searchParams.get("skip") ?? "0");
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify(skip < 1750 ? leverPage(skip) : []),
      });
    },
  });
  expect(leverDecide).toHaveBeenCalledTimes(1);
  expect(leverStop.stoppedAtBoundary).toBe(true);
  expect(leverStop.pagesRead).toBe(6); // 5 JSON pages + 1 board title fetch
  expect(leverStop.cards).toHaveLength(1250);

  // 5. Provider/model errors thrown by decideUndatedPagination propagate directly instead of triggering browser fallback.
  const providerRefusal = new Error("AI provider account refused request");
  await expect(
    collectSource({
      source: {
        id: "u5",
        label: "Deep Undated",
        url: "https://deep-undated.example/jobs",
      },
      depth: "quick",
      decideUndatedPagination: () => Promise.reject(providerRefusal),
      readPage: (url) =>
        Promise.resolve({
          finalUrl: url,
          html: twelvePages.get(url) ?? "<main></main>",
        }),
    }),
  ).rejects.toBe(providerRefusal);
});

test("collectSource preserves listsOnlyActiveOpenings when a recognized ATS board uses browser/HTML fallback", async () => {
  const nowMs = Date.parse("2026-12-09T00:00:00.000Z");
  const weekCutoff = nowMs - 7 * 86_400_000;
  const boardUrl = "https://boards.greenhouse.io/synthetic-fallback";
  const html = `<main>
    <article class="job">
      <p class="company">Synthetic Co</p>
      <h2><a href="/synthetic-fallback/jobs/1">Recent Engineer</a></h2>
      <p>Remote</p>
      <time datetime="2026-12-07">Dec 7, 2026</time>
    </article>
    <article class="job">
      <p class="company">Synthetic Co</p>
      <h2><a href="/synthetic-fallback/jobs/2">Older Active Engineer</a></h2>
      <p>Remote</p>
      <time datetime="2026-09-10">Sep 10, 2026</time>
    </article>
  </main>`;

  const result = await collectSource({
    source: {
      id: "gh-fallback",
      label: "Synthetic ATS",
      url: boardUrl,
    },
    lane: "browser",
    depth: "quick",
    postedWithinCutoffMs: weekCutoff,
    postedWithinDays: 7,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html,
      }),
  });

  expect(result.complete).toBe(true);
  expect(result.listsOnlyActiveOpenings).toBe(true);
  expect(result.outsideWindowCount).toBeUndefined();
  expect(result.cards.map((c) => c.title)).toEqual([
    "Recent Engineer",
    "Older Active Engineer",
  ]);
  expect(result.cards.every((c) => c.listsOnlyActiveOpenings === true)).toBe(
    true,
  );
});

test("readListings returns jobs in deterministic input order across varied concurrent page_read completion orders", async () => {
  // Each body exceeds 25k chars so 3 cards split into 3 separate page_read batches (40k weight cap).
  const makeBody = (label: string) =>
    `${label} engineering role building web products. ` +
    `${label} details `.repeat(1600);
  const cards = [
    card("Role Alpha", "alpha"),
    card("Role Beta", "beta"),
    card("Role Gamma", "gamma"),
  ];
  const pages = new Map(
    cards.map((entry) => [
      entry.url,
      {
        finalUrl: entry.url,
        html: `<main><h1>${entry.title}</h1><p>${makeBody(entry.title)}</p></main>`,
      },
    ]),
  );

  const runWithDelays = async (delaysMs: Record<string, number>) => {
    const streamedOrder: string[] = [];
    const client: LLMClient = {
      chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
        const payload = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        const firstTitle = payload.listings[0]?.title ?? "";
        const delay = delaysMs[firstTitle] ?? 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        return {
          content: JSON.stringify({
            jobs: payload.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Synthetic Co",
              location: "Remote - US",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: null,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
            })),
          }),
        };
      }),
    };
    const result = await readListings({
      cards,
      client,
      readPage: (url) => Promise.resolve(pages.get(url)!),
      onRead: (_batchCards, part) => {
        streamedOrder.push(...part.jobs.map((job) => job.title));
      },
    });
    return {
      returnedOrder: result.jobs.map((job) => job.title),
      streamedOrder,
      calls: (client.chatWithTools as ReturnType<typeof vi.fn>).mock.calls.length,
    };
  };

  const forward = await runWithDelays({
    "Role Alpha": 0,
    "Role Beta": 15,
    "Role Gamma": 30,
  });
  const reversed = await runWithDelays({
    "Role Alpha": 40,
    "Role Beta": 20,
    "Role Gamma": 0,
  });
  const scrambled = await runWithDelays({
    "Role Alpha": 25,
    "Role Beta": 0,
    "Role Gamma": 50,
  });

  expect(forward.calls).toBe(3);
  expect(reversed.calls).toBe(3);
  expect(scrambled.calls).toBe(3);
  // Streaming onRead still fires incrementally in completion order (e.g. Gamma before Alpha).
  expect(reversed.streamedOrder).toContain("Role Gamma");
  expect(forward.returnedOrder).toEqual(["Role Alpha", "Role Beta", "Role Gamma"]);
  expect(reversed.returnedOrder).toEqual(["Role Alpha", "Role Beta", "Role Gamma"]);
  expect(scrambled.returnedOrder).toEqual(["Role Alpha", "Role Beta", "Role Gamma"]);
});

test.each([
  {
    label: "Ashby board page",
    url: "https://jobs.ashbyhq.com/sample",
    employerPage: "https://jobs.ashbyhq.com/sample",
    // The provider's embed mode for the sampled posting is tried too.
    embedProbe: "https://jobs.ashbyhq.com/Sample/ash-1?embed=js",
    feed: {
      jobs: [
        {
          id: "ash-1",
          title: "Product Engineer",
          jobUrl: "https://jobs.ashbyhq.com/Sample/ash-1",
          applyUrl: "https://jobs.ashbyhq.com/Sample/ash-1/application",
          location: "Remote",
          descriptionPlain: "Build product analytics features in TypeScript.",
        },
        {
          id: "ash-2",
          title: "Support Engineer",
          jobUrl: "https://jobs.ashbyhq.com/Sample/ash-2",
          location: "Remote",
          descriptionPlain: "Answer technical questions from customers.",
        },
      ],
    },
  },
  {
    label: "Greenhouse metadata",
    url: "https://boards.greenhouse.io/sample",
    employerPage: "https://boards-api.greenhouse.io/v1/boards/sample",
    embedProbe: null,
    feed: {
      jobs: [
        {
          id: 101,
          title: "Product Engineer",
          absolute_url: "https://job-boards.greenhouse.io/sample/jobs/101",
          location: { name: "Remote" },
          content: "<p>Build product analytics features in TypeScript.</p>",
        },
        {
          id: 102,
          title: "Support Engineer",
          absolute_url: "https://job-boards.greenhouse.io/sample/jobs/102",
          location: { name: "Remote" },
          content: "<p>Answer technical questions from customers.</p>",
        },
      ],
    },
  },
])(
  "a failed $label keeps the working provider feed and records what the hosted pages answered",
  async ({ url, employerPage, embedProbe, feed }) => {
    // Live 2026-12-14: PostHog's hosted Ashby board and postings answered 404
    // while its public posting API listed every current vacancy.
    const reads: string[] = [];
    const onPage = vi.fn();
    const inventory = await collectSource({
      source: { id: "board", label: "Sample", url },
      onPage,
      readPage: (target) => {
        reads.push(target);
        if (target.includes("posting-api") || target.endsWith("/jobs?content=true"))
          return Promise.resolve({ finalUrl: target, html: JSON.stringify(feed) });
        return Promise.reject(new DiscoveryPageReadError(404));
      },
    });
    expect(inventory).toMatchObject({ complete: true, lane: "http" });
    expect(inventory.cards.map((card) => card.title)).toEqual([
      "Product Engineer",
      "Support Engineer",
    ]);
    const sample = inventory.cards[0].url;
    // One feed, the failed employer page, one sampled hosted posting.
    expect(reads.filter((target) => target === employerPage)).toHaveLength(1);
    expect(reads.slice(2)).toEqual(
      embedProbe ? [sample, embedProbe] : [sample],
    );
    for (const card of inventory.cards) {
      expect(card.listingText).toBeTruthy();
      // No employer name was read, so no provider facts claim one.
      expect(card.providerFacts).toBeUndefined();
      expect(card.text).toContain(
        `Provider hosted page check when this listing was collected: ${employerPage} answered HTTP 404; sampled posting page ${sample} answered HTTP 404. This listing was read from the provider's public job feed.`,
      );
    }
    // Cards reach detail work with the evidence already on them.
    expect(onPage.mock.calls.flat(2)).toEqual(inventory.cards);
    expect(inventory.notes.join(" ")).toContain(
      `The provider page ${employerPage} answered HTTP 404, so the employer name was not read from it`,
    );
  },
);

test("a provider feed whose hosted postings still load says so and keeps the employer evidence absent", async () => {
  const url = "https://jobs.ashbyhq.com/sample";
  const inventory = await collectSource({
    source: { id: "board", label: "Sample", url },
    readPage: (target) =>
      target === url
        ? Promise.reject(new DiscoveryPageReadError(503))
        : Promise.resolve({
            finalUrl: target,
            html: target.includes("posting-api")
              ? JSON.stringify({
                  jobs: [
                    {
                      id: "ash-1",
                      title: "Product Engineer",
                      jobUrl: "https://jobs.ashbyhq.com/sample/ash-1",
                      descriptionPlain: "Build product analytics features.",
                    },
                  ],
                })
              : "<main><h1>Product Engineer</h1></main>",
          }),
  });
  expect(inventory.complete).toBe(true);
  expect(inventory.cards[0].text).toContain(
    `${url} answered HTTP 503; sampled posting page https://jobs.ashbyhq.com/sample/ash-1 loaded.`,
  );
});

test("a board whose hosted pages are off links each posting's page and form in the provider's embed mode", async () => {
  // Live 2026-12-14: PostHog's hosted Ashby board and postings answered 404;
  // Ashby's embed mode served the posting, its form and the employer's name.
  const url = "https://jobs.ashbyhq.com/sample";
  const appData = (id: string) =>
    `<script>window.__appData = ${JSON.stringify({
      organization: {
        name: "Sample Analytics",
        customJobsPageUrl: "https://sample.example/careers",
      },
      posting: { id, title: "Product Engineer" },
    })};</script>`;
  const reads: string[] = [];
  const inventory = await collectSource({
    source: { id: "board", label: "Sample", url },
    readPage: (target) => {
      reads.push(target);
      if (target.includes("posting-api"))
        return Promise.resolve({
          finalUrl: target,
          html: JSON.stringify({
            jobs: ["ash-1", "ash-2"].map((id) => ({
              id,
              title: ` Engineer ${id} `,
              jobUrl: `https://jobs.ashbyhq.com/Sample/${id}`,
              applyUrl: `https://jobs.ashbyhq.com/Sample/${id}/application`,
              location: "Remote",
              descriptionPlain: "Build product analytics features.",
            })),
          }),
        });
      if (target.endsWith("?embed=js"))
        return Promise.resolve({ finalUrl: target, html: appData("ash-1") });
      return Promise.reject(new DiscoveryPageReadError(404));
    },
  });
  expect(inventory.complete).toBe(true);
  expect(reads).toHaveLength(4);
  expect(inventory.cards.map((card) => card.title)).toEqual([
    "Engineer ash-1",
    "Engineer ash-2",
  ]);
  for (const [index, card] of inventory.cards.entries()) {
    const hosted = `https://jobs.ashbyhq.com/Sample/ash-${index + 1}`;
    expect(card.url).toBe(`${hosted}?embed=js`);
    expect(card.sourceJobId).toBe(`ash-${index + 1}`);
    expect(card.providerFacts).toMatchObject({
      company: "Sample Analytics",
      applyUrl: `${hosted}/application?embed=js`,
      facts: { employerPosting: { pageUrl: `${hosted}?embed=js` } },
    });
    expect(card.text).toContain(
      `so this listing links there instead of its hosted page ${hosted}. The employer's own careers page, as the provider names it: https://sample.example/careers.`,
    );
  }
  expect(inventory.notes.join(" ")).toContain(
    "named the employer Sample Analytics; each listing links its page and application form there.",
  );
});

test("an embed page for another posting does not stand in for the sampled one", async () => {
  const url = "https://jobs.ashbyhq.com/sample";
  const inventory = await collectSource({
    source: { id: "board", label: "Sample", url },
    readPage: (target) =>
      target.includes("posting-api")
        ? Promise.resolve({
            finalUrl: target,
            html: JSON.stringify({
              jobs: [
                {
                  id: "ash-1",
                  title: "Engineer",
                  jobUrl: "https://jobs.ashbyhq.com/Sample/ash-1",
                  descriptionPlain: "Build features.",
                },
              ],
            }),
          })
        : target.endsWith("?embed=js")
          ? Promise.resolve({
              finalUrl: target,
              html: `<script>window.__appData = {"organization":{"name":"Other"},"posting":null};</script>`,
            })
          : Promise.reject(new DiscoveryPageReadError(404)),
  });
  expect(inventory.cards[0].providerFacts).toBeUndefined();
  expect(inventory.cards[0].text).toContain(
    "This listing was read from the provider's public job feed.",
  );
});

describe("a careers page's own declared feed", () => {
  const page = (feedHref: string) =>
    `<html><head><title>Jobs</title><link rel="alternate" type="application/atom+xml" title="Jobs feed" href="${feedHref}"></head><body><main><h1>Working here</h1><p>Read about us.</p><form><input type="email" name="email"><button>Notify me</button></form></main></body></html>`;
  const atom = (alternate: string, entries: string) =>
    `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><link href="https://synthetic.example/feed/jobs.xml" rel="self" type="application/atom+xml" /><link href="${alternate}" rel="alternate" type="text/html" /><title>Jobs</title>${entries}</feed>`;
  const reader =
    (pages: Record<string, string>) =>
    (target: string): Promise<{ html: string; finalUrl: string }> =>
      target in pages
        ? Promise.resolve({ html: pages[target], finalUrl: target })
        : Promise.reject(new DiscoveryPageReadError(404));
  const source = {
    id: "careers",
    label: "Synthetic",
    url: "https://synthetic.example/jobs/",
  };

  test("an empty feed that names the page confirms there are no openings", async () => {
    // Live 2026-12-14: 37signals' jobs page links its own empty Atom feed.
    const inventory = await collectSource({
      source,
      readPage: reader({
        [source.url]: page("/feed/jobs.xml"),
        "https://synthetic.example/feed/jobs.xml": atom(
          "https://synthetic.example/jobs",
          "",
        ),
      }),
    });
    expect(inventory).toMatchObject({
      complete: true,
      emptyConfirmed: true,
      requiresBrowser: false,
      cards: [],
    });
    expect(inventory.notes.join(" ")).toContain(
      "https://synthetic.example/feed/jobs.xml, the feed https://synthetic.example/jobs/ publishes of itself, lists no openings.",
    );
  });

  test.each([
    atom(source.url, "").replace("</feed>", ""),
    atom(source.url, "<entry><title>Engineer</title></entry>"),
    atom(source.url, "<entry><title>&#99999999;</title></entry>"),
    `<rss><channel><link>${source.url}</link><item/></channel></rss>`,
  ])("a truncated or unreadable list never proves a page empty (%#)", async (body) => {
    const inventory = await collectSource({
      source,
      readPage: reader({
        [source.url]: page("/feed/jobs.xml"),
        "https://synthetic.example/feed/jobs.xml": body,
      }),
    });
    expect(inventory.complete).toBe(false);
    expect(inventory.requiresBrowser).toBe(true);
    expect(inventory.emptyConfirmed).toBeUndefined();
  });

  test("a feed of another page proves nothing about this one", async () => {
    const inventory = await collectSource({
      source,
      readPage: reader({
        [source.url]: page("/feed/blog.xml"),
        "https://synthetic.example/feed/blog.xml": atom(
          "https://synthetic.example/blog",
          "",
        ),
      }),
    });
    expect(inventory.complete).toBe(false);
    expect(inventory.emptyConfirmed).toBeUndefined();
  });

  test("an unreadable declared feed is reported and proves nothing", async () => {
    const inventory = await collectSource({
      source,
      readPage: reader({ [source.url]: page("/feed/jobs.xml") }),
    });
    expect(inventory.complete).toBe(false);
    expect(inventory.notes.join(" ")).toContain(
      "The feed https://synthetic.example/feed/jobs.xml that https://synthetic.example/jobs/ declares could not be read (HTTP 404).",
    );
  });

  test("feed entries become listings, and the page still needs its own read", async () => {
    const inventory = await collectSource({
      source,
      readPage: reader({
        [source.url]: page("https://synthetic.example/feed/jobs.xml"),
        "https://synthetic.example/feed/jobs.xml": atom(
          "https://synthetic.example/jobs/",
          `<entry><title>Data &amp; Platform Engineer</title><link rel="alternate" href="https://synthetic.example/jobs/data-platform"/><published>2026-12-01T10:00:00Z</published><summary type="html">&lt;p&gt;Remote, Europe.&lt;/p&gt;</summary></entry>`,
        ),
      }),
    });
    expect(inventory.cards).toEqual([
      expect.objectContaining({
        url: "https://synthetic.example/jobs/data-platform",
        title: "Data & Platform Engineer",
        text: "Data & Platform Engineer\nRemote, Europe.",
        postedAt: "2026-12-01T10:00:00.000Z",
      }),
    ]);
    expect(inventory.complete).toBe(false);
    expect(inventory.requiresBrowser).toBe(true);
  });

  test("a declared jobs feed keeps the stated terms and tags, and a summary alone still needs a detail read", async () => {
    const tags = Array.from({ length: 22 }, (_, i) => `skill-${i + 1}`);
    const description = "Build the tools used by our accounting team to automate reporting and financial planning.";
    const listing = {
      position: "Platform developer",
      company: "Blue Labs",
      url: "/post/42",
      apply_url: "/careers/42/apply?token=private&job=42",
      salary_min: 4000,
      salary_max: 6000,
      salary_currency: "CAD",
      salary_period: "monthly",
      job_type: "contract",
      work_mode: "hybrid",
      tags,
    };
    const inventory = await collectSource({
      source: { id: "blue", label: "Blue", url: "https://blue.example/jobs" },
      readPage: reader({
        "https://blue.example/jobs":
          '<link rel="alternate" type="application/json" href="/roles.json">',
        "https://blue.example/roles.json": JSON.stringify([
          { ...listing, description },
          { position: "Analyst", company: "Blue Labs", url: "/post/43", summary: description },
        ]),
      }),
    });
    expect(inventory.cards).toHaveLength(2);
    const [full, summary] = inventory.cards;
    for (const text of [full.text, full.listingText]) {
      expect(text).toContain(tags.join(", "));
      expect(text).toContain("Employment: contract");
      expect(text).toContain("Work mode: hybrid");
      expect(text).toContain("Salary: 4000–6000");
      expect(text).toContain("Salary currency: CAD");
      expect(text).toContain("Salary period: monthly");
      expect(text).toContain("https://blue.example/careers/42/apply?job=42");
      expect(text).not.toContain("private");
    }
    expect(full.listingText).toContain(description);
    expect(summary.text).toContain(description);
    expect(summary.listingText).toBeUndefined();
  });

  test("same-origin declared application/json job-list feeds supply cards when HTML has only placeholder rows, while empty or non-vacancy JSON proves nothing", async () => {
    const placeholderHtml = `<!doctype html><html><head>
      <link rel="alternate" type="application/json" title="Jobs in JSON" href="/remote-jobs.json" />
    </head><body><table id="jobsboard"><tr class="placeholder job"></tr></table></body></html>`;
    const jsonInventory = await collectSource({
      source: {
        id: "json-board",
        label: "JSON Board",
        url: "https://synthetic.example/remote-dev-jobs",
      },
      readPage: reader({
        "https://synthetic.example/remote-dev-jobs": placeholderHtml,
        "https://synthetic.example/remote-jobs.json": JSON.stringify([
          { last_updated: 1797433208, legal: "Attribution notice." },
          {
            id: "1139015",
            date: "2026-12-15T16:00:22+00:00",
            company: "Northwind",
            position: "Staff Platform Engineer",
            location: "Europe",
            tags: ["typescript", "distributed"],
            description:
              "<p>Build resilient distributed pipelines and developer infrastructure across Europe with full ownership.</p>",
            url: "https://synthetic.example/remote-jobs/staff-platform-engineer-1139015",
          },
        ]),
      }),
    });
    expect(jsonInventory.cards).toEqual([
      expect.objectContaining({
        url: "https://synthetic.example/remote-jobs/staff-platform-engineer-1139015",
        title: "Staff Platform Engineer",
        companyHint: "Northwind",
        locationHint: "Europe",
        sourceJobId: "1139015",
        postedAt: "2026-12-15T16:00:22.000Z",
      }),
    ]);
    expect(jsonInventory.cards[0]?.listingText).toContain(
      "Build resilient distributed pipelines",
    );
    expect(jsonInventory.complete).toBe(false);
    expect(jsonInventory.requiresBrowser).toBe(true);

    // An empty raw JSON array or non-vacancy API payload never confirms an empty page.
    for (const payload of [
      "[]",
      JSON.stringify([{ id: 1, title: { rendered: "Careers" }, link: "https://synthetic.example/careers" }]),
    ]) {
      const emptyJson = await collectSource({
        source: {
          id: "json-empty",
          label: "JSON Empty",
          url: "https://synthetic.example/careers",
        },
        readPage: reader({
          "https://synthetic.example/careers": placeholderHtml,
          "https://synthetic.example/remote-jobs.json": payload,
        }),
      });
      expect(emptyJson.cards).toHaveLength(0);
      expect(emptyJson.complete).toBe(false);
      expect(emptyJson.requiresBrowser).toBe(true);
      expect(emptyJson.emptyConfirmed).toBeUndefined();
    }
  });
});

test("a provider feed the site rate limits is reported and tried again, not read as an empty board", async () => {
  const url = "https://synthetic.wd1.myworkdayjobs.com/en-US/Careers";
  const inventory = await collectSource({
    source: { id: "wd", label: "Synthetic", url },
    readPage: (target, options) =>
      options.jsonQuery
        ? Promise.reject(
            new DiscoveryPageReadError(429, target, {
              rateLimited: true,
              retryAfterMs: 30_000,
            }),
          )
        : Promise.resolve({
            finalUrl: target,
            html: "<html><body><div id='root'></div><script src='/app.js'></script></body></html>",
          }),
  });
  expect(inventory.complete).toBe(false);
  expect(inventory.cutShort).toBe(true);
  expect(inventory.requiresBrowser).toBe(true);
  expect(inventory.notes[0]).toBe(
    `The provider's public job feed for ${url} could not be read (HTTP 429: the site asked us to slow down and wait 30 s); the board page was read instead.`,
  );
});

test.each(["browser", "http"] as const)(
  "%s detail reads include only the requested row group, including its apply link",
  async (lane) => {
    const client = metadataClient();
    const selected = card("Engineer", "jobs/b");
    const rows = (id: string, message: string) => `
      <tr data-id="${id}"><td><a itemprop="url" href="/jobs/${id}">Engineer</a></td></tr>
      <tr data-id="${id}"><td><div itemprop="description">${message}</div>
      <a href="/apply/${id}">Apply</a></td></tr>`;
    const html = `<main><table>${rows("a", "Wrong employer")}${rows("b", "Build robots")}
      <tr data-id="b"><td>On site in Porto</td></tr>${rows("c", "Other employer")}</table></main>`;
    const result = await readListings({
      client,
      lane,
      cards: [selected],
      readPage: () => Promise.resolve({
        html,
        visibleText: "Wrong employer ".repeat(200) + "Build robots. Other employer",
        finalUrl: selected.url,
      }),
    });
    expect(result.failures).toEqual([]);
    expect(result.jobs[0]?.description).toContain("Build robots");
    expect(result.jobs[0]?.description).toContain("On site in Porto");
    expect(result.jobs[0]?.description).not.toContain("Wrong employer");
    const sent = JSON.stringify(client.chatWithTools.mock.calls.map(([messages]) => messages));
    expect(sent).toContain("Build robots");
    expect(sent).toContain("https://board.example/apply/b");
    expect(sent).not.toMatch(/Wrong employer|Other employer|apply\/[ac]/u);
  },
);

test.each([true, false])("employer menus keep the real action and role facts separate from sibling titles (catalogue loaded: %s)", async (loaded) => {
  const selected = card("Engineer", "jobs/b");
  const html = `<table>
    ${loaded ? '<tr data-id="a"><td>Other vacancy</td></tr>' : ""}
    <tr data-id="b"><td><a itemprop="url" href="/jobs/b">Engineer</a></td></tr>
    <tr data-id="b"><td><div itemprop="description">
      <div><a href="/org"><h2>Robot Labs</h2></a>
        <a data-job-id="b" href="/apply/b">Apply</a>
        <p><strong>Residence:</strong><br>Must live in <a href="/city">Porto</a></p>
        <p>Openings:</p><div><a href="/jobs/c">Artist</a><a href="/jobs/d">Other developer</a></div>
      </div>
      <div><h1>Engineer</h1></div>
      <p>Build robots.</p><div><a href="/one">First requirement</a><a href="/two">Second requirement</a></div>
    </div></td></tr></table><p>All region filters</p>`;
  const result = await readListings({
    cards: [selected],
    client: metadataClient(),
    readPage: (url) => Promise.resolve({ html, finalUrl: url }),
  });
  const description = result.jobs[0]?.description;
  expect(description).not.toMatch(/Artist|Other developer|Openings:|All region filters/u);
  expect(description).toContain("Must live in Porto");
  expect(description).toContain("Build robots");
  expect(description).toContain("Second requirement");
  expect(result.jobs[0]?.applyUrl).toBe("https://board.example/apply/b");
});

test.each(["…", "...", " in Milan"])("published snippets preserve different claims but omit repeated prefixes (%s)", async (suffix) => {
  const title = "Engineer";
  const description = "Build robots with our automation team";
  const html = `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: description+suffix })}</script>
    <main><h1>Engineer</h1><p>${description} in Porto.</p></main>`;
  const result = await readListings({
    cards: [card(title)],
    client: metadataClient(),
    readPage: (url) => Promise.resolve({ html, finalUrl: url }),
  });
  const prose = result.jobs[0]?.description;
  expect(prose).toContain("in Porto.");
  expect(prose?.split(description)).toHaveLength(suffix.includes("Milan") ? 3 : 2);
  if (suffix.includes("Milan")) expect(prose).toContain("in Milan");
});

test("the first browser read can observe a late header outside main without copying navigation", async () => {
  const selected = card("Engineer");
  const html = '<header role="banner">Site chrome<h1>Engineer</h1></header><main>Build robots in Porto</main>';
  const result = await readListings({
    cards: [selected],
    lane: "browser",
    continueInBrowser: true,
    client: metadataClient(),
    readPage: (url, opts) => {
      expect(opts?.ready?.("<main></main><script src='/load.js'></script>")).toBe(false);
      expect(opts?.ready?.("<header hidden><h1>Engineer</h1></header><main>Loading</main>")).toBe(false);
      expect(opts?.ready?.(html)).toBe(true);
      return Promise.resolve({ html, finalUrl: url });
    },
  });
  expect(result.failures).toEqual([]);
  expect(result.jobs[0]?.description).toContain("Build robots");
  expect(result.jobs[0]?.description).not.toContain("Site chrome");
});

test.each(["Build robots.\n• Use tools.", "Build robots.\nUse too\nOnly Porto residents."])(
  "publish new information once when the source repeats formatted or partial lines (%s)",
  async (description) => {
    const content = JSON.stringify({ "@type": "JobPosting", title: "Engineer", description });
    const html = '<script type="application/ld+json">' + content + '</script><main><h1>Engineer</h1><p>Build robots.</p><h2>Requirements</h2><ul><li>Use tools.</li></ul></main>';
    const result = await readListings({
      cards: [card("Engineer")],
      client: metadataClient(),
      readPage: (url) => Promise.resolve({ html, finalUrl: url }),
    });
    expect(result.jobs[0]?.description?.split("Build robots.")).toHaveLength(2);
    if (description.includes("Porto")) expect(result.jobs[0]?.description).toContain("Only Porto residents.");
  },
);

test("page_read keeps a byte-identical base system prompt across HTTP and browser passive reads, learns chrome across 1-card calls, and preserves pinned links past an outlier batch", async () => {
  const signal = new AbortController().signal;
  const captured: Array<{
    system: string;
    user: string;
    stableLead?: string;
    stableLeadEnd?: string;
  }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        const user = messages[1].content;
        const parsed = JSON.parse(user) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        captured.push({
          system: messages[0].content,
          user,
          stableLead: options?.stableLead,
          stableLeadEnd: options?.stableLeadEnd,
        });
        return Promise.resolve({
          content: JSON.stringify({
            jobs: parsed.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: `https://board.example/apply/${item.id}`,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
              requiresInteraction: false,
            })),
          }),
        });
      },
    ),
  };

  const navHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a><a href="https://board.example/post">Post a job</a></nav>';
  const headerText = "Northwind Careers\nAll jobs\nAbout\nPost a job\n";
  const footerText = "Privacy Policy\nTerms of Service\nCopyright Northwind";
  const normalPage = (slug: string, title: string) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body>${navHtml}<main><h1>${title}</h1><p>Build reliable backend services for ${slug}.</p><a href="https://board.example/apply/${slug}">Apply</a></main></body></html>`,
    visibleText: `${headerText}\n${title}\nBuild reliable backend services for ${slug}.\n\n${footerText}`,
  });
  const outlierPage = {
    finalUrl: "https://board.example/jobs/outlier",
    html: '<html><body><nav><a href="https://board.example/jobs">All jobs</a></nav><main><h1>Role Outlier</h1><p>Short redirected page missing two footer links.</p></main></body></html>',
    visibleText: `${headerText}\nRole Outlier\nShort redirected page missing two footer links.\n\n${footerText}`,
  };
  const pages = new Map([
    ["https://board.example/jobs/s1", normalPage("s1", "Role 1")],
    ["https://board.example/jobs/s2", normalPage("s2", "Role 2")],
    ["https://board.example/jobs/s3", normalPage("s3", "Role 3")],
    ["https://board.example/jobs/outlier", outlierPage],
    ["https://board.example/jobs/s4", normalPage("s4", "Role 4")],
  ]);
  const makeCard = (slug: string, title: string): ListingCard => ({
    ...card(title, slug),
    url: `https://board.example/jobs/${slug}`,
  });
  const readPage = (url: string) => Promise.resolve(pages.get(url)!);

  // 1. Consecutive 1-card browser passive reads learn chrome by call 2 and reuse byte-identically on call 3.
  await readListings({
    cards: [makeCard("s1", "Role 1")],
    client,
    conversationKey: "listing:page_read",
    lane: "browser",
    continueInBrowser: true,
    signal,
    readPage,
  });
  await readListings({
    cards: [makeCard("s2", "Role 2")],
    client,
    conversationKey: "listing:page_read",
    lane: "browser",
    continueInBrowser: true,
    signal,
    readPage,
  });
  await readListings({
    cards: [makeCard("s3", "Role 3")],
    client,
    conversationKey: "listing:page_read",
    lane: "browser",
    continueInBrowser: true,
    signal,
    readPage,
  });
  // 2. Outlier page missing two nav links must NOT shrink the pinned linksOnEveryPage for subsequent normal reads.
  await readListings({
    cards: [makeCard("outlier", "Role Outlier")],
    client,
    conversationKey: "listing:page_read",
    lane: "http",
    continueInBrowser: false,
    signal,
    readPage,
  });
  await readListings({
    cards: [makeCard("s4", "Role 4")],
    client,
    conversationKey: "listing:page_read",
    lane: "http",
    continueInBrowser: false,
    signal,
    readPage,
  });

  expect(captured).toHaveLength(5);
  const [c1, c2, c3, cOutlier, c4] = captured;
  // Browser (continueInBrowser=true) and HTTP (continueInBrowser=false) share the entire base instruction verbatim.
  const baseSystemMarker = "Do not assess fit or summarize the body.";
  expect(c1.system.split(baseSystemMarker)[0]).toBe(
    c4.system.split(baseSystemMarker)[0],
  );
  // Call 2 learns chrome from call 1 + call 2; call 3 and call 4 reuse both text and links prefixes byte-identically.
  expect(c2.stableLead).toBeTruthy();
  expect(c2.stableLeadEnd).toBeTruthy();
  expect(c3.stableLead).toBe(c2.stableLead);
  expect(c3.stableLeadEnd).toBe(c2.stableLeadEnd);
  // Outlier omits the missing links truthfully instead of claiming absent links, while c4 recovers the full pinned prefix.
  expect(cOutlier.stableLead).toBe(c2.stableLead);
  expect(cOutlier.stableLeadEnd).not.toContain("https://board.example/about");
  expect(c4.stableLead).toBe(c2.stableLead);
  expect(c4.stableLeadEnd).toBe(c2.stableLeadEnd);
  // Verify lossless reconstruction of pageText on call 2, 3, and 4.
  for (const [req, slug] of [
    [c2, "s2"],
    [c3, "s3"],
    [c4, "s4"],
  ] as const) {
    const parsed = JSON.parse(req.user) as {
      textOnEveryPage: string[];
      listings: Array<{ pageText: string | Array<string | number> }>;
    };
    const reconstructed = Array.isArray(parsed.listings[0]?.pageText)
      ? parsed.listings[0].pageText
          .map((piece) =>
            typeof piece === "number" ? parsed.textOnEveryPage[piece] : piece,
          )
          .join("")
      : parsed.listings[0]?.pageText;
    expect(reconstructed).toBe(
      pages.get(`https://board.example/jobs/${slug}`)!.visibleText,
    );
  }
});

test("page_read shares byte-identical stableSystem across HTTP and browser, recovers chrome past initial redirect/outliers, partitions link outliers, and falls back to lane chrome when browser visibleText differs from HTTP", async () => {
  const signal = new AbortController().signal;
  const captured: Array<{
    system: string;
    user: string;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
  }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        const user = messages[1].content;
        const parsed = JSON.parse(user) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        captured.push({
          system: messages[0].content,
          user,
          stableSystem: options?.stableSystem,
          stableLead: options?.stableLead,
          stableLeadEnd: options?.stableLeadEnd,
        });
        return Promise.resolve({
          content: JSON.stringify({
            jobs: parsed.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: `https://board.example/apply/${item.id}`,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
              requiresInteraction: false,
            })),
          }),
        });
      },
    ),
  };

  const navHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a><a href="https://board.example/post">Post a job</a></nav>';
  const httpHeader = "Northwind Board\nAll jobs\nAbout\nPost a job\n";
  const httpFooter = "Privacy Policy\nTerms of Service\nCopyright Northwind";
  const browserHeader = "NORTHWIND CAREERS LIVE\nJobs Menu\nSaved\nProfile\n";
  const browserFooter = "Cookie Preferences\nAccessibility\nHelp Center";
  const largeBody = "Build distributed TypeScript services. ".repeat(560); // ~21.8k chars so 2 pages exceed 40k batch weight

  const httpNormal = (slug: string, title: string) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body>${navHtml}<main><h1>${title}</h1><p>${largeBody} (${slug})</p><a href="https://board.example/apply/${slug}">Apply</a></main></body></html>`,
    visibleText: `${httpHeader}\n${title}\n${largeBody} (${slug})\n\n${httpFooter}`,
  });
  const httpRedirectOutlier = {
    finalUrl: "https://board.example/expired",
    html: '<html><body><main><h1>Expired Listing</h1><p>This job is no longer available.</p></main></body></html>',
    visibleText: "Expired Listing\nThis job is no longer available.",
  };
  const httpLinkOutlier = (slug: string, title: string) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body><nav><a href="https://board.example/jobs">All jobs</a></nav><main><h1>${title}</h1><p>${largeBody} (${slug})</p></main></body></html>`,
    visibleText: `${httpHeader}\n${title}\n${largeBody} (${slug})\n\n${httpFooter}`,
  });
  const browserDistinct = (slug: string, title: string) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body>${navHtml}<main><h1>${title}</h1><p>Rendered posting ${slug}.</p></main></body></html>`,
    visibleText: `${browserHeader}\n${title}\nRendered posting ${slug}.\n\n${browserFooter}`,
  });

  const pages = new Map([
    ["https://board.example/jobs/h1", httpNormal("h1", "HTTP Role 1")],
    ["https://board.example/jobs/h-redirect", httpRedirectOutlier],
    ["https://board.example/jobs/h-missing-link", httpLinkOutlier("h-missing-link", "HTTP Missing Link")],
    ["https://board.example/jobs/h2", httpNormal("h2", "HTTP Role 2")],
    ["https://board.example/jobs/h3", httpNormal("h3", "HTTP Role 3")],
    ["https://board.example/jobs/b1", browserDistinct("b1", "Browser Role 1")],
    ["https://board.example/jobs/b2", browserDistinct("b2", "Browser Role 2")],
    ["https://board.example/jobs/b3", browserDistinct("b3", "Browser Role 3")],
  ]);
  const makeCard = (slug: string, title: string): ListingCard => ({
    ...card(title, slug),
    url: `https://board.example/jobs/${slug}`,
  });
  const readPage = (url: string) => Promise.resolve(pages.get(url)!);

  // 1. Initial HTTP group contains a redirected expired page AND a link-outlier page interleaved
  // ahead of normal pages. Chrome must still be established from the normal pages, and normal
  // pages must be partitioned ahead of the link-outlier so normal batches reuse the full pinned prefix.
  await readListings({
    cards: [
      makeCard("h-redirect", "Expired"),
      makeCard("h-missing-link", "HTTP Missing Link"),
      makeCard("h1", "HTTP Role 1"),
      makeCard("h2", "HTTP Role 2"),
      makeCard("h3", "HTTP Role 3"),
    ],
    client,
    conversationKey: "listing:page_read",
    lane: "http",
    continueInBrowser: false,
    signal,
    readPage,
  });

  // 2. Subsequent 1-card browser passive reads with different rendered visibleText must fall back
  // to browser-lane chrome (learning on b2, reusing byte-identically on b3) while sharing stableSystem with HTTP.
  for (const [slug, title] of [
    ["b1", "Browser Role 1"],
    ["b2", "Browser Role 2"],
    ["b3", "Browser Role 3"],
  ] as const) {
    await readListings({
      cards: [makeCard(slug, title)],
      client,
      conversationKey: "listing:page_read",
      lane: "browser",
      continueInBrowser: true,
      signal,
      readPage,
    });
  }

  const httpCalls = captured.slice(0, captured.length - 3);
  const browserCalls = captured.slice(-3);
  expect(httpCalls.length).toBeGreaterThanOrEqual(2);
  const [b1, b2, b3] = browserCalls;
  const firstHttp = httpCalls[0];
  if (!firstHttp || !b1?.stableSystem || !b2 || !b3)
    throw new Error("Missing HTTP or browser page reads");

  // HTTP and browser passive reads share byte-identical stableSystem (including JSON footer).
  expect(firstHttp.stableSystem).toBeTruthy();
  expect(firstHttp.stableSystem).toContain("Return compact final JSON only");
  expect(b1.stableSystem).toBe(firstHttp.stableSystem);
  expect(b1.system.startsWith(b1.stableSystem)).toBe(true);
  expect(b1.system).toContain("requiresInteraction");

  // Normal HTTP batches establish and reuse byte-identical textOnEveryPage + linksOnEveryPage despite initial outliers.
  const fullHttpPrefixMatches = httpCalls.filter(
    (c) =>
      c.stableLead === firstHttp.stableLead &&
      c.stableLeadEnd === firstHttp.stableLeadEnd &&
      c.stableLead?.includes("Northwind Board") &&
      c.stableLeadEnd?.includes("https://board.example/about"),
  );
  expect(fullHttpPrefixMatches.length).toBeGreaterThanOrEqual(2);

  // Browser lane learns its own visibleText chrome on b2 and reuses it byte-identically on b3.
  expect(b2.stableLead).toContain("NORTHWIND CAREERS LIVE");
  expect(b2.stableLeadEnd).toContain("https://board.example/about");
  expect(b3.stableLead).toBe(b2.stableLead);
  expect(b3.stableLeadEnd).toBe(b2.stableLeadEnd);
});

test("page_read fans out same-source parallel batches in one wave after the lead warms systemKey and fullKey", async () => {
  const signal = new AbortController().signal;
  const releases: Array<() => void> = [];
  let inFlight = 0;
  let maxParallelAfterFirst = 0;
  let callIndex = 0;
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
      callIndex += 1;
      const myCall = callIndex;
      inFlight += 1;
      if (myCall > 1) maxParallelAfterFirst = Math.max(maxParallelAfterFirst, inFlight);
      const parsed = JSON.parse(messages[1].content) as {
        listings: Array<{ id: number; title: string; url: string }>;
      };
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      inFlight -= 1;
      return {
        content: JSON.stringify({
          jobs: parsed.listings.map((item) => ({
            id: item.id,
            title: item.title,
            company: "Northwind",
            location: "Remote",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: "Full-time",
            seniority: null,
            salaryText: null,
            canonicalUrl: item.url,
            applyUrl: `https://board.example/apply/${item.id}`,
            closed: false,
            isListing: true,
            index: false,
            fullListingRead: true,
          })),
        }),
      };
    }),
  };

  const navHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a></nav>';
  const headerText = "Northwind Careers\nAll jobs\nAbout\n";
  const footerText = "Privacy\nTerms";
  const bodyBlock = "Detailed systems engineering role. ".repeat(1_200); // >40k chars => 1 listing per batch => 3 concurrent batches
  const pages = new Map(
    ["p1", "p2", "p3"].map((slug) => [
      `https://board.example/jobs/${slug}`,
      {
        finalUrl: `https://board.example/jobs/${slug}`,
        html: `<html><body>${navHtml}<main><h1>Role ${slug}</h1><p>${bodyBlock} ${slug}</p></main></body></html>`,
        visibleText: `${headerText}\nRole ${slug}\n${bodyBlock} ${slug}\n\n${footerText}`,
      },
    ]),
  );

  const run = readListings({
    cards: ["p1", "p2", "p3"].map((slug) => ({
      ...card(`Role ${slug}`, slug),
      url: `https://board.example/jobs/${slug}`,
    })),
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });

  // Batch 1 starts alone to warm system + chrome prefix.
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  await Promise.resolve();
  expect(releases).toHaveLength(1);

  // Release Batch 1 -> Batches 2 AND 3 must both launch concurrently (no second serial round-trip!).
  const lead = releases[0];
  if (!lead) throw new Error("Missing first batch");
  lead();
  await vi.waitFor(() => expect(releases).toHaveLength(3));
  expect(maxParallelAfterFirst).toBe(2);

  for (const release of releases.slice(1)) release();
  await run;
});

test("page_read keeps byte-identical system + chrome prefix across HTTP and browser via post-chrome snapshotSource and weighs full unshared payload size", async () => {
  const signal = new AbortController().signal;
  const captured: Array<{
    system: string;
    user: string;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
  }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      (messages, _tools, options) => {
        const user = messages[1].content;
        const parsed = JSON.parse(user) as {
          listings: Array<{ id: number; title: string; url: string }>;
        };
        captured.push({
          system: messages[0].content,
          user,
          stableSystem: options?.stableSystem,
          stableLead: options?.stableLead,
          stableLeadEnd: options?.stableLeadEnd,
        });
        return Promise.resolve({
          content: JSON.stringify({
            jobs: parsed.listings.map((item) => ({
              id: item.id,
              title: item.title,
              company: "Northwind",
              location: "Remote",
              workModes: ["remote"],
              sourceJobId: null,
              employmentType: "Full-time",
              seniority: null,
              salaryText: null,
              canonicalUrl: item.url,
              applyUrl: `https://board.example/apply/${item.id}`,
              closed: false,
              isListing: true,
              index: false,
              fullListingRead: true,
              requiresInteraction: false,
            })),
          }),
        });
      },
    ),
  };

  const navHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a><a href="https://board.example/post">Post a job</a></nav>';
  const headerText = "Northwind Board\nAll jobs\nAbout\nPost a job\n";
  const footerText = "Privacy Policy\nTerms of Service\nCopyright Northwind";
  // Short main body (~1.5k) but heavy unshared pageText (~24k) so naive body-only weighting would pack both into >48k.
  const shortBody = "Build reliable TypeScript APIs. ".repeat(48);
  const heavyAside = (slug: string) =>
    `Related openings sidebar ${slug}: `.repeat(720);

  const makePage = (slug: string, title: string) => ({
    finalUrl: `https://board.example/jobs/${slug}`,
    html: `<html><body>${navHtml}<main><h1>${title}</h1><p>${shortBody} (${slug})</p><a href="https://board.example/apply/${slug}">Apply</a></main></body></html>`,
    visibleText: `${headerText}\n${title}\n${shortBody} (${slug})\n${heavyAside(slug)}\n\n${footerText}`,
  });
  const pages = new Map([
    ["https://board.example/jobs/p1", makePage("p1", "Role 1")],
    ["https://board.example/jobs/p2", makePage("p2", "Role 2")],
    ["https://board.example/jobs/p3", makePage("p3", "Role 3")],
  ]);
  const makeCard = (slug: string, title: string): ListingCard => ({
    ...card(title, slug),
    url: `https://board.example/jobs/${slug}`,
  });

  // 1. Two-page HTTP read establishes chrome and splits into 2 batches because unshared pageText exceeds 40k combined.
  await readListings({
    cards: [makeCard("p1", "Role 1"), makeCard("p2", "Role 2")],
    client,
    conversationKey: "listing-page-reading",
    lane: "http",
    continueInBrowser: false,
    signal,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });
  // 2. Subsequent browser passive read shares the EXACT same system message AND textOnEveryPage+linksOnEveryPage prefix!
  await readListings({
    cards: [makeCard("p3", "Role 3")],
    client,
    conversationKey: "listing-page-reading",
    lane: "browser",
    continueInBrowser: true,
    signal,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });

  expect(captured).toHaveLength(3);
  const [http1, http2, browser1] = captured;
  expect(browser1.system).toBe(http1.system);
  expect(browser1.stableSystem).toBe(http1.stableSystem);
  expect(http2.stableLead).toBe(http1.stableLead);
  expect(browser1.stableLead).toBe(http1.stableLead);
  expect(browser1.stableLeadEnd).toBe(http1.stableLeadEnd);
  // snapshotSource:"browser" sits strictly AFTER textOnEveryPage + linksOnEveryPage.
  const prefix = `${browser1.stableLead}${browser1.stableLeadEnd}`;
  expect(http1.user.startsWith(prefix)).toBe(true);
  expect(browser1.user.startsWith(prefix)).toBe(true);
  expect(browser1.user.slice(prefix.length)).toContain(
    '"snapshotSource":"browser"',
  );
  expect(http1.user).not.toContain('"snapshotSource"');
});

test("declared feed completes HTTP collection when entries cross postedWithinCutoffMs and enriches browser-lane table rows with full feed descriptions", async () => {
  const skeletonHtml = `<!doctype html><html><head>
    <link rel="alternate" type="application/json" title="Jobs JSON" href="/jobs.json" />
  </head><body><main><table><tr class="placeholder job"><td colspan="5"></td></tr></table></main></body></html>`;
  const renderedTableHtml = `<!doctype html><html><head>
    <link rel="alternate" type="application/json" title="Jobs JSON" href="/jobs.json" />
  </head><body><main><table>
    <tr class="job">
      <td><a href="/remote-jobs/101-platform-engineer"><h2>Platform Engineer</h2></a></td>
      <td><div class="company">Northwind</div></td>
      <td><div class="location">Remote Europe</div></td>
      <td><time datetime="2026-12-15T10:00:00Z">1d</time></td>
    </tr>
  </table></main></body></html>`;
  const feedJson = JSON.stringify([
    { legal: "Feed header" },
    {
      id: "101",
      position: "Platform Engineer",
      company: "Northwind",
      location: "Remote Europe",
      date: "2026-12-15T10:00:00Z",
      url: "https://tableboard.example.test/remote-jobs/101-platform-engineer",
      description:
        "Full published role description for Platform Engineer at Northwind with TypeScript and Kubernetes.",
    },
    {
      id: "102",
      position: "Backend Engineer",
      company: "Beta Labs",
      location: "Worldwide",
      date: "2026-12-14T10:00:00Z",
      url: "https://tableboard.example.test/remote-jobs/102-backend-engineer",
      description:
        "Full published role description for Backend Engineer at Beta Labs.",
    },
    {
      id: "103",
      position: "Old Archive Role",
      company: "Legacy Co",
      location: "Worldwide",
      date: "2026-11-01T10:00:00Z",
      url: "https://tableboard.example.test/remote-jobs/103-old-archive-role",
      description: "Posted outside the 7-day window.",
    },
    {
      id: "104",
      position: "Older Archive Role",
      company: "Legacy Co",
      location: "Worldwide",
      date: "2026-10-20T10:00:00Z",
      url: "https://tableboard.example.test/remote-jobs/104-older-archive-role",
      description: "Also posted outside the 7-day window.",
    },
    {
      id: "105",
      position: "Oldest Archive Role",
      company: "Legacy Co",
      location: "Worldwide",
      date: "2026-10-10T10:00:00Z",
      url: "https://tableboard.example.test/remote-jobs/105-oldest-archive-role",
      description: "Third entry outside the 7-day window.",
    },
  ]);

  // 1. HTTP lane with active postedWithinCutoffMs stops cleanly once the feed crosses the cutoff (no browser trap).
  const httpResult = await collectSource({
    source: {
      id: "tableboard",
      label: "Table Board",
      url: "https://tableboard.example.test/",
    },
    lane: "http",
    postedWithinCutoffMs: Date.parse("2026-12-09T00:00:00Z"),
    postedWithinDays: 7,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: url.endsWith("/jobs.json") ? feedJson : skeletonHtml,
      }),
  });
  expect(httpResult.complete).toBe(true);
  expect(httpResult.requiresBrowser).toBeFalsy();
  expect(httpResult.cards.map((c) => c.title)).toEqual([
    "Platform Engineer",
    "Backend Engineer",
  ]);
  expect(httpResult.cards[0]?.listingText).toContain(
    "Full published role description for Platform Engineer",
  );

  // 2. Browser lane with viewport-truncated <tr> DOM rows still merges the declared feed's remaining entries & listingText.
  const browserResult = await collectSource({
    source: {
      id: "tableboard",
      label: "Table Board",
      url: "https://tableboard.example.test/",
    },
    lane: "browser",
    postedWithinCutoffMs: Date.parse("2026-12-09T00:00:00Z"),
    postedWithinDays: 7,
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: url.endsWith("/jobs.json") ? feedJson : renderedTableHtml,
      }),
  });
  expect(browserResult.cards.map((c) => c.title)).toEqual([
    "Platform Engineer",
    "Backend Engineer",
  ]);
  expect(browserResult.cards[0]?.listingText).toContain(
    "Full published role description for Platform Engineer",
  );
  expect(browserResult.cards[1]?.listingText).toContain(
    "Full published role description for Backend Engineer",
  );
});

test("page_read omits already-covered body from description, keeps only genuinely missing JSON-LD lines, and preserves full saved description", async () => {
  const sentListings: Array<{
    pageText?: unknown;
    description?: string;
  }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const parsed = JSON.parse(messages[1].content) as {
        listings: Array<{ id: number; url: string; pageText?: unknown; description?: string }>;
      };
      for (const item of parsed.listings) {
        sentListings.push({
          pageText: item.pageText,
          ...(item.description !== undefined ? { description: item.description } : {}),
        });
      }
      return Promise.resolve({
        content: JSON.stringify({
          jobs: parsed.listings.map((item) => ({
            id: item.id,
            title: "Senior Backend Engineer",
            company: "Northwind",
            location: "Remote, Europe",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: "Full-time",
            seniority: null,
            salaryText: null,
            canonicalUrl: item.url,
            applyUrl: `https://board.example/apply/${item.id}`,
            closed: false,
            isListing: true,
            index: false,
            fullListingRead: true,
          })),
        }),
      });
    }),
  };

  const p1 =
    "Northwind builds real-time logistics infrastructure across twenty European markets with TypeScript and PostgreSQL.";
  const p2 =
    "You will architect distributed microservices, improve database query plans, and mentor engineers across time zones.";
  const p3 =
    "Requirements include five years of production backend engineering experience, automated testing, and clear written communication.";
  const missingClaim = "Must hold valid work authorization in the European Union.";

  // Page 1: single-line flattened JSON-LD repeating visible body + 1 genuinely missing sentence.
  const htmlWithExtra = `<html><head><script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "Senior Backend Engineer",
    description: `${p1} ${p2} ${missingClaim} ${p3}`,
  })}</script></head><body><main><h1>Senior Backend Engineer</h1><p>${p1}</p><h2>What you will do</h2><p>${p2}</p><h2>Requirements</h2><ul><li>${p3}</li></ul></main></body></html>`;

  // Page 2: JSON-LD repeats visible body with different bullet formatting and interleaved headings -> zero extra.
  const htmlFullyCovered = `<html><head><script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "Senior Backend Engineer",
    description: `${p1}\n- ${p2}\n• ${p3}`,
  })}</script></head><body><main><h1>Senior Backend Engineer</h1><p>${p1}</p><h2>What you will do</h2><p>${p2}</p><h2>Requirements</h2><ul><li>${p3}</li></ul></main></body></html>`;

  const pages = new Map([
    ["https://www.board.example/jobs/extra", { finalUrl: "https://www.board.example/jobs/extra", html: htmlWithExtra }],
    ["https://board.example/jobs/covered", { finalUrl: "https://board.example/jobs/covered", html: htmlFullyCovered }],
  ]);

  const result = await readListings({
    cards: [
      { ...card("Senior Backend Engineer", "extra"), url: "https://www.board.example/jobs/extra" },
      { ...card("Senior Backend Engineer", "covered"), url: "https://board.example/jobs/covered" },
    ],
    client,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });

  expect(result.jobs).toHaveLength(2);
  expect(sentListings).toHaveLength(2);
  // Listing 1: page_read receives ONLY the single missing sentence in `description`, never a 9KB copy of visible body.
  expect(sentListings[0]?.description).toBe(missingClaim);
  // Saved job description keeps full visible body AND the missing claim once (not duplicated).
  expect(result.jobs[0]?.description).toContain(p1);
  expect(result.jobs[0]?.description).toContain(missingClaim);
  expect(result.jobs[0]?.description.split(p1)).toHaveLength(2);
  // Listing 2: fully covered by pageText -> `description` omitted entirely from page_read!
  expect(sentListings[1]).not.toHaveProperty("description");
  expect(result.jobs[1]?.description).toContain(p1);
  expect(result.jobs[1]?.description.split(p1)).toHaveLength(2);
});

test("page_read warms shared textOnEveryPage (leadKey) across sibling batches even when linksOnEveryPage differs and handles leader failure without cold stampede", async () => {
  const signal = new AbortController().signal;
  const releases: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  const startedBatches: Array<{ urls: string[]; lead?: string; leadEnd?: string }> = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages, _tools, options) => {
      const parsed = JSON.parse(messages[1].content) as {
        listings: Array<{ id: number; title: string; url: string }>;
      };
      startedBatches.push({
        urls: parsed.listings.map((item) => item.url),
        lead: options?.stableLead,
        leadEnd: options?.stableLeadEnd,
      });
      await new Promise<void>((resolve, reject) => {
        releases.push({ resolve, reject });
      });
      return {
        content: JSON.stringify({
          jobs: parsed.listings.map((item) => ({
            id: item.id,
            title: item.title,
            company: "Northwind",
            location: "Remote",
            workModes: ["remote"],
            sourceJobId: null,
            employmentType: "Full-time",
            seniority: null,
            salaryText: null,
            canonicalUrl: item.url,
            applyUrl: `https://board.example/apply/${item.id}`,
            closed: false,
            isListing: true,
            index: false,
            fullListingRead: true,
          })),
        }),
      };
    }),
  };

  const fullNavHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a><a href="https://board.example/about">About</a><a href="https://board.example/pricing">Pricing</a><a href="https://board.example/blog">Blog</a></nav>';
  const partialNavHtml =
    '<nav><a href="https://board.example/jobs">All jobs</a></nav>';
  const headerText = "Board Header\nAll jobs\nAbout\n";
  const footerText = "Board Footer\nPrivacy\nTerms";
  const heavyBody = "Detailed distributed systems engineering work. ".repeat(1_000); // >40k => 1 listing per batch

  const pages = new Map([
    [
      "https://other.example/jobs/a1",
      {
        finalUrl: "https://other.example/jobs/a1",
        html: `<main><h1>Other A1</h1><p>Short other site body.</p></main>`,
      },
    ],
    [
      "https://board.example/jobs/b1",
      {
        finalUrl: "https://board.example/jobs/b1",
        html: `<html><body>${fullNavHtml}<main><h1>Role B1</h1><p>${heavyBody} B1</p></main></body></html>`,
        visibleText: `${headerText}\nRole B1\n${heavyBody} B1\n\n${footerText}`,
      },
    ],
    [
      "https://board.example/jobs/b2",
      {
        finalUrl: "https://board.example/jobs/b2",
        html: `<html><body>${fullNavHtml}<main><h1>Role B2</h1><p>${heavyBody} B2</p></main></body></html>`,
        visibleText: `${headerText}\nRole B2\n${heavyBody} B2\n\n${footerText}`,
      },
    ],
    [
      "https://board.example/jobs/b3",
      {
        finalUrl: "https://board.example/jobs/b3",
        html: `<html><body>${partialNavHtml}<main><h1>Role B3</h1><p>${heavyBody} B3</p></main></body></html>`,
        visibleText: `${headerText}\nRole B3\n${heavyBody} B3\n\n${footerText}`,
      },
    ],
  ]);

  // 1. Site A starts warming systemKey first.
  const siteARun = readListings({
    cards: [{ ...card("Other A1", "a1"), sourceId: "other", url: "https://other.example/jobs/a1" }],
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });
  await vi.waitFor(() => expect(releases).toHaveLength(1));

  // 2. While Site A is warming systemKey, Board B launches 3 batches:
  //    B1 & B2 share textOnEveryPage + full 3-link linksOnEveryPage,
  //    B3 shares the EXACT same textOnEveryPage but only 2-link linksOnEveryPage (different leadEnd!).
  const boardBRun = readListings({
    cards: [
      { ...card("Role B1", "b1"), url: "https://board.example/jobs/b1" },
      { ...card("Role B2", "b2"), url: "https://board.example/jobs/b2" },
      { ...card("Role B3", "b3"), url: "https://board.example/jobs/b3" },
    ],
    client,
    conversationKey: "listing:page_read",
    signal,
    readPage: (url) => Promise.resolve(pages.get(url)!),
  });

  // Still only Site A in flight.
  await Promise.resolve();
  await Promise.resolve();
  expect(releases).toHaveLength(1);

  // Release Site A -> ONLY Board B's lead batch (B1) may launch to warm textOnEveryPage (leadKey)!
  // B3 MUST wait for B1 even though B3 has a different linksOnEveryPage (leadEnd)!
  releases[0].resolve();
  await siteARun;
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  await new Promise((r) => setTimeout(r, 15));
  expect(releases).toHaveLength(2);
  expect(startedBatches[1]?.urls).toEqual(["https://board.example/jobs/b1"]);

  // Fail B1 -> ONLY ONE follower (B2) takes over as leader (NO cold stampede of both B2 and B3!).
  releases[1].reject(new Error("transient 503"));
  await vi.waitFor(() => expect(releases).toHaveLength(3));
  await new Promise((r) => setTimeout(r, 15));
  expect(releases).toHaveLength(3);

  // Complete B2 -> now B3 launches with leadKey warm!
  releases[2].resolve();
  await vi.waitFor(() => expect(releases).toHaveLength(4));
  expect(startedBatches[2]?.lead).toBeTruthy();
  expect(startedBatches[3]?.lead).toBe(startedBatches[2]?.lead);
  expect(startedBatches[3]?.leadEnd).not.toBe(startedBatches[2]?.leadEnd);

  releases[3].resolve();
  await boardBRun;
});

test("page_read labels JSON-LD baseSalary separately as jsonLdSalaryText and instructs preserving visible non-USD currency verbatim", async () => {
  const requested: ListingCard = {
    ...card("Senior Robotics Engineer", "robotics-eur"),
    url: "https://board.example/companies/euro-robotics/jobs/robotics-eur",
    text: "Senior Robotics Engineer\nEuro Robotics\nParis, France",
  };
  const html = `<!doctype html><html><head>
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: "Senior Robotics Engineer",
      hiringOrganization: { "@type": "Organization", name: "Euro Robotics" },
      jobLocation: {
        "@type": "Place",
        address: {
          "@type": "PostalAddress",
          addressLocality: "Paris",
          addressCountry: "FR",
        },
      },
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "USD",
        value: {
          "@type": "QuantitativeValue",
          unitText: "YEAR",
          minValue: 70000,
          maxValue: 90000,
        },
      },
    })}</script>
  </head><body><main>
    <h1>Senior Robotics Engineer</h1>
    <p>€70K - €90K EUR • Paris, France</p>
    <p>Base salary: EUR 70,000 to 90,000 gross per year. Build autonomous flight controllers.</p>
  </main></body></html>`;

  let systemPrompt = "";
  let sentListing:
    | {
        pageText: string;
        published: Record<string, unknown> | null;
      }
    | undefined;
  const result = await readListings({
    cards: [requested],
    readPage: () => Promise.resolve({ finalUrl: requested.url, html }),
    client: {
      chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
        systemPrompt = String(messages[0]?.content ?? "");
        const payload = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          listings: Array<{
            pageText: string;
            published: Record<string, unknown> | null;
          }>;
        };
        sentListing = payload.listings[0];
        return Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: "Senior Robotics Engineer",
                company: "Euro Robotics",
                location: "Paris, France",
                workModes: ["onsite"],
                sourceJobId: "robotics-eur",
                employmentType: "Full-time",
                seniority: "Senior",
                salaryText: "€70K - €90K EUR",
                canonicalUrl: requested.url,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                matchesRequestedListing: true,
                fullListingRead: true,
              },
            ],
          }),
        });
      }),
    },
  });

  expect(systemPrompt).toContain("published.jsonLdSalaryText");
  expect(systemPrompt).toContain(
    "never convert currencies, assume $/USD, or let published.jsonLdSalaryText override a visible posting's currency or pay range",
  );
  expect(sentListing?.pageText).toContain("€70K - €90K EUR");
  expect(sentListing?.pageText).toContain(
    "Base salary: EUR 70,000 to 90,000 gross per year.",
  );
  expect(sentListing?.published).toMatchObject({
    jsonLdSalaryText: "USD 70,000 – 90,000 / year",
  });
  expect(sentListing?.published).not.toHaveProperty("salaryText");
  expect(result.failures).toEqual([]);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    company: "Euro Robotics",
    salaryText: "€70K - €90K EUR",
  });
});

test("a redirected posting that lands on another employer's closed vacancy never saves the unrelated body, URL, or structured metadata", async () => {
  const requested: ListingCard = {
    ...card(
      "Principal Software Engineer, Design System",
      "alpha-design-1137839",
    ),
    url: "https://board.example/remote-jobs/principal-design-system-alpha-1137839",
    text: "Principal Software Engineer, Design System\nAlpha Corp\nWorldwide\nLead the cross-platform design system team.",
    companyHint: "Alpha Corp",
    locationHint: "Worldwide",
    postedAt: "2026-12-10T00:00:00.000Z",
  };
  const redirectedUnrelatedUrl =
    "https://board.example/remote-jobs/automotive-simulation-beta-engineering-1137839";
  const unrelatedHtml = `<!doctype html><html><head>
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: "Automotive Vehicle Simulation Engineer",
      hiringOrganization: {
        "@type": "Organization",
        name: "Beta Digital Engineering",
      },
      datePosted: "2026-11-19",
      jobLocation: {
        "@type": "Place",
        address: { "@type": "PostalAddress", addressCountry: "DE" },
      },
    })}</script>
  </head><body><main>
    <h1>Automotive Vehicle Simulation Engineer</h1>
    <p>Beta Digital Engineering — Software Defined Vehicle Simulation and Development.</p>
    <p>Looks like this career opportunity is no longer available.</p>
    <a href="https://beta.example/apply/1137839">Apply now</a>
  </main></body></html>`;

  for (const explicitMatchFlag of [false, undefined] as const) {
    let systemPrompt = "";
    const result = await readListings({
      cards: [requested],
      readPage: () =>
        Promise.resolve({
          finalUrl: redirectedUnrelatedUrl,
          html: unrelatedHtml,
        }),
      client: {
        chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
          systemPrompt = String(messages[0]?.content ?? "");
          return Promise.resolve({
            content: JSON.stringify({
              jobs: [
                {
                  id: 0,
                  title: requested.title,
                  company: "Alpha Corp",
                  location: "Worldwide",
                  workModes: ["remote"],
                  sourceJobId: "1137839",
                  employmentType: null,
                  seniority: "Principal",
                  salaryText: null,
                  canonicalUrl: redirectedUnrelatedUrl,
                  applyUrl: "https://beta.example/apply/1137839",
                  closed: true,
                  isListing: true,
                  index: false,
                  ...(explicitMatchFlag !== undefined
                    ? { matchesRequestedListing: explicitMatchFlag }
                    : {}),
                  fullListingRead: false,
                  postedAtText: "28d ago",
                  hiringPlaceEvidence: "Germany only",
                  descriptionSupplement: "Beta Digital Engineering perks",
                },
              ],
            }),
          });
        }),
      },
    });

    expect(systemPrompt).toContain("matchesRequestedListing=false");
    expect(result.failures).toEqual([]);
    expect(result.jobs).toHaveLength(1);
    const saved = result.jobs[0];
    expect(saved).toMatchObject({
      title: requested.title,
      company: "Alpha Corp",
      url: requested.url,
      applyUrl: null,
      postedAt: "2026-12-10T00:00:00.000Z",
      hiddenReason: "Closed: this vacancy is no longer accepting applications.",
      facts: {
        fullListingRead: false,
      },
    });
    expect(saved.alternateUrls).toBeUndefined();
    expect(saved.description).toContain(
      "Lead the cross-platform design system team.",
    );
    expect(saved.description).not.toContain("Beta Digital Engineering");
    expect(saved.description).not.toContain("Vehicle Simulation");
    expect(saved.facts?.listingCardText ?? "").not.toContain("Detail JobPosting");
    expect(saved.facts?.listingCardText ?? "").not.toContain("Germany only");
    expect(saved.facts?.postingDateEvidence?.detail).toBeUndefined();
  }
});

test("matchesRequestedListing=false on an open unrelated listing rejects saving the wrong employer's body", async () => {
  const requested: ListingCard = {
    ...card("Principal Software Engineer", "alpha-open-redirect"),
    url: "https://board.example/jobs/alpha-open-redirect",
    text: "Principal Software Engineer\nAlpha Corp\nWorldwide",
  };
  const result = await readListings({
    cards: [requested],
    lane: "browser",
    readPage: () =>
      Promise.resolve({
        finalUrl: "https://board.example/jobs/beta-other-role",
        html: "<main><h1>Vehicle Simulation Engineer</h1><p>Beta Digital Engineering is hiring.</p></main>",
      }),
    client: {
      chatWithTools: vi.fn<LLMClient["chatWithTools"]>(() =>
        Promise.resolve({
          content: JSON.stringify({
            jobs: [
              {
                id: 0,
                title: requested.title,
                company: "Alpha Corp",
                location: "Worldwide",
                workModes: ["remote"],
                sourceJobId: null,
                employmentType: null,
                seniority: null,
                salaryText: null,
                closed: false,
                isListing: true,
                index: false,
                matchesRequestedListing: false,
                fullListingRead: false,
              },
            ],
          }),
        }),
      ),
    },
  });

  expect(result.jobs).toEqual([]);
  expect(result.failures).toEqual([
    expect.objectContaining({
      url: requested.url,
      reason: "The landed page showed a different vacancy than the one requested.",
    }),
  ]);
});
