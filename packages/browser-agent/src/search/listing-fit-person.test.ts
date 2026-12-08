import { CandidateProfileSchema } from "@nestor/contracts";
import { expect, test } from "vitest";
import { applicationOwnerFacts } from "../apply/application-facts";
import { createApplySystemPrompt } from "../apply/apply-prompts";
import { buildListingFitPerson } from "./listing-fit-person";

const rule =
  "Remote from Kosovo I need no sponsorship for any employer. To work in the UK I would need sponsorship, and I'm open to it.";
const profile = (workAuthorizationInOwnWords: string | null) =>
  CandidateProfileSchema.parse({
    id: "synthetic",
    fullName: "Synthetic Applicant",
    currentCountry: "Kosovo",
    yearsExperience: 8,
    workEligibility: {
      authorizedWorkCountries: ["Kosovo"],
      requiresVisaSponsorship: false,
      workAuthorizationInOwnWords,
    },
    baseResume: {
      id: "synthetic",
      fileName: "synthetic.txt",
      uploadedAt: "2026-11-28T00:00:00Z",
    },
  });

test("fit and application models get the person's own work rule (R10)", () => {
  expect(buildListingFitPerson(profile(rule)).workEligibility).toMatchObject({
    authorizedWorkCountries: ["Kosovo"],
    workAuthorizationInOwnWords: rule,
  });
  const facts = applicationOwnerFacts({
    profile: profile(rule),
    reusableAnswers: [],
  } as never);
  expect(facts.workEligibility).toMatchObject({
    workAuthorizationInOwnWords: rule,
  });
  const applyPrompt = createApplySystemPrompt({
    hands: {} as never,
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "answer_from_profile",
      allowedOrigins: [],
    },
    sources: {} as never,
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: "https://jobs.example.test/apply/1",
    },
    siteLabel: "Example ATS",
  });
  expect(applyPrompt).toContain("workAuthorizationInOwnWords");
  expect(applyPrompt).toContain(
    "explain the actual work/sponsorship arrangement when asked",
  );
});

test("fit gets the person's citizenship and timeZone, and omits each key when absent", () => {
  expect(buildListingFitPerson(profile(null))).not.toHaveProperty(
    "citizenshipCountries",
  );
  expect(buildListingFitPerson(profile(null))).not.toHaveProperty("timeZone");
  const person = buildListingFitPerson({
    ...profile(null),
    citizenshipCountries: ["Kosovo"],
    timeZone: "CET (UTC+1)",
  });
  expect(person).toMatchObject({
    citizenshipCountries: ["Kosovo"],
    timeZone: "CET (UTC+1)",
  });
});

test("an empty rule leaves the fit key as it was, so an upgrade re-scores nothing", () => {
  const person = buildListingFitPerson(profile(null));
  expect(person.workEligibility).not.toHaveProperty(
    "workAuthorizationInOwnWords",
  );
  expect(Object.keys(person.workEligibility)).toEqual([
    "authorizedWorkCountries",
    "requiresVisaSponsorship",
    "willingToRelocate",
    "preferredRelocationRegions",
    "willingToTravel",
    "remoteEligible",
    "noticePeriodDays",
    "availableStartDate",
    "securityClearance",
  ]);
});

test("empty proofBank keeps fit keys stable while populated proofBank carries resolved provenance and project links", () => {
  expect(buildListingFitPerson(profile(null)).proofBank).toEqual([]);

  const legacyProfile = CandidateProfileSchema.parse({
    ...profile(null),
    experiences: [
      {
        id: "exp_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        achievements: ["Cut billing query latency by 55% across SQL servers."],
      },
    ],
    projects: [
      {
        id: "proj_cli",
        name: "LedgerBench",
        role: "Creator",
        summary: "SQLite WAL benchmark suite.",
      },
    ],
    proofBank: [
      {
        id: "proof_legacy",
        title: "Database Consultant",
        claim: "Cut billing query latency by 55% across SQL servers.",
        heroMetric: "55%",
      },
      {
        id: "proof_project",
        title: "CLI benchmark",
        claim: "Published WAL benchmark suite.",
        projectIds: ["proj_cli"],
      },
    ],
  });
  const person = buildListingFitPerson(legacyProfile);
  expect(person.proofBank[0]?.provenance).toMatchObject({
    attribution: "experience",
    source: "inferred",
    experienceId: "exp_harbor",
    employerName: "Harbor Data L.L.C",
    roleTitle: "Database Consultant",
  });
  expect(person.proofBank[1]).toMatchObject({
    projectIds: ["proj_cli"],
    provenance: {
      attribution: "project",
      source: "saved",
      label: "Project: LedgerBench",
    },
  });

  // Changing only a proof's project link changes the serialized fit evidence.
  const withoutProject = buildListingFitPerson({
    ...legacyProfile,
    proofBank: legacyProfile.proofBank.map((entry, idx) =>
      idx === 1 ? { ...entry, projectIds: [] } : entry,
    ),
  });
  expect(JSON.stringify(withoutProject)).not.toBe(JSON.stringify(person));
});
