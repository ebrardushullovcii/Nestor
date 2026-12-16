import { describe, expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  DiscoveryPageReadError,
  type CandidateProfile,
} from "@nestor/contracts";
import type { LLMClient } from "../agent/contracts";
import type { StructuredAtsPosting } from "./ats-public-feed";
import {
  hasStructuredAtsPostingAdapter,
  readStructuredAtsPosting,
} from "./public-board-feed";
import { verifyStructuredAtsPosting } from "./structured-posting-verification";

const syntheticProfile: CandidateProfile = CandidateProfileSchema.parse({
  id: "profile-synthetic-1",
  fullName: "Ada Lovelace",
  headline: "Senior Software Engineer",
  summary: "Distributed systems and TypeScript engineer.",
  currentLocation: "Tirana, Albania",
  currentCity: "Tirana",
  currentRegion: null,
  currentCountry: "Albania",
  citizenshipCountries: ["Albania"],
  email: "ada@example.test",
  phone: "+355-00-000-000",
  yearsExperience: 6,
  skills: ["TypeScript", "Node.js", "PostgreSQL"],
  spokenLanguages: [
    {
      id: "lang-en",
      language: "English",
      proficiency: "fluent",
      interviewPreference: true,
      notes: null,
    },
  ],
  experiences: [],
  education: [],
  certifications: [],
  projects: [],
  links: [],
  workEligibility: {
    authorizedWorkCountries: ["Albania"],
    requiresVisaSponsorship: true,
    willingToRelocate: true,
    preferredRelocationRegions: ["United Kingdom", "Germany"],
    remoteEligible: true,
  },
  baseResume: {
    id: "resume-1",
    fileName: "ada.pdf",
    uploadedAt: "2026-12-01T00:00:00.000Z",
    storagePath: null,
    sha256: null,
    textContent: "Senior Software Engineer",
    textUpdatedAt: "2026-12-01T00:00:00.000Z",
    extractionStatus: "ready",
  },
  updatedAt: "2026-12-01T00:00:00.000Z",
});

describe("readStructuredAtsPosting", () => {
  test("recognizes and reads Greenhouse postings across job URL, gh_jid query, and embed URL with verbatim offices and metadata", async () => {
    expect(
      hasStructuredAtsPostingAdapter(
        "https://job-boards.greenhouse.io/synthetic/jobs/401234",
      ),
    ).toBe(true);
    expect(
      hasStructuredAtsPostingAdapter(
        "https://boards.greenhouse.io/synthetic?gh_jid=401234",
      ),
    ).toBe(true);
    expect(
      hasStructuredAtsPostingAdapter(
        "https://boards.greenhouse.io/embed/job_app?for=synthetic&token=401234",
      ),
    ).toBe(true);
    expect(
      hasStructuredAtsPostingAdapter("https://careers.custom.test/jobs/401234"),
    ).toBe(false);

    const readPage = vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          id: 401234,
          title: "Senior Platform Engineer",
          company_name: "Synthetic Cloud",
          absolute_url:
            "https://job-boards.greenhouse.io/synthetic/jobs/401234",
          location: { name: "Remote - US" },
          offices: [
            {
              name: "San Francisco",
              location: "San Francisco, CA, United States",
            },
            { name: "New York", location: "New York, NY, United States" },
          ],
          departments: [{ name: "Platform Engineering" }],
          requisition_id: "REQ-GH-99",
          application_deadline: "2026-12-31T23:59:59Z",
          metadata: [
            { name: "Hiring Countries", value: ["United States"] },
            { name: "Employment Type", value: "Full-time" },
          ],
          content:
            "&lt;p&gt;Build distributed systems. Candidates must reside in the United States.&lt;/p&gt;",
          updated_at: "2026-12-05T10:00:00Z",
        }),
      }),
    );

    const posting = await readStructuredAtsPosting(
      { readPage },
      "https://boards.greenhouse.io/embed/job_app?for=synthetic&token=401234",
    );
    expect(readPage).toHaveBeenCalledWith(
      "https://boards-api.greenhouse.io/v1/boards/synthetic/jobs/401234",
      expect.any(Object),
    );
    expect(posting).not.toBeNull();
    expect(posting).toMatchObject({
      provider: "greenhouse",
      title: "Senior Platform Engineer",
      company: "Synthetic Cloud",
      sourceJobId: "401234",
      applicationUrl: "https://job-boards.greenhouse.io/synthetic/jobs/401234",
      department: "Platform Engineering",
      providerClosed: false,
    });
    expect(posting?.description).toContain(
      "Candidates must reside in the United States.",
    );
    expect(posting?.locationDetails).toContain(
      "San Francisco, CA, United States",
    );
    expect(posting?.locationDetails).toContain("New York, NY, United States");
    expect(posting?.metadata).toMatchObject({
      offices: [
        { name: "San Francisco", location: "San Francisco, CA, United States" },
        { name: "New York", location: "New York, NY, United States" },
      ],
      customMetadata: {
        "Hiring Countries": ["United States"],
        "Employment Type": "Full-time",
      },
      requisitionId: "REQ-GH-99",
      applicationDeadline: "2026-12-31T23:59:59Z",
      updatedAt: "2026-12-05T10:00:00Z",
    });
  });

  test("reads Ashby posting with postalAddress + secondaryLocations, caches board JSON across jobs, and returns null when unlisted or missing", async () => {
    const readPage = vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          jobs: [
            {
              id: "ashby-job-1",
              title: "Staff Backend Engineer",
              jobUrl: "https://jobs.ashbyhq.com/synthetic/ashby-job-1",
              applyUrl:
                "https://jobs.ashbyhq.com/synthetic/ashby-job-1/application",
              location: "Remote",
              address: {
                postalAddress: {
                  addressLocality: "Austin",
                  addressRegion: "TX",
                  addressCountry: "United States",
                },
              },
              secondaryLocations: [
                {
                  location: "Toronto, Canada",
                  address: {
                    postalAddress: {
                      addressLocality: "Toronto",
                      addressRegion: "ON",
                      addressCountry: "Canada",
                    },
                  },
                },
              ],
              workplaceType: "Remote",
              isRemote: true,
              isListed: true,
              employmentType: "FullTime",
              department: "Engineering",
              team: "Core Infrastructure",
              publishedAt: "2026-12-06T09:00:00.000Z",
              descriptionPlain:
                "Own core backend services. Remote in United States or Canada only.",
            },
            {
              id: "ashby-job-2",
              title: "Frontend Engineer",
              jobUrl: "https://jobs.ashbyhq.com/synthetic/ashby-job-2",
              applyUrl:
                "https://jobs.ashbyhq.com/synthetic/ashby-job-2/application",
              location: "Remote - Global",
              isRemote: true,
              isListed: true,
              descriptionPlain: "Build web interfaces from anywhere.",
            },
            {
              id: "ashby-unlisted",
              title: "Hidden Role",
              jobUrl: "https://jobs.ashbyhq.com/synthetic/ashby-unlisted",
              isListed: false,
              descriptionPlain: "Unlisted posting.",
            },
          ],
        }),
      }),
    );

    const first = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.ashbyhq.com/synthetic/ashby-job-1/application",
    );
    const second = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.ashbyhq.com/synthetic/ashby-job-2",
    );
    const unlisted = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.ashbyhq.com/synthetic/ashby-unlisted",
    );
    const missing = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.ashbyhq.com/synthetic/does-not-exist",
    );

    // All four lookups against the same Ashby board reuse one cached HTTP fetch.
    expect(readPage).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({
      provider: "ashby",
      title: "Staff Backend Engineer",
      department: "Engineering",
      team: "Core Infrastructure",
      applicationUrl:
        "https://jobs.ashbyhq.com/synthetic/ashby-job-1/application",
      providerClosed: false,
    });
    expect(first?.locationDetails.join(" | ")).toContain(
      "Austin, TX, United States",
    );
    expect(first?.locationDetails.join(" | ")).toContain("Toronto, Canada");
    expect(first?.metadata).toMatchObject({
      workplaceType: "Remote",
      isRemote: true,
    });
    expect(second?.title).toBe("Frontend Engineer");
    expect(unlisted).toBeNull();
    expect(missing).toBeNull();
  });

  test("reads Lever US and EU single-posting JSON including allLocations, expanded country, lists, and additionalPlain", async () => {
    const readPage = vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          id: "lever-eu-99",
          text: "Principal TypeScript Engineer",
          hostedUrl: "https://jobs.eu.lever.co/synthetic/lever-eu-99",
          applyUrl: "https://jobs.eu.lever.co/synthetic/lever-eu-99/apply",
          workplaceType: "remote",
          country: "DE",
          categories: {
            location: "Berlin, Germany",
            allLocations: ["Berlin, Germany", "Munich, Germany"],
            commitment: "Full-time",
            department: "Engineering",
            team: "API",
          },
          openingPlain: "Join our European engineering hub.",
          descriptionPlain: "Build distributed APIs in TypeScript.",
          lists: [
            {
              text: "Requirements",
              content:
                "<li>5+ years TypeScript</li><li>EU work permit required</li>",
            },
          ],
          additionalPlain:
            "Candidates must be legally authorized to work in Germany.",
          createdAt: Date.parse("2026-12-07T08:00:00.000Z"),
        }),
      }),
    );

    const posting = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.eu.lever.co/synthetic/lever-eu-99/apply",
    );
    expect(readPage).toHaveBeenCalledWith(
      "https://api.eu.lever.co/v0/postings/synthetic/lever-eu-99",
      expect.any(Object),
    );
    expect(posting).toMatchObject({
      provider: "lever",
      title: "Principal TypeScript Engineer",
      department: "Engineering",
      team: "API",
      applicationUrl: "https://jobs.eu.lever.co/synthetic/lever-eu-99/apply",
      providerClosed: false,
    });
    expect(posting?.locationDetails).toContain("Berlin, Germany");
    expect(posting?.locationDetails).toContain("Munich, Germany");
    expect(posting?.description).toContain("EU work permit required");
    expect(posting?.description).toContain(
      "Candidates must be legally authorized to work in Germany.",
    );

    // When categories.location omits the country name (e.g. "Remote"), country code expands via Intl.DisplayNames.
    const remoteUs = await readStructuredAtsPosting(
      {
        readPage: (url) =>
          Promise.resolve({
            finalUrl: url,
            html: JSON.stringify({
              id: "lever-us-100",
              text: "Staff Engineer",
              hostedUrl: "https://jobs.lever.co/synthetic/lever-us-100",
              country: "US",
              categories: { location: "Remote" },
              descriptionPlain: "Remote role within the United States.",
            }),
          }),
      },
      "https://jobs.lever.co/synthetic/lever-us-100",
    );
    expect(remoteUs?.locationDetails).toContain("United States (US)");
  });

  test("reads Workable (/apply suffix & closed state) and Workday (additionalLocations & country.descriptor)", async () => {
    const readPage = vi.fn((url: string) => {
      if (url.includes("apply.workable.com")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            title: "Backend Engineer",
            state: "closed",
            workplace: "remote",
            remote: true,
            locations: [{ city: "London", country: "United Kingdom" }],
            description: "<p>Build services.</p>",
            requirements: "<p>UK work authorization.</p>",
          }),
        });
      }
      return Promise.resolve({
        finalUrl: url,
        html: JSON.stringify({
          jobPostingInfo: {
            title: "Cloud Architect",
            jobReqId: "REQ-77",
            jobDescription: "<p>Design cloud platforms.</p>",
            location: "Dublin, Ireland",
            additionalLocations: ["Amsterdam, Netherlands"],
            country: { descriptor: "Ireland" },
            remoteType: "Hybrid",
            canApply: false,
            posted: true,
            startDate: "2026-12-01",
          },
          hiringOrganization: { name: "Synthetic Corp" },
        }),
      });
    });

    const workable = await readStructuredAtsPosting(
      { readPage },
      "https://apply.workable.com/synthetic/j/ABC123/apply",
    );
    expect(workable).toMatchObject({
      provider: "workable",
      providerClosed: true,
      sourceJobId: "ABC123",
    });
    expect(workable?.locationDetails.join(" | ")).toContain("United Kingdom");

    const workday = await readStructuredAtsPosting(
      { readPage },
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Dublin/Cloud-Architect_REQ-77",
    );
    expect(workday).toMatchObject({
      provider: "workday",
      providerClosed: true,
      company: "Synthetic Corp",
      sourceJobId: "REQ-77",
    });
    expect(workday?.locationDetails).toContain("Amsterdam, Netherlands");
    expect(workday?.locationDetails).toContain("Ireland");
  });

  test("returns null cleanly on 404, 500, HTML/non-JSON responses, empty payloads, and unsupported hosts", async () => {
    await expect(
      readStructuredAtsPosting(
        {
          readPage: () =>
            Promise.reject(
              new DiscoveryPageReadError(
                404,
                "https://boards-api.greenhouse.io/v1/boards/synthetic/jobs/404",
              ),
            ),
        },
        "https://job-boards.greenhouse.io/synthetic/jobs/404",
      ),
    ).resolves.toBeNull();

    await expect(
      readStructuredAtsPosting(
        {
          readPage: () =>
            Promise.reject(
              new DiscoveryPageReadError(
                500,
                "https://api.lever.co/v0/postings/synthetic/500",
              ),
            ),
        },
        "https://jobs.lever.co/synthetic/500",
      ),
    ).resolves.toBeNull();

    await expect(
      readStructuredAtsPosting(
        {
          readPage: () =>
            Promise.resolve({
              finalUrl: "https://job-boards.greenhouse.io/synthetic/jobs/html",
              html: "<!doctype html><html><body>Just a challenge page</body></html>",
            }),
        },
        "https://job-boards.greenhouse.io/synthetic/jobs/html",
      ),
    ).resolves.toBeNull();

    const unusedRead = vi.fn();
    await expect(
      readStructuredAtsPosting(
        { readPage: unusedRead },
        "https://careers.unsupported.test/jobs/1",
      ),
    ).resolves.toBeNull();
    expect(unusedRead).not.toHaveBeenCalled();

    await expect(
      readStructuredAtsPosting(
        {
          readPage: () =>
            Promise.resolve({
              finalUrl: "https://job-boards.greenhouse.io/synthetic/jobs/empty",
              html: JSON.stringify({ id: 1, title: "No description role" }),
            }),
        },
        "https://job-boards.greenhouse.io/synthetic/jobs/empty",
      ),
    ).resolves.toBeNull();

    // Footer-only Lever (additionalPlain without opening/description/lists) and benefits-only Workable fall back to browser.
    await expect(
      readStructuredAtsPosting(
        {
          readPage: (url) =>
            Promise.resolve({
              finalUrl: url,
              html: JSON.stringify({
                id: "footer-only",
                text: "Engineer",
                hostedUrl: "https://jobs.lever.co/synthetic/footer-only",
                additionalPlain: "We are an equal opportunity employer.",
              }),
            }),
        },
        "https://jobs.lever.co/synthetic/footer-only",
      ),
    ).resolves.toBeNull();

    await expect(
      readStructuredAtsPosting(
        {
          readPage: (url) =>
            Promise.resolve({
              finalUrl: url,
              html: JSON.stringify({
                title: "Engineer",
                state: "published",
                benefits: "<p>Health insurance and PTO.</p>",
              }),
            }),
        },
        "https://apply.workable.com/synthetic/j/BENONLY",
      ),
    ).resolves.toBeNull();
  });

  test("cancelling the last Ashby waiter evicts the aborted in-flight fetch so the next caller succeeds cleanly", async () => {
    let calls = 0;
    const readPage = vi.fn(
      (url: string, options?: { signal?: AbortSignal }) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<{ finalUrl: string; html: string }>(
            (_resolve, reject) => {
              options?.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            },
          );
        }
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            jobs: [
              {
                id: "ashby-retry-1",
                title: "Recovered Engineer",
                jobUrl: "https://jobs.ashbyhq.com/canceltest/ashby-retry-1",
                location: "Remote",
                isListed: true,
                descriptionPlain: "Full posting body after clean retry.",
              },
            ],
          }),
        });
      },
    );

    const controller1 = new AbortController();
    const firstPromise = readStructuredAtsPosting(
      { readPage, signal: controller1.signal },
      "https://jobs.ashbyhq.com/canceltest/ashby-retry-1",
    );
    controller1.abort();
    await expect(firstPromise).rejects.toThrow();

    const second = await readStructuredAtsPosting(
      { readPage },
      "https://jobs.ashbyhq.com/canceltest/ashby-retry-1",
    );
    expect(calls).toBe(2);
    expect(second?.title).toBe("Recovered Engineer");
  });
});

describe("verifyStructuredAtsPosting", () => {
  const baseLivePosting: StructuredAtsPosting = {
    provider: "ashby",
    observedUrl: "https://api.ashbyhq.com/posting-api/job-board/synthetic",
    requestedUrl: "https://jobs.ashbyhq.com/synthetic/ashby-1",
    canonicalUrl: "https://jobs.ashbyhq.com/synthetic/ashby-1",
    applicationUrl: "https://jobs.ashbyhq.com/synthetic/ashby-1/application",
    sourceJobId: "ashby-1",
    title: "Senior TypeScript Engineer",
    company: "Synthetic Labs",
    location:
      "Remote; Austin, TX, United States; Toronto, Canada (Toronto, ON, Canada)",
    locationDetails: [
      "Remote",
      "Austin, TX, United States",
      "Toronto, Canada (Toronto, ON, Canada)",
    ],
    metadata: {
      offices: [{ name: "Austin HQ", location: "Austin, TX, United States" }],
      workplaceType: "Remote",
      isRemote: true,
      customMetadata: { "Work Authorization": "US or Canada required" },
    },
    workModes: ["remote"],
    employmentType: "Full-time",
    department: "Engineering",
    team: "Platform",
    salaryText: null,
    postedAt: "2026-12-06",
    description:
      "Design distributed TypeScript services. Candidates must reside in the US or Canada.",
    providerClosed: false,
  };

  const baseRequestedListing = {
    url: baseLivePosting.requestedUrl,
    applyUrl: baseLivePosting.applicationUrl,
    title: baseLivePosting.title,
    company: baseLivePosting.company ?? "Synthetic Labs",
    location: "Remote",
    storedLocationFacts: { location: "Remote" },
  };

  test("surfaces structured locationDetails/offices/metadata verbatim and settles region-ineligible roles in one cached turn", async () => {
    const calls: Array<{
      messages: Parameters<LLMClient["chatWithTools"]>[0];
      options: Parameters<LLMClient["chatWithTools"]>[2];
    }> = [];
    const client: LLMClient = {
      chatWithTools: (messages, _tools, options) => {
        calls.push({ messages, options });
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Exact posting ID and title match.",
            needsBrowserVerification: false,
            location: "Remote - US & Canada",
            employerPageLocation: {
              quote: "Candidates must reside in the US or Canada.",
              eligibilityNote: "This job requires current US or Canadian residence.",
              location: "US or Canada",
            },
            rejection: {
              category: "place",
              reason:
                "Live Ashby metadata and body restrict hiring to US or Canada residents; candidate lives in Albania.",
            },
          }),
        });
      },
    };

    const usageStages: string[] = [];
    const result = await verifyStructuredAtsPosting({
      client: {
        chatWithTools: async (messages, tools, options) => {
          const reply = await client.chatWithTools(messages, tools, options);
          return {
            ...reply,
            usage: {
              inputTokens: 100,
              cachedInputTokens: 0,
              outputTokens: 20,
              reasoningTokens: 0,
            },
          };
        },
      },
      onUsage: (_usage, stage) => {
        usageStages.push(stage);
      },
      conversationKey: "structured-vetting:profile-synthetic-1",
      today: "2026-12-08",
      profile: { ...syntheticProfile, timeZone: "Europe/Tirane" },
      requestedListing: baseRequestedListing,
      livePosting: baseLivePosting,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.reasoningTask).toBe("listing_read");
    expect(usageStages).toEqual(["listing_read"]);
    expect(calls[0]?.options?.stableSystem).toContain("employerPageLocation");
    expect(calls[0]?.options?.jsonSchema).toMatchObject({
      schema: { properties: { employerPageLocation: { required: ["quote"] } } },
    });
    expect(result?.employerPageLocation).toEqual({
      quote: "Candidates must reside in the US or Canada.",
      eligibilityNote: "This job requires current US or Canadian residence.",
      location: "US or Canada",
      pageUrl: baseLivePosting.observedUrl,
    });
    expect(calls[0]?.options?.oneShot).toBe(true);
    expect(calls[0]?.options?.stableSystem).toBeTruthy();
    expect(calls[0]?.options?.stableLead).toBeTruthy();

    const userJson = String(calls[0]?.messages[1]?.content ?? "");
    expect(JSON.parse(userJson)).toMatchObject({
      person: { timeZone: "Europe/Tirane" },
    });
    expect(calls[0]?.options?.stableLead).toContain(
      '"timeZone":"Europe/Tirane"',
    );
    expect(userJson).toContain("Austin, TX, United States");
    expect(userJson).toContain("Toronto, Canada (Toronto, ON, Canada)");
    expect(userJson).toContain("Austin HQ");
    expect(userJson).toContain("US or Canada required");

    expect(result).not.toBeNull();
    expect(result?.searchRejection).toEqual({
      category: "place",
      reason:
        "Live Ashby metadata and body restrict hiring to US or Canada residents; candidate lives in Albania.",
    });
    expect(result?.postedAt).toBe("2026-12-06T00:00:00.000Z");
    expect(result?.listingDetailFetch?.outcome).toBe("enriched");
  });

  // Overnight: Stage 3A stopped some selected remote roles on work-auth
  // grounds that Apply would have asked about once under the same setting.
  test("tells the verifier that ask_once and always_apply selections keep a place or language conflict for Apply, while skip still rejects", async () => {
    const seen: Array<{ system: string; user: string }> = [];
    const client: LLMClient = {
      chatWithTools: (messages, _tools, options) => {
        seen.push({
          system: String(options?.stableSystem ?? ""),
          user: String(messages[1]?.content ?? ""),
        });
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Exact posting ID and title match.",
            needsBrowserVerification: false,
            employerPageLocation: {
              quote: "Candidates must reside in the US or Canada.",
            },
            rejection: null,
          }),
        });
      },
    };
    for (const eligibilityConflictPolicy of [
      "ask_once",
      "always_apply",
      "skip",
    ] as const) {
      await verifyStructuredAtsPosting({
        client,
        profile: syntheticProfile,
        eligibilityConflictPolicy,
        requestedListing: baseRequestedListing,
        livePosting: baseLivePosting,
      });
    }
    for (const call of seen) {
      const data = JSON.parse(call.user) as {
        person: { candidateEligibility: unknown };
        requestedListing: { eligibilityConflictPolicy: string };
      };
      expect(data.person.candidateEligibility).toMatchObject({
        residence: { country: syntheticProfile.currentCountry },
        ...syntheticProfile.workEligibility,
        eligibilityConflictBehavior: data.requestedListing.eligibilityConflictPolicy,
      });
    }
    const [askOnce, alwaysApply, skip] = seen;
    for (const call of [askOnce, alwaysApply, skip]) {
      expect(call?.system).toContain(
        "UNLESS requestedListing.eligibilityConflictPolicy is 'always_apply' or 'ask_once' (the person explicitly selected this job and Apply settles the conflict on the form with their real, accurate details, asking them once first under 'ask_once'",
      );
      expect(call?.system).toContain(
        "set exclusionKind='language' — UNLESS requestedListing.eligibilityConflictPolicy is 'always_apply' or 'ask_once'",
      );
      // Closed, waitlist, duplicate and cooldown verdicts stay for every policy.
      expect(call?.system).toContain("set exclusionKind='cooldown'");
    }
    // The system prompt is shared and cached; the policy rides in the facts.
    expect(askOnce?.system).toBe(skip?.system);
    expect(askOnce?.user).toContain('"eligibilityConflictPolicy":"ask_once"');
    expect(alwaysApply?.user).toContain(
      '"eligibilityConflictPolicy":"always_apply"',
    );
    expect(skip?.user).toContain('"eligibilityConflictPolicy":"skip"');
    // Relocation regions reach the verifier with the rest of the eligibility facts.
    expect(askOnce?.user).toContain(
      '"preferredRelocationRegions":["United Kingdom","Germany"]',
    );
  });

  test("returns null cleanly to trigger browser fallback on needsBrowserVerification, unreadable, or malformed JSON", async () => {
    const runWithReply = (replyContent: string) =>
      verifyStructuredAtsPosting({
        client: {
          chatWithTools: () => Promise.resolve({ content: replyContent }),
        },
        profile: syntheticProfile,
        requestedListing: baseRequestedListing,
        livePosting: baseLivePosting,
      });

    await expect(
      runWithReply(
        JSON.stringify({
          same: true,
          sameReason: "Needs form check.",
          needsBrowserVerification: true,
          rejection: null,
        }),
      ),
    ).resolves.toBeNull();

    await expect(
      runWithReply(
        JSON.stringify({
          same: true,
          sameReason: "Incomplete payload.",
          needsBrowserVerification: false,
          rejection: {
            category: "unreadable",
            reason: "Could not verify live requirements.",
          },
        }),
      ),
    ).resolves.toBeNull();

    await expect(runWithReply("not valid json")).resolves.toBeNull();

    // Omitting required needsBrowserVerification/rejection fields fails validation and falls back instead of defaulting open.
    await expect(
      runWithReply(
        JSON.stringify({
          same: true,
          sameReason: "Missing required fields.",
        }),
      ),
    ).resolves.toBeNull();

    // Explicit browser fallback or unreadable rejection takes precedence even when same is false.
    await expect(
      runWithReply(
        JSON.stringify({
          same: false,
          sameReason: "Ambiguous posting identity.",
          needsBrowserVerification: true,
          rejection: null,
        }),
      ),
    ).resolves.toBeNull();

    await expect(
      runWithReply(
        JSON.stringify({
          same: false,
          sameReason: "Unreadable posting.",
          needsBrowserVerification: false,
          rejection: { category: "unreadable", reason: "Payload truncated." },
        }),
      ),
    ).resolves.toBeNull();
  });
});
