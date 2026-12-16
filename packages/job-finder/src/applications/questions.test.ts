import { expect, test } from "vitest";
import {
  CandidateWorkEligibilitySchema,
  cleanFormQuestionPrompt,
  formatEligibilityConflictConfirmPrompt,
  normalizeFormQuestionPrompt,
} from "@nestor/contracts";
import {
  describeFormQuestion,
  describeSavedFormAnswer,
  describeLegacyFormQuestion,
  resolveListingCountry,
  toKnownFormAnswer,
  type FormQuestion,
} from "./questions";

test("a boolean handover keeps the form's observed choice order", () => {
  const question: FormQuestion = {
    prompt: "Employment restrictions?",
    kind: "other",
    answerControlType: "boolean",
    answerOptions: ["No", "Yes"],
  };
  const job = { id: 1, location: "Remote" };
  expect(describeFormQuestion(question, job)).toMatchObject({
    input: "boolean",
    options: ["No", "Yes"],
  });
  expect(
    describeFormQuestion({ ...question, answerOptions: [] }, job).options,
  ).toEqual([]);
});

test("the same question keeps its key across progress counters without discarding scope or group context", () => {
  const field: FormQuestion = {
    prompt: "Are you willing to relocate?",
    kind: "relocation",
    answerControlType: "boolean",
    answerOptions: ["Yes", "No"],
  };
  const place = { id: 1, location: "Fully remote, Worldwide" };
  const plain = describeFormQuestion(field, place).key;
  for (const prefix of [
    "Application",
    "Step 4 of 6",
    "Application — Step 2 of 3",
  ])
    expect(
      describeFormQuestion(
        { ...field, prompt: `${prefix} — ${field.prompt} *` },
        { ...place, id: 2 },
      ).key,
    ).toBe(plain);
  expect(
    describeFormQuestion(field, { ...place, location: "Germany" }).key,
  ).not.toBe(plain);
  expect(normalizeFormQuestionPrompt("Employment — From")).not.toBe(
    normalizeFormQuestionPrompt("Education — From"),
  );
  expect(cleanFormQuestionPrompt("Step 4 of 6: Employment — From")).toBe(
    "Employment — From",
  );
  expect(
    normalizeFormQuestionPrompt(
      cleanFormQuestionPrompt("Step 3 of 6: Marketing consent — I agree"),
    ),
  ).not.toBe(
    normalizeFormQuestionPrompt(
      cleanFormQuestionPrompt("Step 4 of 6: Terms — I agree"),
    ),
  );
  expect(cleanFormQuestionPrompt("Step 4 of 6: Compensation — I agree")).toBe(
    "Compensation — I agree",
  );
});

test.each([
  [
    "Step 2 of 6: Employment — Start date",
    "Step 3 of 6: Education — Start date",
  ],
  [
    "Step 4 of 7: Reference 1 — Email address",
    "Step 5 of 7: Reference 2 — Email address",
  ],
  ["Step 2 of 6: Terms — I agree", "Step 4 of 6: Marketing — I agree"],
])("%s and %s have separate answer keys", (first, second) => {
  const job = { id: 1, location: "Remote" };
  const question = {
    kind: "other",
    answerControlType: "text",
    answerOptions: [],
  } as const;
  expect(
    describeFormQuestion({ ...question, answerOptions: [], prompt: first }, job)
      .key,
  ).not.toBe(
    describeFormQuestion(
      { ...question, answerOptions: [], prompt: second },
      job,
    ).key,
  );
});

test("a repeated-step question is application-specific and cannot reuse the first entry's answer", () => {
  const question = {
    prompt: "Employment history � Start date (repeated question on step 2)",
    repeatedAtDifferentStep: true,
    kind: "other",
    answerControlType: "text",
    answerOptions: [],
  } as const;
  const one = describeFormQuestion(
    { ...question, answerOptions: [] },
    { id: 1, location: "Remote" },
  );
  const two = describeFormQuestion(
    { ...question, answerOptions: [] },
    { id: 2, location: "Remote" },
  );
  expect(one.reusePrompt).toBe(false);
  expect(one.key).not.toBe(two.key);
});

test("Workday legal prompt seeds are not country-scoped answers: the typed profile gate must resolve the explicit country", () => {
  for (const [prompt, kind, answer] of [
    [
      "Application Questions — Are you legally authorized to work in this country? *",
      "work_authorization",
      "Yes",
    ],
    [
      "Application Questions — Will you require sponsorship? *",
      "visa_sponsorship",
      "No",
    ],
  ] as const) {
    const saved = describeSavedFormAnswer(prompt, answer);
    const question = describeFormQuestion(
      {
        prompt,
        kind,
        answerControlType: "boolean",
        answerOptions: ["Yes", "No"],
      },
      { id: 1, location: "United Kingdom" },
    );
    expect(question.reusePrompt).toBe(false);
    expect(question.key).not.toBe(saved.key);
  }
});

test("an explicit authorization country has a fingerprinted key across posting locations", () => {
  const prompt = "Are you authorized to work in the UK?";
  const question = {
    prompt,
    kind: "work_authorization" as const,
    answerControlType: "boolean" as const,
    answerOptions: ["Yes", "No"],
  };
  const saved = describeSavedFormAnswer(prompt, "No");
  const profile = { workEligibility: CandidateWorkEligibilitySchema.parse({}) };
  const target = describeFormQuestion(
    question,
    { id: 1, location: "Germany" },
    profile,
  );
  expect(target.reusePrompt).toBe(false);
  expect(target.key).not.toBe(saved.key);
  expect(
    describeLegacyFormQuestion(question, { id: 1, location: "Germany" }).key,
  ).toBe(saved.key);
  expect(
    describeFormQuestion(question, { id: 2, location: "Remote" }, profile).key,
  ).toBe(target.key);
  for (const prompt of [
    "Are you authorized to work in this country?",
    "Are you authorized to work in the UK and Germany?",
  ])
    expect(
      describeFormQuestion(
        { ...question, prompt },
        { id: 1, location: "Germany" },
      ).reusePrompt,
    ).toBe(false);
});

test("eligibility memory shares a resolved country across unrelated workEligibility edits", () => {
  const question: FormQuestion = {
    prompt: "Are you authorized to work here?",
    kind: "work_authorization",
    answerControlType: "boolean",
    answerOptions: ["Yes", "No"],
  };
  const profile = {
    workEligibility: {
      authorizedWorkCountries: ["Germany"],
      requiresVisaSponsorship: false,
    },
  };
  const facts = {
    workEligibility: CandidateWorkEligibilitySchema.parse(
      profile.workEligibility,
    ),
  };
  const one = describeFormQuestion(
    question,
    { id: 1, location: "Berlin, Germany" },
    facts,
  );
  expect(
    describeFormQuestion(
      question,
      { id: 2, location: "Munich, Germany" },
      facts,
    ).key,
  ).toBe(one.key);
  // Editing unrelated workEligibility fields keeps the country-scoped key intact.
  expect(
    describeFormQuestion(
      question,
      { id: 2, location: "Munich, Germany" },
      {
        workEligibility: {
          ...facts.workEligibility,
          requiresVisaSponsorship: true,
          workAuthorizationInOwnWords: "EU citizen with unrestricted rights.",
        },
      },
    ).key,
  ).toBe(one.key);
  expect(
    describeFormQuestion(question, { id: 1, location: "Remote, Europe" }, facts)
      .key,
  ).toBe(
    describeFormQuestion(question, { id: 2, location: "Remote, Europe" }, facts)
      .key,
  );
  const limited = {
    workEligibility: CandidateWorkEligibilitySchema.parse({
      ...facts.workEligibility,
      limitedWorkPermissions: [
        {
          country: "Germany",
          permissionType: "Student",
          conditions: "20 hours",
          requiresFutureSponsorship: false,
        },
      ],
    }),
  };
  expect(
    describeFormQuestion(question, { id: 1, location: "Germany" }, limited).key,
  ).not.toBe(
    describeFormQuestion(question, { id: 2, location: "Germany" }, limited).key,
  );
  expect(
    describeFormQuestion(
      { ...question, roleSpecific: false },
      { id: 2, location: "Germany" },
      limited,
    ).key,
  ).toBe(one.key);
});

test("Apply can distinguish a country-wide sponsorship fact from a role-conditional one", () => {
  const question: FormQuestion = {
    prompt: "Would you need sponsorship?",
    kind: "visa_sponsorship",
    eligibilityCountry: "DE",
    answerControlType: "boolean",
    answerOptions: [],
  };
  const first = { id: 1, location: "Remote, Europe" };
  const second = { id: 2, location: "United Kingdom" };
  const countryWide = describeFormQuestion(question, first);
  expect(countryWide.country).toBe("DE");
  expect(describeFormQuestion(question, second).key).toBe(countryWide.key);
  const conditional = { ...question, roleSpecific: true };
  expect(describeFormQuestion(conditional, first).key).not.toBe(
    describeFormQuestion(conditional, second).key,
  );
});

test.each([
  ["Austin, TX", "US"],
  ["Toronto, ON", "CA"],
  ["Vancouver, British Columbia", "CA"],
  ["Berlin, Germany", "DE"],
  ["Paris", null],
  ["Remote", null],
  ["Remote, Europe", null],
  ["Canada / Germany", null],
])("listing country %s resolves conservatively", (location, expected) => {
  expect(resolveListingCountry(location)).toBe(expected);
});

test("only an application-local answer carries the original exact field binding", () => {
  const question: FormQuestion = {
    prompt: "Saturday hours",
    kind: "availability",
    answerControlType: "text",
    answerOptions: [],
    currentFieldBinding: {
      pageUrl: "http://127.0.0.1:47950/apply/42",
      targetHash: "a".repeat(64),
      instructionsHash: "b".repeat(64),
    },
  };
  const answer = {
    id: "42",
    prompt: question.prompt,
    answer: "8",
    local: true,
  };
  expect(
    toKnownFormAnswer(answer, question, "Germany", 42).applicationScope
      ?.currentFieldBinding,
  ).toEqual(question.currentFieldBinding);
  expect(
    toKnownFormAnswer({ ...answer, local: false }, question, "Germany", 42)
      .applicationScope?.currentFieldBinding,
  ).toBeUndefined();
});

test("unknown-country legal questions share only the same nonempty location text", () => {
  const question: FormQuestion = {
    prompt: "Are you legally authorized to work in this country?",
    kind: "work_authorization",
    answerControlType: "boolean",
    answerOptions: ["Yes", "No"],
  };
  const profile = {
    workEligibility: CandidateWorkEligibilitySchema.parse({
      authorizedWorkCountries: ["European Union"],
      requiresVisaSponsorship: false,
    }),
  };
  const key = (
    id: number,
    location: string,
    changes: Partial<FormQuestion> = {},
  ) =>
    describeFormQuestion({ ...question, ...changes }, { id, location }, profile)
      .key;
  expect(key(1, "Remote, Europe")).toBe(key(2, "Remote, Europe"));
  expect(key(1, "Remote, Europe")).not.toBe(key(2, "Remote, Worldwide"));
  expect(key(1, "")).not.toBe(key(2, ""));
  expect(key(1, "Berlin, Germany")).toBe(key(2, "Munich, Germany"));
  expect(key(1, "Berlin, Germany")).not.toBe(key(2, "Paris, France"));
  expect(key(1, "Austin, TX")).toBe(key(2, "Seattle, WA"));
  expect(key(1, "Austin, TX")).not.toBe(key(2, "Toronto, ON"));
  const permitPrompt = {
    ...question,
    prompt: "Are you authorized under your limited permit until 2027-06-30?",
  };
  // Prompt words alone never split country-scoped keys; only structural state does.
  expect(
    describeFormQuestion(permitPrompt, { id: 1, location: "Germany" }, profile)
      .key,
  ).toBe(
    describeFormQuestion(permitPrompt, { id: 2, location: "Germany" }, profile)
      .key,
  );
  expect(key(1, "Remote, Europe", { repeatedAtDifferentStep: true })).not.toBe(
    key(2, "Remote, Europe", { repeatedAtDifferentStep: true }),
  );
});

test("a fixed-date permit retains an application-specific legal answer", () => {
  const question: FormQuestion = {
    prompt: "Are you authorized to work here?",
    kind: "work_authorization",
    answerControlType: "boolean",
    answerOptions: ["Yes", "No"],
  };
  const profile = {
    workEligibility: CandidateWorkEligibilitySchema.parse({
      authorizedWorkCountries: ["Germany"],
      requiresVisaSponsorship: false,
      limitedWorkPermissions: [
        {
          country: "Germany",
          conditions: "Authorized until 2027-06-30",
          requiresFutureSponsorship: true,
        },
      ],
    }),
  };
  for (const location of ["Berlin, Germany", "Remote, Europe"])
    expect(
      describeFormQuestion(question, { id: 1, location }, profile).key,
    ).not.toBe(
      describeFormQuestion(question, { id: 2, location }, profile).key,
    );
});

test("posting-specific named_* questions set reusePrompt=false and isolate keys per job", () => {
  const namedQuestion: FormQuestion = {
    id: "named_0123456789abcdef01234567",
    prompt: "Which team on this posting do you want to join?",
    kind: "other",
    answerControlType: "text",
    answerOptions: [],
  };
  const first = describeFormQuestion(namedQuestion, {
    id: 101,
    location: "Remote",
  });
  const second = describeFormQuestion(namedQuestion, {
    id: 202,
    location: "Remote",
  });
  expect(first.reusePrompt).toBe(false);
  expect(second.reusePrompt).toBe(false);
  expect(first.key).not.toBe(second.key);
});

test("describeFormQuestion honors profileTarget workEligibility.requiresVisaSponsorship on kind=other questions", () => {
  const localizedQuestion: FormQuestion = {
    prompt: "Benötigen Sie ein Arbeitsvisum?",
    kind: "other",
    profileTarget: "workEligibility.requiresVisaSponsorship",
    answerControlType: "boolean",
    answerOptions: ["Yes", "No"],
  };
  const de1 = describeFormQuestion(localizedQuestion, {
    id: 1,
    location: "Berlin, Germany",
  });
  const de2 = describeFormQuestion(localizedQuestion, {
    id: 2,
    location: "Munich, Germany",
  });
  const gb = describeFormQuestion(localizedQuestion, {
    id: 3,
    location: "London, United Kingdom",
  });
  const emea = describeFormQuestion(localizedQuestion, {
    id: 4,
    location: "EMEA",
  });
  const usRemote = describeFormQuestion(localizedQuestion, {
    id: 5,
    location: "Remote, Americas",
  });
  expect(de1.country).toBe("DE");
  expect(gb.country).toBe("GB");
  expect(emea.country).toBeUndefined();
  expect(de1.reusePrompt).toBe(false);
  expect(de1.key).toBe(de2.key);
  expect(de1.key).not.toBe(gb.key);
  expect(emea.key).not.toBe(usRemote.key);
});

test("eligibility conflict confirmation prompt formats complete human sentences without em-dash splices", () => {
  const prompt = formatEligibilityConflictConfirmPrompt({
    requirement: "UK work permit required; no sponsorship offered",
    applicantFact: "You live in Kosovo and do not hold a UK work permit.",
  });
  expect(prompt).toBe(
    "UK work permit required; no sponsorship offered. Your profile shows you live in Kosovo and do not hold a UK work permit. Apply anyway? Nestor will still answer the employer accurately.",
  );
  // Persisting through cleanFormQuestionPrompt must keep clean sentences, never " — " splices.
  expect(cleanFormQuestionPrompt(prompt)).toBe(prompt);
  expect(cleanFormQuestionPrompt(prompt)).not.toContain(" — ");

  // Already-framed profile sentence does not duplicate "Your profile shows".
  expect(
    formatEligibilityConflictConfirmPrompt({
      requirement: "Must live in the UK.\nNo visa sponsorship is offered.",
      applicantFact:
        "Your profile shows you live in Kosovo and do not hold a UK work permit.",
    }),
  ).toBe(
    "Must live in the UK. No visa sponsorship is offered. Your profile shows you live in Kosovo and do not hold a UK work permit. Apply anyway? Nestor will still answer the employer accurately.",
  );

  // Requirement-only prompt (e.g. pre-Apply verification) stays a complete sentence.
  const withoutFact = formatEligibilityConflictConfirmPrompt({
    requirement: "This posting requires residence in Germany",
  });
  expect(withoutFact).toBe(
    "This posting requires residence in Germany. Apply anyway? Nestor will still answer the employer accurately.",
  );
  expect(cleanFormQuestionPrompt(withoutFact)).toBe(withoutFact);
});
