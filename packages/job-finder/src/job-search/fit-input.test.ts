import { expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
} from "@nestor/contracts";
import { buildListingFitPerson } from "@nestor/browser-agent";
import {
  fitContextFingerprint,
  fitContextInput,
  fitInputFingerprint,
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

test("eligibility and company history judgments use scorer version 21", () => {
  expect(fitContextInput(context).scorerVersion).toBe(21);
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

test("fitInputFingerprint changes when recordedOutcomes or recordedUrls are added to employer history", () => {
  const contextKey = fitContextFingerprint(context);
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
