import {
  CandidateProfileSchema,
  DiscoveryPageReadError,
  JobDetailSchema,
  type CandidateProfile,
  type JobDetail,
  type ReadDiscoveryPostingPage,
} from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";
import { PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS, collectAtsFeed } from "./ats-public-feed";
import { collectSource, fitJobs } from "./listing-engine";
import { fitResponseSchema, fitSchema } from "./listing-fit-response";
import { readInventoryHtml } from "./listing-html";
import {
  collectPublicFeed,
  probeEmployerDestinationHtml,
  probeStructuredAtsPosting,
} from "./public-board-feed";
import { verifyStructuredAtsPosting } from "./structured-posting-verification";

describe("direct company career page extraction (Item 1)", () => {
  test("extracts heading-less anchor cards from Vercel, Linear, and Anthropic HTML shapes while ignoring nav, footer, breadcrumbs, and locale links", () => {
    const vercelHtml = `<!doctype html><html><body>
      <header><nav><a href="/careers">Careers</a><a href="/careers/benefits">Benefits</a></nav></header>
      <main>
        <a href="#positions">Open Positions</a>
        <a data-testid="careers/position/0" href="/careers/account-executive-commercial-6231864004">
          <div>
            <p data-testid="careers/position-title/0">Account Executive, Commercial</p>
            <p data-testid="careers/position-locations/0">Germany</p>
          </div>
          <span>Read more</span>
        </a>
        <a data-testid="careers/position/1" href="/careers/staff-software-engineer-5999792004">
          <div>
            <p data-testid="careers/position-title/1">Staff Software Engineer</p>
            <p data-testid="careers/position-locations/1">Remote - US</p>
          </div>
          <span>Read more</span>
        </a>
        <a href="/careers/blog/life-at-vercel"><span>Life at Vercel</span><span>Blog</span></a>
      </main>
      <footer><a href="/careers/about">About</a></footer>
    </body></html>`;
    const vercel = readInventoryHtml(vercelHtml, "https://vercel.com/careers", {
      id: "vercel",
      label: "Vercel",
    });
    expect(vercel.cards.map((c) => ({ title: c.title, url: c.url, loc: c.locationHint }))).toEqual([
      {
        title: "Account Executive, Commercial",
        url: "https://vercel.com/careers/account-executive-commercial-6231864004",
        loc: "Germany",
      },
      {
        title: "Staff Software Engineer",
        url: "https://vercel.com/careers/staff-software-engineer-5999792004",
        loc: "Remote - US",
      },
    ]);

    const linearHtml = `<!doctype html><html><body><main>
      <a href="/careers/6dd5500a-4bd4-4f57-ba09-7b07acefecf4" class="X2WvJq_jobRow I_mUeq_root">
        <div class="X2WvJq_rowLeft"><span class="Text iQSxld">Account Executive, Enterprise</span></div>
        <div class="X2WvJq_rowRight"><span class="Text PuXKu X2WvJq_location">Singapore</span><span class="X2WvJq_learnMore">Learn more</span></div>
      </a>
      <a href="/careers/cb8e77a6-4316-45c6-ac8d-7ade980cd65e" class="X2WvJq_jobRow I_mUeq_root">
        <div class="X2WvJq_rowLeft"><span class="Text iQSxld">Product Manager</span></div>
        <div class="X2WvJq_rowRight"><span class="Text PuXKu X2WvJq_location">Europe (Remote)</span><span class="X2WvJq_learnMore">Learn more</span></div>
      </a>
    </main></body></html>`;
    const linear = readInventoryHtml(linearHtml, "https://linear.app/careers", {
      id: "linear",
      label: "Linear",
    });
    expect(linear.cards.map((c) => ({ title: c.title, url: c.url, loc: c.locationHint }))).toEqual([
      {
        title: "Account Executive, Enterprise",
        url: "https://linear.app/careers/6dd5500a-4bd4-4f57-ba09-7b07acefecf4",
        loc: "Singapore",
      },
      {
        title: "Product Manager",
        url: "https://linear.app/careers/cb8e77a6-4316-45c6-ac8d-7ade980cd65e",
        loc: "Europe (Remote)",
      },
    ]);

    const anthropicHtml = `<!doctype html><html><body><main>
      <a href="/careers" class="_8DFgsW_breadcrumb">Back to Careers</a>
      <a href="/es-es/careers/jobs/" hreflang="es"><span>español</span></a>
      <a href="https://job-boards.greenhouse.io/anthropic/jobs/4980436008" class="_8DFgsW_jobItem">
        <div class="_8DFgsW_jobInfo">
          <div class="_8DFgsW_jobRole"><p class="caption">Research Manager, Interpretability</p></div>
          <div class="_8DFgsW_jobLocation"><p class="caption">San Francisco, CA</p></div>
        </div>
        <div class="_8DFgsW_jobAction"><span>Apply</span></div>
      </a>
    </main></body></html>`;
    const anthropic = readInventoryHtml(
      anthropicHtml,
      "https://www.anthropic.com/careers/jobs",
      { id: "anthropic", label: "Anthropic" },
    );
    expect(
      anthropic.cards.map((c) => ({
        title: c.title,
        url: c.url,
        loc: c.locationHint,
      })),
    ).toEqual([
      {
        title: "Research Manager, Interpretability",
        url: "https://job-boards.greenhouse.io/anthropic/jobs/4980436008",
        loc: "San Francisco, CA",
      },
    ]);
  });
});

describe("browser-lane rendering and self-portal dedup (Items 2 & 3)", () => {
  test("collectSource passes rendered: true when lane is browser and rendered: false when lane is http", async () => {
    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) =>
      Promise.resolve({
        finalUrl: url,
        html: `<html><body><main><a class="jobRow" href="/careers/11111111-1111-4111-8111-111111111111"><span>Backend Engineer</span><span class="location">Remote</span></a></main></body></html>`,
      }),
    );

    await collectSource({
      source: { id: "s1", label: "Direct", url: "https://acme.test/careers" },
      lane: "browser",
      readPage,
    });
    expect(readPage).toHaveBeenCalledWith(
      "https://acme.test/careers",
      expect.objectContaining({ rendered: true }),
    );

    readPage.mockClear();
    await collectSource({
      source: { id: "s1", label: "Direct", url: "https://acme.test/careers" },
      lane: "http",
      readPage,
    });
    expect(readPage).toHaveBeenCalledWith(
      "https://acme.test/careers",
      expect.objectContaining({ rendered: false }),
    );
  });

  test("deduplicates self-URL portal links (trailing slash mismatch) so a single ATS portal is followed cleanly", async () => {
    const cloudflareHtml = `<!doctype html><html><body><main>
      <h1>Careers</h1>
      <a href="/careers/jobs">Open Positions</a>
      <a href="https://boards.greenhouse.io/cloudflare">Open roles</a>
      <a href="https://boards.greenhouse.io/cloudflare/">View all jobs</a>
    </main></body></html>`;
    const parsed = readInventoryHtml(
      cloudflareHtml,
      "https://www.cloudflare.com/careers/jobs/",
      { id: "cf", label: "Cloudflare" },
    );
    expect(parsed.portals).toEqual(["https://boards.greenhouse.io/cloudflare"]);

    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url === "https://www.cloudflare.com/careers/jobs/") {
        return Promise.resolve({ finalUrl: url, html: cloudflareHtml });
      }
      if (url.includes("boards-api.greenhouse.io/v1/boards/cloudflare/jobs")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            jobs: [
              {
                id: 9001001,
                title: "Systems Engineer",
                absolute_url:
                  "https://boards.greenhouse.io/cloudflare/jobs/9001001",
                location: { name: "London, UK" },
                content: "<p>Build the edge network.</p>",
              },
            ],
          }),
        });
      }
      if (url === "https://boards-api.greenhouse.io/v1/boards/cloudflare") {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({ name: "Cloudflare" }),
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const inventory = await collectSource({
      source: {
        id: "cf",
        label: "Cloudflare",
        url: "https://www.cloudflare.com/careers/jobs/",
      },
      lane: "http",
      readPage,
    });
    expect(inventory.complete).toBe(true);
    expect(inventory.cards).toHaveLength(1);
    expect(inventory.cards[0]?.title).toBe("Systems Engineer");
  });
});

describe("public ATS JSON feed timeout (Item 4)", () => {
  test("Lever and Workday public JSON feed fetches request a 30s idle timeout", async () => {
    const leverRead = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url.includes("api.lever.co")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify([
            {
              id: "abc-123",
              text: "Senior Engineer",
              hostedUrl: "https://jobs.lever.co/acme/abc-123",
              categories: { location: "Remote" },
              descriptionPlain: "Build distributed services.",
              createdAt: Date.parse("2026-12-01T00:00:00Z"),
            },
          ]),
        });
      }
      return Promise.resolve({
        finalUrl: url,
        html: "<html><head><title>Acme Jobs</title></head></html>",
      });
    });

    await collectPublicFeed({
      source: { id: "lev", label: "Acme", url: "https://jobs.lever.co/acme" },
      readPage: leverRead,
    });
    expect(PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(leverRead).toHaveBeenCalledWith(
      expect.stringContaining("api.lever.co/v0/postings/acme"),
      expect.objectContaining({
        idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
      }),
    );

    const workdayRead = vi.fn<ReadDiscoveryPostingPage>((url) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          total: 1,
          jobPostings: [
            {
              title: "Staff Engineer",
              externalPath: "/job/Berlin/Staff-Engineer_JR1001",
              locationsText: "Berlin",
              bulletFields: ["JR1001"],
            },
          ],
        }),
      }),
    );
    await collectAtsFeed({
      source: {
        id: "wd",
        label: "Acme WD",
        url: "https://acme.wd5.myworkdayjobs.com/External",
      },
      readPage: workdayRead,
    });
    expect(workdayRead).toHaveBeenCalledWith(
      "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs",
      expect.objectContaining({
        idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
      }),
    );
  });
});

describe("typed structured ATS availability probing (Item 7)", () => {
  test("distinguishes employer 404/410 and active-board absence from transient network errors and unsupported domains", async () => {
    const gh404 = await probeStructuredAtsPosting(
      {
        readPage: () =>
          Promise.reject(
            new DiscoveryPageReadError(
              404,
              "https://boards-api.greenhouse.io/v1/boards/acme/jobs/12345",
            ),
          ),
      },
      "https://boards.greenhouse.io/acme/jobs/12345",
    );
    expect(gh404.status).toBe("unavailable");
    if (gh404.status === "unavailable") {
      expect(gh404.evidence).toMatchObject({
        provider: "greenhouse",
        reason: "http_not_found",
        status: 404,
      });
    }

    const ashbyNotListed = await probeStructuredAtsPosting(
      {
        readPage: (url) =>
          Promise.resolve({
            finalUrl: url,
            html: JSON.stringify({
              jobs: [
                {
                  id: "other-uuid",
                  title: "Other Role",
                  jobUrl: "https://jobs.ashbyhq.com/acme/other-uuid",
                  descriptionPlain: "Open role",
                },
              ],
            }),
          }),
      },
      "https://jobs.ashbyhq.com/acme/missing-uuid",
    );
    expect(ashbyNotListed.status).toBe("unavailable");
    if (ashbyNotListed.status === "unavailable") {
      expect(ashbyNotListed.evidence).toMatchObject({
        provider: "ashby",
        reason: "not_listed",
      });
    }

    const transient503 = await probeStructuredAtsPosting(
      {
        readPage: () => Promise.reject(new DiscoveryPageReadError(503)),
      },
      "https://boards.greenhouse.io/acme/jobs/12345",
    );
    expect(transient503).toMatchObject({
      status: "error",
      provider: "greenhouse",
      httpStatus: 503,
    });

    const networkErr = await probeStructuredAtsPosting(
      {
        readPage: () => Promise.reject(new TypeError("fetch failed")),
      },
      "https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111",
    );
    expect(networkErr).toMatchObject({
      status: "error",
      provider: "lever",
    });

    const customDomain = await probeStructuredAtsPosting(
      { readPage: vi.fn() },
      "https://careers.custom-company.test/roles/staff-engineer",
    );
    expect(customDomain).toEqual({ status: "unsupported" });
  });
});

describe("fit model facts and structured verifier past-deadline closure (Items 7-11)", () => {
  test("fitJobs passes sourcePostingDates, atsAvailabilityEvidence, applyLinkRedirectEvidence, and activeFeedEvidence to the model", async () => {
    const prompts: string[] = [];
    const client = {
      chatWithTools: vi.fn((messages: ReadonlyArray<{ content: string }>) => {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return Promise.resolve({
          content: JSON.stringify({
            fits: [
              {
                id: 42,
                e: {
                  quote: "Remote",
                  explanation: "Compatible.",
                  status: "compatible",
                  kind: "broader_remote",
                  countries: "",
                },
                s: 0,
                closed: true,
                why: "Employer ATS returned 404 and feed no longer lists this opening.",
                w: "Likely closed; ATS 404",
                r: { status: "strong", reason: "Matches role." },
                p: { status: "aligned", reason: "Aligned." },
                c: { status: "strong", reason: "Supported." },
                h: { status: "met", reason: "Met." },
                pay: {
                  minimum: null,
                  maximum: null,
                  currency: null,
                  interval: null,
                  basis: null,
                  quote: "",
                },
              },
            ],
          }),
        });
      }),
    };

    const job: JobDetail = {
      id: 42,
      stage: "found",
      stageChangedAt: "2026-12-14T10:00:00.000Z",
      stageNote: null,
      title: "Staff Engineer",
      company: "Acme",
      location: "Remote",
      workModes: ["remote"],
      salaryText: null,
      postedAt: "2026-09-15T00:00:00.000Z",
      foundAt: "2026-12-10T00:00:00.000Z",
      seenAt: "2026-12-14T00:00:00.000Z",
      sourceCount: 2,
      sourceLabel: "Board",
      searchId: "s1",
      fitScore: null,
      fitSummary: null,
      fitShort: null,
      fitStale: false,
      url: "https://board.test/jobs/42",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/4200001",
      description: "Build reliable distributed systems.",
      summary: null,
      seniority: null,
      employmentType: "Full-time",
      salary: null,
      fit: null,
      sightings: [],
      facts: {
        fullListingRead: true,
        sourcePostingDates: [
          {
            sourceKind: "employer_ats",
            sourceId: "greenhouse",
            sourceLabel: "greenhouse",
            url: "https://boards-api.greenhouse.io/v1/boards/acme/jobs/4200001",
            postedAt: "2026-09-15T00:00:00.000Z",
          },
          {
            sourceKind: "board",
            sourceId: "board-1",
            sourceLabel: "Board",
            url: "https://board.test/jobs/42",
            postedAt: "2026-12-10T00:00:00.000Z",
          },
        ],
        atsAvailabilityEvidence: {
          provider: "greenhouse",
          requestedUrl: "https://boards.greenhouse.io/acme/jobs/4200001",
          observedUrl:
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs/4200001",
          observedAt: "2026-12-14T09:00:00.000Z",
          reason: "http_not_found",
          status: 404,
          detail: "Employer ATS (greenhouse) returned HTTP 404.",
        },
        applyLinkRedirectEvidence: {
          requestedUrl: "https://board.test/go/42",
          landedUrl: "https://acme.test/careers",
          observedAt: "2026-12-14T09:00:00.000Z",
          differentHost: true,
          genericOrNonPosting: true,
        },
        activeFeedEvidence: {
          sourceId: "gh-acme",
          sourceLabel: "Greenhouse Acme",
          lastSeenAt: "2026-12-10T09:00:00.000Z",
          lastCompleteReadAt: "2026-12-14T09:00:00.000Z",
          absentFromLatestCompleteRead: true,
        },
        keySkills: [],
        responsibilities: [],
        minimumQualifications: [],
        preferredQualifications: [],
        benefits: [],
        department: null,
        team: null,
        employerDomain: null,
        atsProvider: null,
      },
    };

    const profile = CandidateProfileSchema.parse({
      id: "p1",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Staff Engineer",
      summary: null,
      currentLocation: "United States",
      currentCity: "Austin",
      currentRegion: "TX",
      currentCountry: "United States",
      timeZone: "America/Chicago",
      citizenshipCountries: ["United States"],
      workEligibility: {
        authorizedCountries: ["United States"],
        requiresSponsorship: false,
      },
      spokenLanguages: [{ id: "en", language: "English", proficiency: "native" }],
      yearsExperience: 8,
      skills: ["TypeScript"],
      baseResume: {
        id: "r1",
        fileName: "resume.pdf",
        uploadedAt: "2026-12-01T00:00:00.000Z",
      },
    });

    const updates = await fitJobs({
      client,
      profile,
      goals: { targetRoles: ["Staff Engineer"], locations: ["Remote"] },
      jobs: [job],
      assessmentDate: "2026-12-14",
    });

    expect(updates).toHaveLength(1);
    const payload = prompts.join("\n");
    expect(payload).toContain("sourcePostingDates");
    expect(payload).toContain("2026-09-15T00:00:00.000Z");
    expect(payload).toContain("2026-12-10T00:00:00.000Z");
    expect(payload).toContain("atsAvailabilityEvidence");
    expect(payload).toContain("http_not_found");
    expect(payload).toContain("applyLinkRedirectEvidence");
    expect(payload).toContain("activeFeedEvidence");
    expect(payload).toContain("absentFromLatestCompleteRead");
    // The model's own closed conclusion is carried out, not re-derived.
    expect(updates[0]).toMatchObject({ id: 42, score: 0, closed: true });
    expect(payload).toContain(
      "Set closed true only when you conclude this vacancy itself no longer accepts applications",
    );
    expect(payload).toContain(
      "Set closed false for an open posting, including one that excludes the person.",
    );
  });

  test("fit response schema asks for the closed conclusion and an open answer carries no closed flag", async () => {
    const { items: item } = fitResponseSchema().schema.properties.fits as {
      items: { required: string[]; properties: Record<string, unknown> };
    };
    expect(item.required).toContain("closed");
    expect(item.properties.closed).toMatchObject({ type: "boolean" });
    // Older scripted replies without the flag still parse as open.
    expect(fitSchema.parse({
      id: 1,
      s: 60,
      why: "Open.",
      r: ["related", "Related."],
      p: ["aligned", "Aligned."],
      c: ["partial", "Partial."],
    }).closed).toBeUndefined();
    const client = {
      chatWithTools: vi.fn(() =>
        Promise.resolve({
          content: JSON.stringify({
            fits: [
              {
                id: 7,
                s: 61,
                closed: false,
                why: "Open posting outside your options.",
                r: ["related", "Related."],
                p: ["conflict", "Location conflict."],
                c: ["partial", "Partial."],
              },
            ],
          }),
        }),
      ),
    };
    const profile = CandidateProfileSchema.parse({
      id: "p2",
      fullName: "Robin Ashford",
      headline: "Engineer",
      yearsExperience: 5,
      skills: ["TypeScript"],
      baseResume: {
        id: "r2",
        fileName: "resume.pdf",
        uploadedAt: "2026-12-01T00:00:00.000Z",
      },
    });
    const [update] = await fitJobs({
      client,
      profile,
      goals: { targetRoles: ["Engineer"], locations: [] },
      jobs: [
        JobDetailSchema.parse({
          id: 7,
          stage: "found",
          stageChangedAt: "2026-12-14T10:00:00.000Z",
          stageNote: null,
          title: "Engineer",
          company: "Acme",
          location: "Remote",
          workModes: ["remote"],
          salaryText: null,
          postedAt: null,
          foundAt: "2026-12-10T00:00:00.000Z",
          seenAt: "2026-12-14T00:00:00.000Z",
          sourceCount: 1,
          sourceLabel: "Board",
          searchId: null,
          fitScore: null,
          fitSummary: null,
          url: "https://board.test/jobs/7",
          applyUrl: null,
          description: "Build things.",
          summary: null,
          seniority: null,
          employmentType: null,
          salary: null,
          fit: null,
          sightings: [],
          facts: {},
        }),
      ],
      assessmentDate: "2026-12-14",
    });
    expect(update).toMatchObject({ id: 7, score: 61 });
    expect(update).not.toHaveProperty("closed");
  });

  test("verifyStructuredAtsPosting allows past applicationDeadline / validThrough as closed evidence", async () => {
    let systemPrompt = "";
    const client = {
      chatWithTools: vi.fn((messages: ReadonlyArray<{ role: string; content: string }>) => {
        systemPrompt = messages.find((m) => m.role === "system")?.content ?? "";
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Exact requisition match.",
            needsBrowserVerification: false,
            rejection: {
              category: "closed",
              reason:
                "applicationDeadline 2026-11-30 is strictly before today 2026-12-14.",
            },
          }),
        });
      }),
    };

    const profile = {
      id: "p1",
      currentLocation: "United States",
      currentCity: "Austin",
      currentRegion: "TX",
      currentCountry: "United States",
      citizenshipCountries: ["United States"],
      workEligibility: {
        authorizedCountries: ["United States"],
        requiresSponsorship: false,
      },
      spokenLanguages: [{ id: "en", language: "English", proficiency: "native" }],
    } as unknown as CandidateProfile;

    const result = await verifyStructuredAtsPosting({
      client,
      today: "2026-12-14",
      profile,
      requestedListing: {
        url: "https://boards.greenhouse.io/acme/jobs/123",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/123",
        title: "Staff Engineer",
        company: "Acme",
        location: "Remote",
        storedLocationFacts: {},
      },
      livePosting: {
        provider: "greenhouse",
        requestedUrl: "https://boards.greenhouse.io/acme/jobs/123",
        observedUrl: "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123",
        canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
        applicationUrl: "https://boards.greenhouse.io/acme/jobs/123",
        sourceJobId: "123",
        title: "Staff Engineer",
        company: "Acme",
        location: "Remote",
        locationDetails: ["Remote"],
        jobLocations: ["Remote"],
        metadata: { applicationDeadline: "2026-11-30" },
        workModes: ["remote"],
        employmentType: "Full-time",
        department: null,
        team: null,
        salaryText: null,
        postedAt: "2026-10-01T00:00:00.000Z",
        description: "Build great systems.",
        providerClosed: false,
      },
    });

    expect(systemPrompt).toContain("applicationDeadline");
    expect(systemPrompt).toContain("validThrough");
    expect(result?.searchRejection).toEqual({
      category: "closed",
      reason:
        "applicationDeadline 2026-11-30 is strictly before today 2026-12-14.",
    });
  });

  test("probeEmployerDestinationHtml extracts JSON-LD + header/body text, handles 404/410, generic redirects, vanity ATS redirects, and fails gracefully on 403/Cloudflare", async () => {
    const customUrl = "https://careers.evri.test/jobs/platform-eng-9";
    const vanityUrl = "https://careers.vanity.test/apply/99";
    const ghUrl = "https://boards.greenhouse.io/vanity/jobs/99";
    const ghApi = "https://boards-api.greenhouse.io/v1/boards/vanity/jobs/99";

    const readPage = vi.fn<ReadDiscoveryPostingPage>((url) => {
      if (url === customUrl) {
        return Promise.resolve({
          finalUrl: customUrl,
          html: `<html><head><script type="application/ld+json">${JSON.stringify({
            "@type": "JobPosting",
            title: "Platform Engineer",
            hiringOrganization: { name: "Evri" },
            datePosted: "2026-11-20",
            validThrough: "2027-02-01",
            jobLocationType: "TELECOMMUTE",
            applicantLocationRequirements: { "@type": "Country", name: "United Kingdom" },
            description: "<p>Run cloud infrastructure.</p>",
          })}</script></head><body><main><header><h1>Platform Engineer</h1><p>Occasional travel to Morley, UK required.</p></header><p>Run cloud infrastructure with Terraform.</p></main></body></html>`,
        });
      }
      if (url === vanityUrl) {
        return Promise.resolve({ finalUrl: ghUrl, html: "<html><body>GH</body></html>" });
      }
      if (url === ghApi) {
        return Promise.resolve({
          finalUrl: ghApi,
          html: JSON.stringify({
            id: 99,
            title: "Vanity Engineer",
            company_name: "Vanity",
            location: { name: "Remote" },
            content: "<p>Direct structured ATS description.</p>",
          }),
        });
      }
      if (url === "https://gone.test/jobs/1") {
        return Promise.reject(new DiscoveryPageReadError(410, url));
      }
      if (url === "https://redirect.test/jobs/1") {
        return Promise.resolve({ finalUrl: "https://redirect.test/careers", html: "<html><body>Careers</body></html>" });
      }
      if (url === "https://cf.test/jobs/1") {
        return Promise.resolve({
          finalUrl: url,
          html: '<html><head><title>Security</title></head><body><div id="cf-chl-widget">Please verify</div></body></html>',
        });
      }
      return Promise.reject(new DiscoveryPageReadError(403, url));
    });

    const found = await probeEmployerDestinationHtml(
      { readPage },
      customUrl,
      { expectedTitle: "Platform Engineer" },
    );
    expect(found.status).toBe("found");
    if (found.status === "found") {
      expect(found.posting).toMatchObject({
        title: "Platform Engineer",
        company: "Evri",
        postedAt: "2026-11-20T00:00:00.000Z",
        workModes: ["remote"],
        jobLocations: ["Remote (United Kingdom)"],
        metadata: {
          jobLocationType: "TELECOMMUTE",
          validThrough: "2027-02-01T00:00:00.000Z",
          applicantLocationRequirements: {
            "@type": "Country",
            name: "United Kingdom",
          },
        },
      });
      expect(found.posting.description).toContain("Occasional travel to Morley, UK required.");
    }

    const vanity = await probeEmployerDestinationHtml({ readPage }, vanityUrl);
    expect(vanity.status).toBe("structured_found");
    if (vanity.status === "structured_found") {
      expect(vanity.posting.provider).toBe("greenhouse");
      expect(vanity.posting.title).toBe("Vanity Engineer");
    }

    const gone = await probeEmployerDestinationHtml({ readPage }, "https://gone.test/jobs/1");
    expect(gone).toMatchObject({
      status: "unavailable",
      evidence: {
        provider: "employer_page",
        reason: "http_not_found",
        status: 410,
      },
    });

    const redirected = await probeEmployerDestinationHtml(
      { readPage },
      "https://redirect.test/jobs/1",
      { isGenericUrl: (u) => u.endsWith("/careers") },
    );
    expect(redirected).toMatchObject({
      status: "redirected_generic",
      requestedUrl: "https://redirect.test/jobs/1",
      landedUrl: "https://redirect.test/careers",
    });

    const cf = await probeEmployerDestinationHtml({ readPage }, "https://cf.test/jobs/1");
    expect(cf).toMatchObject({ status: "unverified", reason: "bot_check" });

    const forbidden = await probeEmployerDestinationHtml({ readPage }, "https://waf.test/jobs/1");
    expect(forbidden).toMatchObject({ status: "unverified", reason: "error", httpStatus: 403 });
  });
});
