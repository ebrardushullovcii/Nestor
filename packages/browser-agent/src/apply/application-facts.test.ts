import { CandidateProfileSchema } from "@nestor/contracts";
import { expect, test } from "vitest";
import meanings from "../../../../apps/desktop/test-fixtures/job-finder/apply-replays/saved-question-meanings.json";
import {
  applicationFacts,
  applicationJobFacts,
  applicationOwnerFacts,
  applicationSavedAnswers,
  extractResumeSkillsFromText,
  relevantSavedAnswers,
  savedAnswerForQuestion,
  serializeApplicationData,
  storedFacts,
} from "./application-facts";
import { phoneLocalNumber } from "./phone-answer";
import type { ApplyAnswerSources, ApplyFormControl } from "./types";

test("saved-answer model context keeps every confirmed answer and brings exact visible questions first", () => {
  const answers = Array.from({ length: 200 }, (_, index) => ({
    id: `saved_${index}`,
    kind: "other" as const,
    label: `Question ${index}`,
    question: `Question ${index}`,
    answer: "A recorded answer. ".repeat(30),
    roleFamilies: [],
    proofEntryIds: [],
  }));
  const selected = relevantSavedAnswers(
    [...answers, { ...answers[0], id: "unconfirmed", needsConfirmation: true }],
    ["Question 199"],
  );
  expect(selected[0]?.id).toBe("saved_199");
  expect(selected).toHaveLength(answers.length + 1);
  expect(selected.some((answer) => answer.id === "unconfirmed")).toBe(true);
});

test.each(meanings.cases)(
  "current-form saved-meaning replay: $asked",
  (entry) => {
    const target = {
      ...control,
      ref: "target",
      label: entry.asked,
      groupLabel: "Application questions",
    };
    const saved = {
      id: "person-answer",
      kind: "other" as const,
      label: entry.saved,
      question: entry.saved,
      answer: entry.answer,
      roleFamilies: [],
      proofEntryIds: [],
    };
    expect(savedAnswerForQuestion(target, [saved], [target])?.id ?? null).toBe(
      entry.matches ? saved.id : null,
    );
  },
);

test.each(meanings.cases.filter((entry) => entry.matches))(
  "two current questions with one meaning stay ambiguous: $saved",
  (entry) => {
    const first = {
      ...control,
      ref: "first",
      label: entry.asked,
      groupLabel: "First section",
    };
    const second = {
      ...control,
      ref: "second",
      label: entry.saved,
      groupLabel: "Second section",
    };
    const saved = {
      id: "person-answer",
      kind: "other" as const,
      label: entry.saved,
      question: entry.saved,
      answer: entry.answer,
      roleFamilies: [],
      proofEntryIds: [],
    };
    expect(savedAnswerForQuestion(first, [saved], [first, second])).toBeNull();
  },
);

test("prompt data keeps unknown, No, zero and scoped facts without empty strings or lists", () => {
  const facts = {
    missing: null,
    blank: "",
    empty: [],
    unknown: undefined,
    answers: { sponsorship: false, years: 0, notice: "No", country: "Germany" },
    saved: [
      {
        question: "Available hours?",
        answer: "0",
        applicationScope: { hiringCountry: "Germany" },
      },
    ],
  };
  expect(JSON.parse(serializeApplicationData(facts))).toEqual({
    missing: null,
    answers: facts.answers,
    saved: facts.saved,
  });
});

const sources: ApplyAnswerSources = {
  profile: CandidateProfileSchema.parse({
    id: "facts",
    fullName: "Li Wu",
    firstName: "Li",
    lastName: "Wu",
    phone: "+12025550123",
    yearsExperience: 3,
    experiences: [
      {
        id: "role",
        companyName: "Fixture Tools",
        title: "Engineer",
        startDate: "2024-03",
      },
      { id: "draft-role", title: "Unconfirmed role", isDraft: true },
    ],
    education: [
      { id: "school", schoolName: "Fixture University", degree: "BSc" },
      { id: "draft-school", schoolName: "Unconfirmed school", isDraft: true },
    ],
    skills: ["Go", "TypeScript"],
    baseResume: {
      id: "resume",
      fileName: "synthetic.txt",
      uploadedAt: "2026-10-05T10:00:00.000Z",
    },
  }),
  resumeText: null,
  posting: {
    title: "Engineer",
    company: "Fixture Tools",
    location: "Remote",
    description: "Build tools.",
  },
  documents: [],
  reusableAnswers: [
    {
      id: "pay",
      kind: "salary_expectation",
      label: "Expected pay",
      question: "Expected salary",
      answer: "45000",
      roleFamilies: [],
      proofEntryIds: [],
    },
    {
      id: "confirmed",
      kind: "other",
      label: "Your answer",
      question: "Can you attend?",
      answer: "Yes",
      roleFamilies: [],
      proofEntryIds: [],
    },
    {
      id: "draft",
      kind: "other",
      label: "Draft answer",
      question: "Question",
      answer: "Unconfirmed answer",
      needsConfirmation: true,
      roleFamilies: [],
      proofEntryIds: [],
    },
  ],
};
const control: ApplyFormControl = {
  ref: "c0",
  kind: "text",
  label: "Question",
  groupLabel: "",
  placeholder: "",
  required: true,
  disabled: false,
  readOnly: false,
  visible: true,
  value: "",
  checked: false,
  options: [],
  selectedOptionLabel: "",
  invalid: false,
  validationMessage: "",
  questionKind: "other",
  answerControlType: "text",
  answered: false,
};

// Exact equality is mechanics; the model still chooses which fact answers a question.

test("all saved records reach the model, including draft status and pay context", () => {
  const facts = storedFacts(sources, { payDisclosed: false });
  expect(facts.some((fact) => fact.sourceId.includes("draft"))).toBe(false);
  expect(applicationSavedAnswers(sources.reusableAnswers)).toContainEqual(
    expect.objectContaining({
      answer: "Unconfirmed answer",
      needsConfirmation: true,
    }),
  );
  expect(
    facts.some((fact) => fact.sourceId.includes("salaryExpectations")),
  ).toBe(false);
  expect(
    facts.some((fact) => fact.sourceId.includes("workAuthorization")),
  ).toBe(false);
});

test("Apply sees permit limits alongside scoped, dated updates to those limits", () => {
  const permit = {
    country: "Germany",
    conditions: "Student permit, up to 20 hours per week",
    requiresFutureSponsorship: true,
  };
  const answers = [
    "I can work 20 hours a week.",
    "My new permit allows 40 hours a week from December.",
  ].map((answer, index) => ({
    id: `hours-${index}`,
    kind: "other" as const,
    label: "Work permit",
    question: "How many hours can you work in Germany?",
    answer,
    context: { country: "Germany", savedAt: Date.UTC(2026, 10, index + 1) },
    roleFamilies: [],
    proofEntryIds: [],
  }));
  const facts = applicationFacts(
    {
      ...sources,
      profile: {
        ...sources.profile,
        workEligibility: {
          ...sources.profile.workEligibility,
          limitedWorkPermissions: [permit],
        },
      },
      reusableAnswers: answers,
    },
    { payDisclosed: false },
  );
  expect(facts.workEligibility.limitedWorkPermissions).toEqual([permit]);
  expect(facts.savedAnswers).toMatchObject(
    answers.map(({ answer, context }) => ({ answer, context })),
  );
  expect(facts.eligibilityInterpretation).toContain(
    "newer confirmed answer that explicitly updates a condition within its scope",
  );
  expect(facts.eligibilityInterpretation).toContain(
    "A general answer does not lift a specific limit",
  );
  expect(facts.eligibilityInterpretation).not.toContain(
    "Reusable answers cannot override permit conditions",
  );
  // Without limited permits the sponsorship reading against
  // authorizedWorkCountries is still given; only the permit text is left out.
  const general = applicationOwnerFacts(sources).eligibilityInterpretation;
  expect(general).toContain(
    "requiresVisaSponsorship is about work outside authorizedWorkCountries. In a country listed in authorizedWorkCountries the person can work without sponsorship",
  );
  expect(general).not.toContain("Limited permissions");
  expect(facts.eligibilityInterpretation).toContain(
    "requiresVisaSponsorship is about work outside authorizedWorkCountries",
  );
  expect(facts.eligibilityInterpretation).toContain(
    "Never select a work-authorization or sponsorship choice whose wording explicitly asserts citizenship, permanent residency, green card, or domestic legal work authorization",
  );
});

test("date of birth, postal address and citizenship reach the model as stored facts", () => {
  const personal: ApplyAnswerSources = {
    ...sources,
    profile: {
      ...sources.profile,
      currentCity: "Exampleville",
      currentRegion: "Sample Region",
      currentCountry: "Examplestan",
      streetAddress: "1 Synthetic Way, Apt 2",
      postalCode: "00000",
      dateOfBirth: "1990-01-31",
      citizenshipCountries: ["Examplestan", "Samplia"],
    },
  };
  const facts = storedFacts(personal, { payDisclosed: false });
  const byId = new Map(facts.map((fact) => [fact.sourceId, fact]));
  expect(byId.get("profile.streetAddress")?.value).toBe(
    "1 Synthetic Way, Apt 2",
  );
  expect(byId.get("profile.postalCode")?.value).toBe("00000");
  expect(byId.get("profile.dateOfBirth")?.value).toBe("1990-01-31");
  expect(byId.get("profile.citizenshipCountries.0")).toMatchObject({
    value: "Examplestan",
    provenanceLabel: "your citizenship (passport country)",
  });
  expect(byId.get("profile.citizenshipCountries.1")?.value).toBe("Samplia");

  const owner = applicationOwnerFacts(personal);
  expect(owner.postalAddress).toEqual({
    street: "1 Synthetic Way, Apt 2",
    city: "Exampleville",
    region: "Sample Region",
    postalCode: "00000",
    country: "Examplestan",
  });
  expect(owner.dateOfBirth).toBe("1990-01-31");
  expect(owner.citizenshipCountries).toEqual(["Examplestan", "Samplia"]);

  // Unsaved facts stay out: omitted facts are unknown to the model.
  const empty = storedFacts(sources, { payDisclosed: false });
  expect(
    empty.some((fact) =>
      /streetAddress|postalCode|dateOfBirth|citizenship/u.test(fact.sourceId),
    ),
  ).toBe(false);
});

test("backup phone and its calling code reach the model as stored facts when saved", () => {
  const withBackup: ApplyAnswerSources = {
    ...sources,
    profile: {
      ...sources.profile,
      phone: "+1 202 555 0101",
      backupPhone: "+44 7700 900123",
    },
  };
  const facts = storedFacts(withBackup, { payDisclosed: false });
  const byId = new Map(facts.map((fact) => [fact.sourceId, fact]));
  expect(byId.get("profile.phone")).toMatchObject({
    value: "+1 202 555 0101",
    provenanceLabel: "your phone number",
  });
  expect(byId.get("profile.phone#callingCode")).toMatchObject({
    value: "+1",
    provenanceLabel:
      "the calling code in your saved international phone number",
  });
  expect(byId.get("profile.backupPhone")).toMatchObject({
    value: "+44 7700 900123",
    provenanceLabel: "your backup phone number",
  });
  expect(byId.get("profile.backupPhone#callingCode")).toMatchObject({
    value: "+44",
    provenanceLabel: "the calling code in your saved backup phone number",
  });

  const owner = applicationOwnerFacts(withBackup);
  expect(owner.phone).toBe("+1 202 555 0101");
  expect(owner.backupPhone).toBe("+44 7700 900123");
  expect(owner.phoneFacts).toEqual({
    primary: {
      number: "+1 202 555 0101",
      callingCode: "+1",
      localNumber: "2025550101",
    },
    backup: {
      number: "+44 7700 900123",
      callingCode: "+44",
      localNumber: "7700900123",
    },
  });

  // Omitted backup phone stays out of storedFacts, and phoneFacts.backup serializes as null.
  const withoutBackup = storedFacts(sources, { payDisclosed: false });
  expect(withoutBackup.some((fact) => /backupPhone/u.test(fact.sourceId))).toBe(
    false,
  );
  const ownerWithoutBackup = applicationOwnerFacts(sources);
  expect(ownerWithoutBackup.phoneFacts).toEqual({
    primary: {
      number: "+12025550123",
      callingCode: "+1",
      localNumber: "2025550123",
    },
    backup: null,
  });
  const serializedWithoutBackup = JSON.parse(
    serializeApplicationData(ownerWithoutBackup),
  ) as { phoneFacts?: { primary: unknown; backup: unknown } };
  expect(serializedWithoutBackup.phoneFacts).toEqual({
    primary: {
      number: "+12025550123",
      callingCode: "+1",
      localNumber: "2025550123",
    },
    backup: null,
  });

  // Missing primary phone also surfaces as null; local-only numbers have null callingCode/localNumber.
  const noPhones = applicationOwnerFacts({
    ...sources,
    profile: { ...sources.profile, phone: "", backupPhone: "" },
  });
  expect(noPhones.phoneFacts).toEqual({ primary: null, backup: null });

  expect(phoneLocalNumber("+383 49 123 456")).toBe("49123456");
  expect(phoneLocalNumber("+34 (612) 345-678")).toBe("612345678");
  expect(phoneLocalNumber("+37761234567")).toBe("61234567");
  expect(phoneLocalNumber("049 123 456")).toBeNull();
  expect(phoneLocalNumber("")).toBeNull();
});

test("contactFacts exposes exact punctuated contact fields and parsed dialing codes ahead of resume text", () => {
  const punctuated: ApplyAnswerSources = {
    ...sources,
    profile: CandidateProfileSchema.parse({
      ...sources.profile,
      fullName: "Alex Rivera",
      firstName: "Alex",
      lastName: "Rivera",
      email: "alex.rivera@example.test",
      secondaryEmail: "a.rivera+work@example.test",
      phone: "+383 49 123 456",
      backupPhone: "+377 49 123 456",
      portfolioUrl: "https://alex-rivera.example.test/portfolio/",
      personalWebsiteUrl: "https://alex-rivera.example.test",
      linkedinUrl: "https://profiles.example.test/in/alex-rivera-dev",
      githubUrl: "https://code.example.test/alex-rivera",
      links: [
        {
          id: "link-1",
          label: "Case Studies",
          kind: "portfolio",
          url: "https://alex-rivera.example.test/case-studies",
        },
        {
          id: "link-draft",
          label: "Unconfirmed link",
          kind: "other",
          url: "https://draft.example.test",
          isDraft: true,
        },
      ],
    }),
  };

  const owner = applicationOwnerFacts(punctuated);
  expect(Object.keys(owner)[0]).toBe("contactFacts");
  expect(owner.contactFacts).toEqual({
    fullName: "Alex Rivera",
    firstName: "Alex",
    middleName: null,
    lastName: "Rivera",
    preferredName: null,
    email: "alex.rivera@example.test",
    secondaryEmail: "a.rivera+work@example.test",
    phone: {
      number: "+383 49 123 456",
      callingCode: "+383",
      localNumber: "49123456",
    },
    backupPhone: {
      number: "+377 49 123 456",
      callingCode: "+377",
      localNumber: "49123456",
    },
    urls: {
      portfolio: "https://alex-rivera.example.test/portfolio/",
      website: "https://alex-rivera.example.test",
      professionalProfile: "https://profiles.example.test/in/alex-rivera-dev",
      codeProfile: "https://code.example.test/alex-rivera",
      other: [
        {
          label: "Case Studies",
          kind: "portfolio",
          url: "https://alex-rivera.example.test/case-studies",
        },
      ],
    },
  });

  const facts = storedFacts(punctuated, { payDisclosed: false });
  const byId = new Map(facts.map((fact) => [fact.sourceId, fact]));
  expect(byId.get("profile.phone#callingCode")?.value).toBe("+383");
  expect(byId.get("profile.phone#localNumber")?.value).toBe("49123456");
  expect(byId.get("profile.backupPhone#callingCode")?.value).toBe("+377");
  expect(byId.get("profile.backupPhone#localNumber")?.value).toBe("49123456");
});

test("attachedResume exposes structured skills, all-modes consistency guidance, employer pacing, and site quota cooldown", () => {
  const resumeText = [
    "Alex Rivera",
    "Core Skills",
    "Languages: TypeScript, Rust, Go",
    "APIs & Data: GraphQL, PostgreSQL, Redis",
    "Experience",
    "Senior Engineer — ExampleCo (2022–Present)",
  ].join("\n");
  expect(extractResumeSkillsFromText(resumeText)).toEqual([
    "TypeScript",
    "Rust",
    "Go",
    "GraphQL",
    "PostgreSQL",
    "Redis",
  ]);

  const jobFacts = applicationJobFacts(
    {
      ...sources,
      resumeText,
      selectedResume: { source: "tailored_export", level: "tailored" },
      employerPacing: {
        company: "ExampleCo",
        maxApplicationsPerEmployerPerWeek: 3,
        submittedLast7Days: 2,
        recentSubmissions: [
          {
            applicationId: 11,
            title: "Backend Engineer",
            submittedAt: "2026-12-07T10:00:00.000Z",
            state: "submitted",
          },
        ],
        sameWaveActiveCount: 1,
      },
      siteQuotaCooldown: {
        origin: "https://jobs.example.test",
        quote: "Weekly limit of 10 applications reached",
        scope: "platform",
        employer: null,
        employerKey: "",
        resetKind: "observed_reset",
        resetAt: null,
        resetHint: "Resets Monday",
        windowHours: 168,
        recordedAt: "2026-12-08T10:00:00.000Z",
        expiresAt: "2026-12-15T10:00:00.000Z",
        sourceApplicationId: 12,
      },
    },
    { payDisclosed: true },
  );
  expect(jobFacts.attachedResume.skills).toEqual([
    "TypeScript",
    "Rust",
    "Go",
    "GraphQL",
    "PostgreSQL",
    "Redis",
  ]);
  expect(jobFacts.attachedResume.label).toBe(
    "Resume selected for this application.",
  );
  expect(jobFacts.employerPacing).toMatchObject({
    maxApplicationsPerEmployerPerWeek: 3,
    submittedLast7Days: 2,
    sameWaveActiveCount: 1,
  });
  expect(jobFacts.siteQuotaCooldown?.origin).toBe("https://jobs.example.test");
});

test("profile applicationFacts, standingFacts, and populated workEligibility fields reach the apply model as owner and stored facts", () => {
  const enriched: ApplyAnswerSources = {
    ...sources,
    profile: CandidateProfileSchema.parse({
      ...sources.profile,
      workEligibility: {
        authorizedWorkCountries: ["Kosovo"],
        requiresVisaSponsorship: false,
        willingToRelocate: true,
        willingToTravel: false,
        remoteEligible: true,
        noticePeriodDays: 30,
        availableStartDate: "2027-01-15",
        securityClearance: "None",
        workAuthorizationInOwnWords:
          "Remote from Kosovo without sponsorship; EU onsite requires sponsorship.",
      },
      applicationFacts: {
        noticePeriod: "One month",
        contractB2bPreference: "Open to B2B contractor engagements",
        aiScreeningConsent: true,
        standingFacts: [
          "Are you comfortable with async remote work?: Yes",
          "Do you hold a valid EU driving license?: No",
        ],
      },
    }),
  };

  const owner = applicationOwnerFacts(enriched);
  expect(owner.applicationFacts).toEqual({
    noticePeriod: "One month",
    contractB2bPreference: "Open to B2B contractor engagements",
    aiScreeningConsent: true,
    standingFacts: [
      "Are you comfortable with async remote work?: Yes",
      "Do you hold a valid EU driving license?: No",
    ],
  });

  const byId = new Map(
    storedFacts(enriched, { payDisclosed: false }).map((fact) => [
      fact.sourceId,
      fact,
    ]),
  );
  expect(byId.get("profile.applicationFacts.noticePeriod")?.value).toBe(
    "One month",
  );
  expect(
    byId.get("profile.applicationFacts.contractB2bPreference")?.value,
  ).toBe("Open to B2B contractor engagements");
  expect(byId.get("profile.applicationFacts.aiScreeningConsent")?.value).toBe(
    "Yes",
  );
  expect(byId.get("profile.applicationFacts.standingFacts.0")?.value).toBe(
    "Are you comfortable with async remote work?: Yes",
  );
  expect(byId.get("profile.applicationFacts.standingFacts.1")?.value).toBe(
    "Do you hold a valid EU driving license?: No",
  );
  expect(
    byId.get("profile.workEligibility.workAuthorizationInOwnWords")?.value,
  ).toBe(
    "Remote from Kosovo without sponsorship; EU onsite requires sponsorship.",
  );
  expect(
    byId.get("profile.workEligibility.requiresVisaSponsorship")?.value,
  ).toBe("No");
  expect(byId.get("profile.workEligibility.willingToRelocate")?.value).toBe(
    "Yes",
  );
  expect(byId.get("profile.workEligibility.willingToTravel")?.value).toBe("No");
  expect(byId.get("profile.workEligibility.remoteEligible")?.value).toBe("Yes");
  expect(byId.get("profile.workEligibility.noticePeriodDays")?.value).toBe(
    "30",
  );
  expect(byId.get("profile.workEligibility.availableStartDate")?.value).toBe(
    "2027-01-15",
  );
  expect(byId.get("profile.workEligibility.securityClearance")?.value).toBe(
    "None",
  );
});

test("deduplicates attachedResume text only when byte-identical to originalResume and omits empty all-null profile sub-objects", () => {
  const sharedResumeText = "Built distributed backend services. ".repeat(80);
  const sameResumeSources: ApplyAnswerSources = {
    ...sources,
    profile: {
      ...sources.profile,
      baseResume: {
        ...sources.profile.baseResume,
        textContent: sharedResumeText,
      },
    },
    resumeText: sharedResumeText,
  };
  const sameJob = applicationJobFacts(sameResumeSources, {
    payDisclosed: false,
  });
  expect(sameJob.attachedResume).toMatchObject({
    sameTextAsOriginalResume: true,
  });
  expect("text" in sameJob.attachedResume).toBe(false);
  expect(sameJob.attachedResume.label).toContain("originalResume.text");
  expect(sameJob.attachedResume.label).not.toMatch(/submitted|uploaded/i);

  const reformatted = applicationJobFacts(
    { ...sameResumeSources, resumeText: sharedResumeText.trimEnd() },
    { payDisclosed: false },
  );
  expect(reformatted.attachedResume).toMatchObject({
    text: sharedResumeText.trimEnd(),
  });

  const tailoredJob = applicationJobFacts(
    { ...sameResumeSources, resumeText: "Tailored resume text for this role." },
    { payDisclosed: false },
  );
  expect(tailoredJob.attachedResume).toMatchObject({
    text: "Tailored resume text for this role.",
  });
  expect("sameTextAsOriginalResume" in tailoredJob.attachedResume).toBe(false);
  expect(tailoredJob.attachedResume.label).not.toMatch(/submitted|uploaded/i);
  expect(
    applicationJobFacts(sources, { payDisclosed: false }).attachedResume.label,
  ).toBe("No selected resume information supplied.");

  const owner = applicationOwnerFacts(sameResumeSources);
  expect("professionalSummary" in owner).toBe(false);
  expect("narrative" in owner).toBe(false);
  expect("answerBank" in owner).toBe(false);
  expect("applicationIdentity" in owner).toBe(false);
  expect("skillGroups" in owner).toBe(false);
  // workEligibility keeps explicit nulls (unknown !== false).
  expect("workEligibility" in owner).toBe(true);
});
