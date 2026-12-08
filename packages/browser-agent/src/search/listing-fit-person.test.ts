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

test("fit gets the person's citizenship, and no key when none is saved", () => {
  expect(buildListingFitPerson(profile(null))).not.toHaveProperty(
    "citizenshipCountries",
  );
  const person = buildListingFitPerson({
    ...profile(null),
    citizenshipCountries: ["Kosovo"],
  });
  expect(person).toMatchObject({ citizenshipCountries: ["Kosovo"] });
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

test("legacy unlinked proof entries keep fit keys unchanged while explicit provenance reaches fit", () => {
  const legacyProfile = CandidateProfileSchema.parse({
    ...profile(null),
    proofBank: [
      {
        id: "proof_legacy",
        title: "Latency win",
        claim: "Cut query latency by 55%.",
      },
    ],
  });
  const legacyPerson = buildListingFitPerson(legacyProfile);
  expect(legacyPerson.proofBank[0]).not.toHaveProperty("experienceId");
  expect(legacyPerson.proofBank[0]).not.toHaveProperty("employerName");
  expect(legacyPerson.proofBank[0]).not.toHaveProperty("roleTitle");

  const attributedProfile = CandidateProfileSchema.parse({
    ...profile(null),
    proofBank: [
      {
        id: "proof_attributed",
        title: "Latency win",
        claim: "Cut query latency by 55%.",
        experienceId: "exp_harbor",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      },
    ],
  });
  expect(buildListingFitPerson(attributedProfile).proofBank[0]).toMatchObject({
    experienceId: "exp_harbor",
    employerName: "Harbor Data L.L.C",
    roleTitle: "Database Consultant",
  });
});
