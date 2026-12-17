import { resumeImportSavedAnswers } from "./resume-import-saved-answers";
import { describe, expect, test } from "vitest";

import {
  ResumeImportFieldCandidateSchema,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

import { createSeed } from "../test-fixtures";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import { resolveResumeIdentity } from "./resume-identity";

const createdAt = "2026-08-02T10:00:00.000Z";

function contactCandidate(
  key: "email" | "phone",
  value: string,
): ResumeImportFieldCandidate {
  return ResumeImportFieldCandidateSchema.parse({
    id: `candidate_${key}`,
    runId: "run_contact_sync",
    target: { section: "contact", key, recordId: null },
    label: key === "email" ? "Email" : "Phone",
    sourceKind: "parser_literal",
    value,
    valuePreview: value,
    evidenceText: value,
    sourceBlockIds: [`block_${key}`],
    confidence: 0.99,
    resolution: "auto_applied",
    resolutionReason: "high_confidence_literal_with_direct_evidence",
    createdAt,
    resolvedAt: createdAt,
  });
}

function applyImportedContacts(
  profile: ReturnType<typeof createSeed>["profile"],
) {
  const seed = createSeed();
  return applyResolvedResumeImportCandidatesToWorkspace({
    profile,
    searchPreferences: seed.searchPreferences,
    candidates: [
      contactCandidate("email", "jamie@example.com"),
      contactCandidate("phone", "+49 555 0000000"),
    ],
    analysisProviderKind: "deterministic",
    analysisProviderLabel: "Deterministic test provider",
    analysisWarnings: [],
  }).profile;
}

describe("imported name components", () => {
  test.each([
    ["Inês Carvalho Moreira", "Inês", "Carvalho Moreira", null],
    ["João Miguel da Costa", "João Miguel", "da Costa", null],
    ["João Pedro da Costa", "João", "da Costa", "Pedro"],
    ["Maria Teresa Rosa Cruz", "Maria Teresa", "Cruz", "Rosa"],
    ["Ana Ana Cruz", "Ana", "Cruz", "Ana"],
  ])("does not count any part of %s twice", (fullName, firstName, lastName, middleName) => {
    const seed = createSeed();
    const profile = applyResolvedResumeImportCandidatesToWorkspace({
      profile: { ...seed.profile, baseResume: { ...seed.profile.baseResume, textContent: fullName, sourceIdentity: { fullName, email: null } } },
      searchPreferences: seed.searchPreferences,
      candidates: Object.entries({ fullName, firstName, lastName }).map(([key, value]) =>
        ResumeImportFieldCandidateSchema.parse({
          ...contactCandidate("email", value),
          target: { section: "identity", key, recordId: null },
          id: `person_${key}`,
          label: key,
          sourceKind: "model_identity_summary",
        }),
      ),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Deterministic test provider",
      analysisWarnings: [],
    }).profile;
    expect(profile).toMatchObject({ fullName, firstName, middleName, lastName });
    const identity = resolveResumeIdentity(profile);
    expect(identity.identity.fullName).toBe(fullName);
    expect(identity.mismatchReasons).toEqual([]);
  });
});

describe("resume import preferred contact synchronization", () => {
  test("moves mirrored preferred contacts with accepted new primary contacts", () => {
    const profile = applyImportedContacts(createSeed().profile);

    expect(profile.email).toBe("jamie@example.com");
    expect(profile.phone).toBe("+49 555 0000000");
    expect(profile.applicationIdentity.preferredEmail).toBe(
      "jamie@example.com",
    );
    expect(profile.applicationIdentity.preferredPhone).toBe("+49 555 0000000");
  });

  test("preserves genuinely distinct preferred contact overrides", () => {
    const seed = createSeed();
    const profile = applyImportedContacts({
      ...seed.profile,
      applicationIdentity: {
        ...seed.profile.applicationIdentity,
        preferredEmail: "applications@example.com",
        preferredPhone: "+383 44 000 000",
      },
    });

    expect(profile.email).toBe("jamie@example.com");
    expect(profile.phone).toBe("+49 555 0000000");
    expect(profile.applicationIdentity.preferredEmail).toBe(
      "applications@example.com",
    );
    expect(profile.applicationIdentity.preferredPhone).toBe("+383 44 000 000");
  });

  test("keeps an accepted synthetic candidate contact and location tuple coherent", () => {
    const seed = createSeed();
    const contactProfile = applyImportedContacts(seed.profile);
    const locationCandidate = ResumeImportFieldCandidateSchema.parse({
      id: "candidate_current_location",
      runId: "run_contact_sync",
      target: { section: "location", key: "currentLocation", recordId: null },
      label: "Current location",
      sourceKind: "parser_literal",
      value: "Berlin, Germany",
      valuePreview: "Berlin, Germany",
      evidenceText: "Berlin, Germany",
      sourceBlockIds: ["block_location"],
      confidence: 0.99,
      resolution: "auto_applied",
      resolutionReason: "review_confirmed",
      createdAt,
      resolvedAt: createdAt,
    });
    const profile = applyResolvedResumeImportCandidatesToWorkspace({
      profile: contactProfile,
      searchPreferences: seed.searchPreferences,
      candidates: [locationCandidate],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Deterministic test provider",
      analysisWarnings: [],
    }).profile;

    expect({
      email: profile.email,
      phone: profile.phone,
      currentLocation: profile.currentLocation,
      currentCountry: profile.currentCountry,
      preferredEmail: profile.applicationIdentity.preferredEmail,
      preferredPhone: profile.applicationIdentity.preferredPhone,
    }).toEqual({
      email: "jamie@example.com",
      phone: "+49 555 0000000",
      currentLocation: "Berlin, Germany",
      currentCountry: "Germany",
      preferredEmail: "jamie@example.com",
      preferredPhone: "+49 555 0000000",
    });
  });
});

describe("explicit approval of imported preferences", () => {
  test.each([false, true])(
    "hours only replace a saved choice when explicitly confirmed (%s)",
    (confirmed) => {
      const seed = createSeed();
      const imported = ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "placeholder@example.test"),
        id: "hours",
        target: {
          section: "search_preferences",
          key: "employmentTypes",
          recordId: null,
        },
        value: ["Part-time"],
      });
      const result = applyResolvedResumeImportCandidatesToWorkspace({
        profile: seed.profile,
        searchPreferences: {
          ...seed.searchPreferences,
          employmentTypes: ["Full-time"],
        },
        candidates: [imported],
        confirmedCandidateId: confirmed ? imported.id : null,
        analysisProviderKind: "deterministic",
        analysisProviderLabel: "Test",
        analysisWarnings: [],
      });
      expect(result.searchPreferences.employmentTypes).toEqual([
        confirmed ? "Part-time" : "Full-time",
      ]);
    },
  );
  test.each([false, true])(
    "pay only replaces a saved choice when explicitly confirmed (%s)",
    (confirmed) => {
      const seed = createSeed();
      const saved = {
        minimum: 70000,
        maximum: null,
        interval: "year" as const,
        currency: "USD",
        currencyStatus: "explicit" as const,
      };
      const next = { ...saved, minimum: 90000, currency: "EUR" };
      const imported = ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "placeholder@example.test"),
        id: "pay",
        target: {
          section: "search_preferences",
          key: "compensation",
          recordId: null,
        },
        value: next,
      });
      const result = applyResolvedResumeImportCandidatesToWorkspace({
        profile: seed.profile,
        searchPreferences: {
          ...seed.searchPreferences,
          minimumSalaryUsd: 70000,
          compensation: saved,
        },
        candidates: [imported],
        confirmedCandidateId: confirmed ? imported.id : null,
        analysisProviderKind: "deterministic",
        analysisProviderLabel: "Test",
        analysisWarnings: [],
      });
      expect(result.searchPreferences.compensation).toEqual(
        confirmed ? next : saved,
      );
      expect(result.searchPreferences.salaryCurrency).toBe(
        confirmed ? "EUR" : "USD",
      );
    },
  );

  test("preserves an older target-only desired salary awaiting currency clarification and applies explicit currency confirmation", () => {
    const seed = createSeed();
    const olderTargetOnly = {
      minimum: null,
      maximum: 140000,
      interval: "year" as const,
      currency: null,
      currencyStatus: "needs_clarification" as const,
    };
    const resumePay = ResumeImportFieldCandidateSchema.parse({
      ...contactCandidate("email", "placeholder@example.test"),
      id: "resume_pay",
      target: {
        section: "search_preferences",
        key: "compensation",
        recordId: null,
      },
      value: {
        minimum: 95000,
        maximum: null,
        interval: "year",
        currency: "EUR",
        currencyStatus: "explicit",
      },
    });
    const resumeCurrency = ResumeImportFieldCandidateSchema.parse({
      ...contactCandidate("email", "placeholder@example.test"),
      id: "resume_currency",
      target: {
        section: "search_preferences",
        key: "salaryCurrency",
        recordId: null,
      },
      value: "CAD",
    });

    const unconfirmed = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: {
        ...seed.searchPreferences,
        minimumSalaryUsd: null,
        targetSalaryUsd: null,
        salaryCurrency: null,
        compensation: olderTargetOnly,
      },
      candidates: [resumePay, resumeCurrency],
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    });
    expect(unconfirmed.searchPreferences.compensation).toEqual(olderTargetOnly);
    expect(unconfirmed.searchPreferences.salaryCurrency).toBeNull();

    const confirmedCurrency = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: unconfirmed.searchPreferences,
      candidates: [resumeCurrency],
      confirmedCandidateId: resumeCurrency.id,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    });
    expect(confirmedCurrency.searchPreferences.compensation).toEqual({
      ...olderTargetOnly,
      currency: "CAD",
      currencyStatus: "explicit",
    });
    expect(confirmedCurrency.searchPreferences.salaryCurrency).toBe("CAD");
  });
});

test("reusable import text goes to Needs you; unresolved text requires confirmation there", () => {
  const accepted = ResumeImportFieldCandidateSchema.parse({
    ...contactCandidate("email", "I build reporting tools."),
    target: { section: "answer_bank", key: "selfIntroduction", recordId: null },
    label: "Introduction",
  });
  expect(
    resumeImportSavedAnswers([
      accepted,
      {
        ...accepted,
        id: "unreviewed",
        target: { ...accepted.target, key: "careerTransition" },
        resolution: "needs_review",
      },
    ]),
  ).toEqual([
    {
      key: "resume_import:self_intro",
      kind: "self_intro",
      prompt: "Introduction",
      label: "Introduction",
      answer: "I build reporting tools.",
      input: "text",
      needsConfirmation: false,
    },
    {
      key: "resume_import:career_transition",
      kind: "career_transition",
      prompt: "Introduction",
      label: "Introduction",
      answer: "I build reporting tools.",
      input: "text",
      needsConfirmation: true,
    },
  ]);
});

test("accepted conditional permits preserve hours, dates and future sponsorship without unrestricted authorization", () => {
  const seed = createSeed();
  const permissions = [
    {
      country: "Germany",
      conditions:
        "Study permit; up to 20 hours weekly until 2027-09; full-time work needs sponsorship",
      requiresFutureSponsorship: true,
    },
  ];
  const candidate = ResumeImportFieldCandidateSchema.parse({
    ...contactCandidate("email", "synthetic@example.test"),
    id: "conditional-permit",
    target: { section: "work_eligibility", key: "limitedWorkPermissions" },
    value: permissions,
    normalizedValue: permissions,
    valuePreview: "German study permit",
    evidenceText: permissions[0]!.conditions,
  });
  const imported = applyResolvedResumeImportCandidatesToWorkspace({
    profile: seed.profile,
    searchPreferences: seed.searchPreferences,
    candidates: [candidate],
    analysisProviderKind: "openai_compatible",
    analysisProviderLabel: "Synthetic model",
    analysisWarnings: [],
  }).profile;
  expect(imported.workEligibility.limitedWorkPermissions).toEqual(permissions);
  expect(imported.workEligibility.authorizedWorkCountries).not.toContain(
    "Germany",
  );
});

describe("contact secondary fields, compensation sanitization and explicit prior choices", () => {
  test("applies backupPhone, secondaryEmail, timeZone and structured location without duplicating country into region", () => {
    const seed = createSeed();
    const candidates = [
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "nadia.lindholm@example.test"),
        id: "cand_email",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "nadia.alt@example.test"),
        id: "cand_secondary_email",
        target: { section: "contact", key: "secondaryEmail", recordId: null },
        label: "Secondary email",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("phone", "+45 31 55 01 42"),
        id: "cand_phone",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("phone", "+49 170 555 0198"),
        id: "cand_backup_phone",
        target: { section: "contact", key: "backupPhone", recordId: null },
        label: "Backup phone",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "Europe/Copenhagen"),
        id: "cand_tz",
        target: { section: "location", key: "timeZone", recordId: null },
        label: "Time zone",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "Copenhagen"),
        id: "cand_city",
        target: { section: "location", key: "currentCity", recordId: null },
        label: "City",
      }),
      ResumeImportFieldCandidateSchema.parse({
        ...contactCandidate("email", "Denmark"),
        id: "cand_country",
        target: { section: "location", key: "currentCountry", recordId: null },
        label: "Country",
      }),
    ];

    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: {
        ...seed.profile,
        currentLocation: null,
        currentCity: null,
        currentRegion: null,
        currentCountry: null,
        secondaryEmail: null,
        backupPhone: null,
        timeZone: null,
      },
      searchPreferences: seed.searchPreferences,
      candidates,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });

    expect(result.profile.email).toBe("nadia.lindholm@example.test");
    expect(result.profile.secondaryEmail).toBe("nadia.alt@example.test");
    expect(result.profile.phone).toBe("+45 31 55 01 42");
    expect(result.profile.backupPhone).toBe("+49 170 555 0198");
    expect(result.profile.timeZone).toBe("Europe/Copenhagen");
    expect(result.profile.currentLocation).toBe("Copenhagen, Denmark");
    expect(result.profile.currentCity).toBe("Copenhagen");
    expect(result.profile.currentRegion).toBeNull();
    expect(result.profile.currentCountry).toBe("Denmark");
  });

  test("preserves compensation with null optional fields and normalizes bare $ with explicit status to needs_clarification", () => {
    const seed = createSeed();
    const emptyPrefs = {
      ...seed.searchPreferences,
      minimumSalaryUsd: null,
      targetSalaryUsd: null,
      salaryCurrency: "USD",
      compensation: {
        minimum: null,
        maximum: null,
        interval: "year" as const,
        currency: null,
        currencyStatus: "needs_clarification" as const,
      },
    };

    const eurWithNullOptionals = ResumeImportFieldCandidateSchema.parse({
      ...contactCandidate("email", "EUR 85,000"),
      id: "cand_eur_nulls",
      target: {
        section: "search_preferences",
        key: "compensation",
        recordId: null,
      },
      value: {
        minimum: 85000,
        maximum: null,
        interval: null,
        currency: "EUR",
        currencyStatus: "explicit",
        basis: null,
        taxBasis: null,
      },
    });

    const eurResult = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: emptyPrefs,
      candidates: [eurWithNullOptionals],
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });
    expect(eurResult.searchPreferences.compensation).toEqual({
      minimum: 85000,
      maximum: null,
      interval: "year",
      currency: "EUR",
      currencyStatus: "explicit",
    });
    expect(eurResult.searchPreferences.salaryCurrency).toBe("EUR");
    expect(eurResult.searchPreferences.minimumSalaryUsd).toBeNull();

    const bareDollar = ResumeImportFieldCandidateSchema.parse({
      ...contactCandidate("email", "$90,000"),
      id: "cand_bare_dollar",
      target: {
        section: "search_preferences",
        key: "compensation",
        recordId: null,
      },
      value: {
        minimum: 90000,
        maximum: null,
        interval: "year",
        currency: "$",
        currencyStatus: "explicit",
      },
    });
    const dollarResult = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: emptyPrefs,
      candidates: [bareDollar],
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });
    expect(dollarResult.searchPreferences.compensation).toEqual({
      minimum: 90000,
      maximum: null,
      interval: "year",
      currency: null,
      currencyStatus: "needs_clarification",
    });
    expect(dollarResult.searchPreferences.salaryCurrency).toBeNull();
    expect(dollarResult.searchPreferences.minimumSalaryUsd).toBeNull();
  });

  test("applies inferred salaryCurrency over untouched first-run USD default but preserves explicit non-default currency", () => {
    const seed = createSeed();
    const eurCurrencyCandidate = ResumeImportFieldCandidateSchema.parse({
      ...contactCandidate("email", "EUR"),
      id: "cand_eur_currency",
      target: {
        section: "search_preferences",
        key: "salaryCurrency",
        recordId: null,
      },
      value: "EUR",
    });

    const firstRunResult = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: {
        ...seed.searchPreferences,
        minimumSalaryUsd: null,
        targetSalaryUsd: null,
        salaryCurrency: "USD",
        compensation: {
          minimum: null,
          maximum: null,
          interval: "year",
          currency: null,
          currencyStatus: "needs_clarification",
        },
      },
      candidates: [eurCurrencyCandidate],
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });
    expect(firstRunResult.searchPreferences.salaryCurrency).toBe("EUR");
    expect(firstRunResult.searchPreferences.compensation.currency).toBe("EUR");
    expect(firstRunResult.searchPreferences.compensation.currencyStatus).toBe(
      "explicit",
    );

    const priorGbpResult = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seed.profile,
      searchPreferences: {
        ...seed.searchPreferences,
        minimumSalaryUsd: null,
        targetSalaryUsd: null,
        salaryCurrency: "GBP",
        compensation: {
          minimum: null,
          maximum: null,
          interval: "year",
          currency: null,
          currencyStatus: "needs_clarification",
        },
      },
      candidates: [eurCurrencyCandidate],
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });
    expect(priorGbpResult.searchPreferences.salaryCurrency).toBe("GBP");
    expect(priorGbpResult.searchPreferences.compensation.currency).toBeNull();
  });
});
