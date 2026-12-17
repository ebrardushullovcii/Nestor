import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
} from "@nestor/contracts";
import { buildListingFitPerson } from "@nestor/browser-agent";
import { openJobStore } from "@nestor/db/job-store";
import {
  fitContextFingerprint,
  fitContextFingerprints,
  fitContextInput,
  fitInputFingerprint,
  hasExpiredPostingDeadline,
  LISTING_FIT_SCORER_VERSION,
} from "./fit-input";
import { JobDetailSchema } from "@nestor/contracts";
import type { JobSearchContext } from "./types";

const profile = CandidateProfileSchema.parse({
  id: "synthetic",
  fullName: "Synthetic Applicant",
  email: "synthetic@example.test",
  headline: "Analyst",
  summary: null,
  currentLocation: "Germany",
  yearsExperience: 2,
  skills: ["SQL"],
  baseResume: {
    id: "synthetic",
    fileName: "synthetic.txt",
    uploadedAt: "2026-11-06T00:00:00Z",
    textContent:
      "Synthetic resume: certified analyst with a reporting portfolio.",
  },
  certifications: [
    {
      id: "cert",
      name: "Analytics Certificate",
      issuer: "Synthetic Institute",
    },
    { id: "draft-cert", name: "Unconfirmed Licence", isDraft: true },
  ],
  experiences: [
    { id: "draft-role", title: "Unconfirmed Director", isDraft: true },
  ],
});
const context: JobSearchContext = {
  profile,
  searchPreferences: JobSearchPreferencesSchema.parse({
    targetRoles: ["Data Analyst"],
    locations: ["Germany"],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  }),
  sources: [],
  sourceInstructionArtifacts: [],
};

test("location reasoning changes only the scoring suffix, even with dated answers", () => {
  const { person, goals } = fitContextInput(context);
  const prefix = createHash("sha256")
    .update(JSON.stringify({ person, goals }))
    .digest("hex");
  const dated = fitContextFingerprints({
    ...context,
    savedAnswers: [{ question: "US permit?", answer: "Yes", savedAt: 1234 }],
  });
  expect(LISTING_FIT_SCORER_VERSION).toBe(28);
  expect(fitContextFingerprint({
    ...context,
    eligibilityConflictBehavior: "always_apply",
  })).toBe(fitContextFingerprint(context));
  expect(dated.scoringFingerprint).toBe(`${prefix}:${LISTING_FIT_SCORER_VERSION}`);
  expect(dated.fingerprint).not.toBe(fitContextFingerprint(context));
});

test("profile timeZone invalidates fit context when added or changed, and stays absent when null", () => {
  expect(fitContextInput(context).person).not.toHaveProperty("timeZone");
  const withTimeZone = {
    ...context,
    profile: { ...profile, timeZone: "CET (UTC+1)" },
  };
  expect(fitContextInput(withTimeZone).person).toMatchObject({
    timeZone: "CET (UTC+1)",
  });
  expect(fitContextFingerprint(withTimeZone)).not.toBe(
    fitContextFingerprint(context),
  );
  expect(
    fitContextFingerprint({
      ...context,
      profile: { ...profile, timeZone: "UTC+0" },
    }),
  ).not.toBe(fitContextFingerprint(withTimeZone));
});

test.each([21, 23, 24, 25, 26, 27])("v%i keeps cached fits on upgrade", (version) => {
  const withTimeZone: JobSearchContext = {
    ...context,
    profile: { ...profile, timeZone: "CET (UTC+1)" },
  };
  const current = fitContextFingerprints(withTimeZone);
  const previous =
    version === 21
      ? current.legacyContext.find((entry) =>
          entry.scoringFingerprint.endsWith(":21"),
        )
      : {
          fingerprint: createHash("sha256")
            .update(
              JSON.stringify({
                ...fitContextInput(withTimeZone),
                scorerVersion: version,
              }),
            )
            .digest("hex"),
          scoringFingerprint: current.scoringFingerprint.replace(
            /:\d+$/u,
            `:${version}`,
          ),
        };
  expect(previous).toBeDefined();

  const store = openJobStore(":memory:");
  try {
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3].map((n) => ({
        title: `Synthetic Role ${n}`,
        company: `Synthetic Co ${n}`,
        location: "Remote",
        workModes: ["remote"],
        url: `https://board.example.test/jobs/${n}`,
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: String(n),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `Complete duties for role ${n}.`,
      })),
    });
    const [foundId, shortlistedId, hiddenId] = saved.added as [
      number,
      number,
      number,
    ];
    store.syncFitContext(previous!.fingerprint, previous!.scoringFingerprint);
    store.setFit([
      {
        id: foundId,
        score: 60,
        summary: "Cached found",
        reasons: [],
        gaps: [],
      },
      {
        id: shortlistedId,
        score: 70,
        summary: "Cached shortlisted",
        reasons: [],
        gaps: [],
      },
      {
        id: hiddenId,
        score: 30,
        summary: "Cached hidden",
        reasons: [],
        gaps: [],
      },
    ]);
    store.setStage([shortlistedId], "shortlisted");
    store.moveJobs({ selection: { ids: [hiddenId] }, to: "hidden" });

    // Upgrade to current: must take the scorer-bump path (shortlisted locked at 0, found/hidden stay 0).
    expect(
      store.syncFitContext(
        current.fingerprint,
        current.scoringFingerprint,
        current.legacyContext,
      ),
    ).toBe(true);
    const staleOf = (id: number) =>
      (
        store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
          fit_stale: number;
        }
      ).fit_stale;
    expect(staleOf(shortlistedId)).toBe(0);
    expect(staleOf(foundId)).toBe(0);
    expect(staleOf(hiddenId)).toBe(0);

    // A real subsequent timeZone edit must still take the profile-edit path (found/hidden -> 4).
    const editedTz = fitContextFingerprints({
      ...withTimeZone,
      profile: { ...withTimeZone.profile, timeZone: "UTC+0" },
    });
    expect(
      store.syncFitContext(
        editedTz.fingerprint,
        editedTz.scoringFingerprint,
        editedTz.legacyContext,
      ),
    ).toBe(true);
    expect(staleOf(foundId)).toBe(4);
    expect(staleOf(hiddenId)).toBe(4);
  } finally {
    store.close();
  }
});

test("limited permission fingerprints change with permission facts, not the calendar date", () => {
  const limited = {
    ...context,
    profile: {
      ...profile,
      workEligibility: {
        ...profile.workEligibility,
        limitedWorkPermissions: [
          {
            country: "Germany",
            conditions: "Student work, 20 hours per week",
            requiresFutureSponsorship: false,
          },
        ],
      },
    },
  };
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-11-06T10:00:00Z"));
    const before = fitContextFingerprint(limited);
    vi.setSystemTime(new Date("2026-11-07T10:00:00Z"));
    expect(fitContextFingerprint(limited)).toBe(before);
    expect(
      fitContextFingerprint({
        ...limited,
        profile: {
          ...limited.profile,
          workEligibility: {
            ...limited.profile.workEligibility,
            limitedWorkPermissions: [],
          },
        },
      }),
    ).not.toBe(before);
  } finally {
    vi.useRealTimers();
  }
});

test("partial parsed facts retain resume/certification evidence and exclude unconfirmed drafts", () => {
  const evidence = buildListingFitPerson(profile);
  expect(evidence.resume).toContain("reporting portfolio");
  expect(evidence.certifications.map((entry) => entry.name)).toEqual([
    "Analytics Certificate",
  ]);
  expect(evidence.experiences).toEqual([]);
  expect(JSON.stringify(evidence)).not.toContain(profile.email);
});

test("changed resume or certificate rejudges fit even when skills were parsed; contact edits do not", () => {
  const before = fitContextFingerprint(context);
  expect(
    fitContextFingerprint({
      ...context,
      profile: { ...profile, email: "changed@example.test" },
    }),
  ).toBe(before);
  expect(
    fitContextFingerprint({
      ...context,
      profile: {
        ...profile,
        baseResume: {
          ...profile.baseResume,
          textContent: "Synthetic changed evidence",
        },
      },
    }),
  ).not.toBe(before);
  expect(
    fitContextFingerprint({
      ...context,
      profile: { ...profile, certifications: [] },
    }),
  ).not.toBe(before);
});

test("saved eligibility answers are fit facts: changing one judges saved jobs again", () => {
  const authorized = {
    ...context,
    savedAnswers: [
      {
        question: "Are you legally authorized to work in the United States?",
        answer: "Yes",
      },
    ],
  };
  expect(fitContextFingerprint(authorized)).not.toBe(
    fitContextFingerprint(context),
  );
  expect(fitContextFingerprint(authorized)).not.toBe(
    fitContextFingerprint({
      ...authorized,
      savedAnswers: [{ ...authorized.savedAnswers[0]!, answer: "No" }],
    }),
  );
});

function sampleListing() {
  const job = JobDetailSchema.parse({
    id: 1,
    stage: "found",
    stageNote: null,
    stageChangedAt: "2026-12-01T00:00:00Z",
    title: "Senior Engineer",
    company: "Camunda",
    location: "Remote",
    workModes: ["remote"],
    url: "https://board.test/camunda/1",
    applyUrl: null,
    description: "Build distributed workflows.",
    foundAt: "2026-12-01T00:00:00Z",
    seenAt: "2026-12-01T00:00:00Z",
    sourceLabel: "Board",
    sourceCount: 1,
    postedAt: null,
    searchId: null,
    fitScore: null,
    fitSummary: null,
    salaryText: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
    summary: null,
  });
  return job;
}

test("Fit sees newly published date labels without invalidating scores for a new observation time", () => {
  const job = sampleListing();
  const key = fitContextFingerprint(context);
  const fingerprint = (text: string, observedAt: string) =>
    fitInputFingerprint(key, {
      ...job,
      facts: {
        ...job.facts,
        postingDateEvidence: { card: { text, observedAt } },
      },
    });
  const seen = "2026-12-05T15:00:00.000Z";
  const first = fingerprint("One month ago", seen);
  expect(first).not.toBe(fitInputFingerprint(key, job));
  expect(fingerprint("One month ago", "2026-12-05T16:00:00.000Z")).toBe(first);
  expect(fingerprint("Reposted today", seen)).not.toBe(first);
});

test("fitInputFingerprint changes when recordedOutcomes or recordedUrls are added to employer history", () => {
  const contextKey = fitContextFingerprint(context);
  const job = sampleListing();
  const base = fitInputFingerprint(contextKey, job, {
    priorSends: [],
    priorStops: [],
  });
  const withOutcome = fitInputFingerprint(contextKey, job, {
    priorSends: [],
    priorStops: [],
    recordedOutcomes: [
      {
        company: "Camunda Services GmbH",
        title: "Forward Deployed Engineer",
        url: "https://board.test/camunda/2",
        applyUrl: null,
        recordedUrls: ["https://jobs.ashby.test/camunda/2186512a/application"],
        state: "failed",
        updatedAt: "2026-12-01T10:00:00.000Z",
        reason: "2 applications per 30 days limit.",
      },
    ],
  });
  expect(withOutcome).not.toBe(base);
});

test("fitInputFingerprint tracks availability, redirect, active-feed absence and sourcePostingDates without churning on volatile timestamps", () => {
  const contextKey = fitContextFingerprint(context);
  const job = sampleListing();
  const base = fitInputFingerprint(contextKey, job);

  // Active-feed presence does not change the fingerprint; flipping to absent does.
  const presentRead = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      activeFeedEvidence: {
        sourceId: "src-1",
        sourceLabel: "Employer ATS",
        lastSeenAt: "2026-12-10T10:00:00.000Z",
        lastCompleteReadAt: "2026-12-10T10:00:00.000Z",
        absentFromLatestCompleteRead: false,
      },
    },
  });
  expect(presentRead).toBe(base);

  const absentRead1 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      activeFeedEvidence: {
        sourceId: "src-1",
        sourceLabel: "Employer ATS",
        lastSeenAt: "2026-12-10T10:00:00.000Z",
        lastCompleteReadAt: "2026-12-11T10:00:00.000Z",
        absentFromLatestCompleteRead: true,
      },
    },
  });
  const absentRead2 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      activeFeedEvidence: {
        sourceId: "src-1",
        sourceLabel: "Employer ATS",
        lastSeenAt: "2026-12-10T10:00:00.000Z",
        lastCompleteReadAt: "2026-12-12T10:00:00.000Z",
        absentFromLatestCompleteRead: true,
      },
    },
  });
  expect(absentRead1).not.toBe(base);
  expect(absentRead2).toBe(absentRead1);

  // ATS unavailability 404 changes the fingerprint; re-observing with a newer timestamp does not.
  const notFound1 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      atsAvailabilityEvidence: {
        provider: "employer_page",
        requestedUrl: "https://employer.test/jobs/1",
        observedUrl: "https://employer.test/jobs/1",
        observedAt: "2026-12-10T10:00:00.000Z",
        reason: "http_not_found",
        status: 404,
        detail: "HTTP 404",
      },
    },
  });
  const notFound2 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      atsAvailabilityEvidence: {
        provider: "employer_page",
        requestedUrl: "https://employer.test/jobs/1",
        observedUrl: "https://employer.test/jobs/1",
        observedAt: "2026-12-11T12:00:00.000Z",
        reason: "http_not_found",
        status: 404,
        detail: "HTTP 404",
      },
    },
  });
  expect(notFound1).not.toBe(base);
  expect(notFound2).toBe(notFound1);

  // Generic redirect changes the fingerprint; volatile observedAt does not.
  const redirect1 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      applyLinkRedirectEvidence: {
        requestedUrl: "https://employer.test/jobs/1",
        landedUrl: "https://employer.test/careers",
        observedAt: "2026-12-10T10:00:00.000Z",
        differentHost: false,
        genericOrNonPosting: true,
      },
    },
  });
  const redirect2 = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      applyLinkRedirectEvidence: {
        requestedUrl: "https://employer.test/jobs/1",
        landedUrl: "https://employer.test/careers",
        observedAt: "2026-12-11T12:00:00.000Z",
        differentHost: false,
        genericOrNonPosting: true,
      },
    },
  });
  expect(redirect1).not.toBe(base);
  expect(redirect2).toBe(redirect1);

  // Authoritative employer sourcePostingDates changes the fingerprint.
  const withDates = fitInputFingerprint(contextKey, {
    ...job,
    facts: {
      ...job.facts,
      sourcePostingDates: [
        {
          sourceKind: "employer_ats",
          sourceId: "src-1",
          sourceLabel: "Employer ATS",
          url: "https://employer.test/jobs/1",
          postedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
  });
  expect(withDates).not.toBe(base);
});

test("fitInputFingerprint flips only once an explicit posting deadline falls strictly before assessmentDate", () => {
  const contextKey = fitContextFingerprint(context);
  const jobWithDeadline = JobDetailSchema.parse({
    ...sampleListing(),
    id: 42,
    url: "https://boards.greenhouse.io/deadline/jobs/42",
    facts: {
      employerPosting: {
        pageUrl: "https://boards.greenhouse.io/deadline/jobs/42",
        title: "Senior Engineer",
        jobLocations: ["Remote"],
        metadata: { validThrough: "2026-12-12" },
      },
    },
    sightings: [],
  });

  // Open on Dec 10 and still open on Dec 12: no day-to-day churn.
  expect(hasExpiredPostingDeadline(jobWithDeadline, "2026-12-10")).toBe(false);
  expect(hasExpiredPostingDeadline(jobWithDeadline, "2026-12-12")).toBe(false);
  const fpDec10 = fitInputFingerprint(
    contextKey,
    jobWithDeadline,
    undefined,
    "2026-12-10",
  );
  const fpDec12 = fitInputFingerprint(
    contextKey,
    jobWithDeadline,
    undefined,
    "2026-12-12",
  );
  expect(fpDec12).toBe(fpDec10);

  // Strictly past validThrough on Dec 13: fingerprint flips so cached fit is not reused.
  expect(hasExpiredPostingDeadline(jobWithDeadline, "2026-12-13")).toBe(true);
  const fpDec13 = fitInputFingerprint(
    contextKey,
    jobWithDeadline,
    undefined,
    "2026-12-13",
  );
  expect(fpDec13).not.toBe(fpDec10);
});
