import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createFreshStartCandidateProfile,
  JobSearchPreferencesSchema,
  ProfileSetupStateSchema,
  type ResumeImportFieldCandidate,
  type ResumeImportTextStage,
} from "@nestor/contracts";
import { createJobFinderRepository, openJobStore } from "@nestor/db/job-store";
import { describe, expect, test } from "vitest";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./internal/resume-import-apply";
import { extractLiteralCandidates } from "./internal/resume-import-literal-extraction";
import {
  createAiClient,
  createProfileServiceHarness,
  createSeed,
} from "./profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
  listLatestRunCandidates,
} from "./resume-import.test-support";

type Reading = [
  section: ResumeImportFieldCandidate["target"]["section"],
  key: string,
  value: ResumeImportFieldCandidate["value"],
  line: string,
];

// Script only the provider boundary. Use the real first-run profile, stage
// routing, reconciliation, storage and setup refresh for each document.
async function importReadings(
  readings: Partial<Record<ResumeImportTextStage, Reading[]>>,
  {
    savedZone = null,
    format = "pdf",
  }: {
    savedZone?: string | null;
    format?: "pdf" | "docx" | "plain_text";
  } = {},
) {
  const name = "Štefan Ëma Çelik";
  const stages = {
    ...readings,
    identity_summary: [
      ["identity", "fullName", name, name] as Reading,
      ...(readings.identity_summary ?? []),
    ],
  };
  const lines = [
    ...new Set(
      Object.values(stages)
        .flat()
        .map((entry) => entry[3]),
    ),
  ];
  const fullText = lines.join("\n");
  const parser = {
    pdf: "pdfjs_text",
    docx: "textutil_docx",
    plain_text: "plain_text",
  } as const;
  const documentBundle = {
    ...createTestBundle({ fullText, primaryParserKind: parser[format] }),
    sourceFileKind: format,
  };
  const seed = createSeed();
  seed.profile = {
    ...createFreshStartCandidateProfile(),
    fullName: savedZone ? name : null,
    timeZone: savedZone,
  };
  seed.profileSetupState = ProfileSetupStateSchema.parse({});
  seed.searchPreferences = JobSearchPreferencesSchema.parse({
    ...seed.searchPreferences,
    minimumSalaryUsd: null,
    // Keep the seed's legacy USD display default to catch accidental inheritance.
    compensation: {},
  });
  const base = createAiClient();
  const { profileWork, repository } = createProfileServiceHarness({
    seed,
    aiClient: {
      ...base,
      getStatus: () => ({ ...base.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: ({ stage, documentBundle }) =>
        Promise.resolve({
          stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: "Synthetic model",
          notes: [],
          candidates: (stages[stage] ?? []).map(
            ([section, key, value, line], index) =>
              createStageCandidate({
                target: {
                  section,
                  key,
                  recordId: key === "record" ? `${section}_${index}` : null,
                },
                label: key,
                value,
                sourceBlockIds: documentBundle.blocks
                  .filter((block) => block.text === line)
                  .map((block) => block.id),
                confidence: 0.98,
                recommendation: "auto_apply",
              }),
          ),
        }),
    },
  });
  await profileWork.runResumeImport({
    baseResume: {
      ...seed.profile.baseResume,
      id: "synthetic",
      fileName: "synthetic." + (format === "plain_text" ? "txt" : format),
      textContent: fullText,
    },
    documentBundle,
  });
  await profileWork.refreshProfileSetup();
  const candidates = await listLatestRunCandidates(repository);
  expect(
    candidates.some((candidate) => candidate.sourceKind === "parser_literal"),
  ).toBe(false);
  return { ...(await profileWork.read()), candidates };
}

const headers = [
  ["+383 44 555-010", "Prishtinë, Kosovo", "CET"],
  ["+49 (0) 89 555-0102", "München, Germany", "Europe/Berlin"],
  ["+44 (0)20 7946 0123", "London, UK", "GMT+2"],
  ["+31 (0)20-555-0101", "Łódź, Poland", "CEST"],
  ["+41 (0)44 555 01 02", "Zürich, Switzerland", "UTC+1"],
  ["+1 (212) 555-0143", "São Paulo, Brazil", "UTC-3"],
] as const;

describe("international first setup with a configured model", () => {
  test.each(headers)(
    "keeps %s, %s and %s intact",
    async (phone, location, zone) => {
      const { profile } = await importReadings({
        identity_summary: [
          ["contact", "phone", phone, phone],
          ["location", "currentLocation", location, location],
          ["location", "timeZone", zone, `Time zone: ${zone}`],
        ],
      });
      expect(profile).toMatchObject({
        fullName: "Štefan Ëma Çelik",
        phone,
        applicationIdentity: { preferredPhone: phone },
        timeZone: zone,
        currentLocation: location,
        currentCity: location.split(",")[0],
      });
    },
  );

  test("keeps a model-read local phone even if its digits resemble years", async () => {
    const { profile } = await importReadings({
      identity_summary: [
        ["contact", "phone", "2020-2024", "Telephone: 2020-2024"],
      ],
    });
    expect(profile.phone).toBe("2020-2024");
  });

  test("opposite offsets are different, even with the same hour", async () => {
    const { candidates } = await importReadings(
      {
        identity_summary: [
          ["location", "timeZone", "UTC+1", "Time zone: UTC+1"],
        ],
      },
      { savedZone: "UTC-1" },
    );
    expect(
      candidates.find((candidate) => candidate.target.key === "timeZone"),
    ).toMatchObject({
      value: "UTC+1",
      resolution: "needs_review",
    });
  });

  test.each([
    ["€85,000", "eur", 85000, "EUR"],
    ["€85,000", "€", 85000, "EUR"],
    ["£75,000", "£", 75000, "GBP"],
    ["CHF 105’000", "CHF", 105000, "CHF"],
    ["240 000 PLN", "PLN", 240000, "PLN"],
    ["INR 24 Lacs", "INR", 2400000, "INR"],
    ["USD 110,000 ($)", "USD", 110000, "USD"],
  ] as const)(
    "persists the model's amount for %j (%s) without a redundant status",
    async (note, currency, minimum, code) => {
      const { searchPreferences } = await importReadings({
        identity_summary: [
          [
            "search_preferences",
            "compensation",
            { minimum, interval: "year", currency },
            `Minimum salary: ${note}`,
          ],
        ],
      });
      expect(searchPreferences).toMatchObject({
        salaryCurrency: code,
        compensation: { minimum, currency: code, currencyStatus: "explicit" },
        minimumSalaryUsd: currency === "USD" ? minimum : null,
      });
    },
  );

  test.each([null, "$"])(
    "keeps an ambiguous dollar amount unresolved (%j)",
    async (currency) => {
      const { searchPreferences, profileSetupState } = await importReadings({
        identity_summary: [
          [
            "search_preferences",
            "compensation",
            { minimum: 90000, currency },
            "Minimum: $90,000",
          ],
        ],
      });
      expect(searchPreferences).toMatchObject({
        salaryCurrency: null,
        compensation: {
          minimum: 90000,
          currency: null,
          currencyStatus: "needs_clarification",
        },
        minimumSalaryUsd: null,
      });
      expect(
        profileSetupState.reviewItems.find(
          (item) => item.target.key === "salaryCurrency",
        )?.status,
      ).toBe("pending");
    },
  );

  test("uses the separate pay currency from the same reading", async () => {
    const line = "Minimum CHF 120,000, previous salary €85,000";
    const { searchPreferences } = await importReadings({
      identity_summary: [
        ["search_preferences", "compensation", { minimum: 120000 }, line],
        ["search_preferences", "salaryCurrency", "CHF", line],
      ],
    });
    expect(searchPreferences.compensation).toMatchObject({
      minimum: 120000,
      currency: "CHF",
      currencyStatus: "explicit",
    });
  });

  test("preserves employment dates, ongoing status and original employer names", async () => {
    const { profile } = await importReadings({
      experience: [
        [
          "experience",
          "record",
          {
            companyName: "Prishtinë Çipa",
            title: "Analyst",
            startDate: "03/2021",
            endDate: "Present",
          },
          "Analyst | Prishtinë Çipa | 03/2021 – Present",
        ],
        [
          "experience",
          "record",
          {
            companyName: "Zürich Büro",
            title: "Researcher",
            startDate: "01.04.2020",
            endDate: "31.08.2023",
          },
          "Researcher | Zürich Büro | 01.04.2020 - 31.08.2023",
        ],
        [
          "experience",
          "record",
          {
            companyName: "München Atelier",
            title: "Berater",
            startDate: "Mär 2022",
            endDate: "Heute",
            isCurrent: true,
          },
          "Berater | München Atelier | Mär 2022 – Heute",
        ],
        [
          "experience",
          "record",
          {
            companyName: "Łódź Labor",
            title: "Entwickler",
            startDate: "Okt 2019",
            endDate: "Dez 2021",
          },
          "Entwickler | Łódź Labor | Okt 2019 – Dez 2021",
        ],
        [
          "experience",
          "record",
          {
            companyName: "São Paulo Oficina",
            title: "Designer",
            startDate: 2016,
            endDate: 2018,
          },
          "Designer | São Paulo Oficina | 2016 – 2018",
        ],
      ],
    });
    expect(profile.experiences).toMatchObject([
      {
        companyName: "Prishtinë Çipa",
        startDate: "2021-03",
        endDate: null,
        isCurrent: true,
      },
      {
        companyName: "Zürich Büro",
        startDate: "2020-04",
        endDate: "2023-08",
        isCurrent: false,
      },
      {
        companyName: "München Atelier",
        startDate: "Mär 2022",
        endDate: null,
        isCurrent: true,
      },
      {
        companyName: "Łódź Labor",
        startDate: "Okt 2019",
        endDate: "Dez 2021",
        isCurrent: false,
      },
      {
        companyName: "São Paulo Oficina",
        startDate: "2016",
        endDate: "2018",
        isCurrent: false,
      },
    ]);
  });

  test("a current role does not inherit an obsolete end date from another reading or a saved card", async () => {
    const role = {
      companyName: "Zürich Büro",
      title: "Designer",
      startDate: "2021-03",
    };
    const line = "Designer | Zürich Büro | 03/2021 – Present";
    const { profile, candidates, searchPreferences } = await importReadings({
      experience: [
        [
          "experience",
          "record",
          { ...role, isCurrent: true, achievements: ["Built prototypes."] },
          line,
        ],
        ["experience", "record", { ...role, endDate: "2023-01" }, line],
      ],
    });
    expect(profile.experiences).toMatchObject([
      { isCurrent: true, endDate: null },
    ]);
    const updated = applyResolvedResumeImportCandidatesToWorkspace({
      profile: {
        ...profile,
        experiences: profile.experiences.map((entry) => ({
          ...entry,
          endDate: "2023-01",
          isCurrent: false,
        })),
      },
      searchPreferences,
      candidates: candidates.map((entry) =>
        entry.target.section === "experience"
          ? {
              ...entry,
              target: { ...entry.target, recordId: profile.experiences[0]!.id },
            }
          : entry,
      ),
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: "Synthetic model",
      analysisWarnings: [],
    });
    expect(updated.profile.experiences).toMatchObject([
      { isCurrent: true, endDate: null },
    ]);
  });

  test.each(["pdf", "docx", "plain_text"] as const)(
    "keeps grouped skills and both named websites in %s",
    async (format) => {
      const line =
        "Languages: TypeScript, Go | Frameworks: React, Next.js | Cloud: AWS, Docker";
      const languages = ["TypeScript", "Go", "React", "Next.js"];
      const tools = ["AWS", "Docker"];
      const { profile } = await importReadings(
        {
          identity_summary: [
            [
              "contact",
              "portfolioUrl",
              "https://portfolio.example.test/work",
              "Portfolio: https://portfolio.example.test/work",
            ],
            [
              "contact",
              "personalWebsiteUrl",
              "alexrivera.dev",
              "Web: alexrivera.dev",
            ],
          ],
          background: [
            ["skill", "skillGroups.languagesAndFrameworks", languages, line],
            ["skill", "skillGroups.tools", tools, line],
          ],
        },
        { format },
      );
      expect(profile).toMatchObject({
        portfolioUrl: "https://portfolio.example.test/work",
        personalWebsiteUrl: "https://alexrivera.dev/",
        skillGroups: { languagesAndFrameworks: languages, tools },
      });
      expect(profile.skills).toEqual(
        expect.arrayContaining([...languages, ...tools]),
      );
      expect(profile.links).toHaveLength(2);
    },
  );
});

function literal(fullText: string, key: string) {
  return extractLiteralCandidates(
    "synthetic",
    createTestBundle({ fullText }),
    "2026-12-01T00:00:00.000Z",
  ).find((candidate) => candidate.target.key === key);
}

describe("offline resume import", () => {
  test("keeps a qualified website alongside framework names and an international contact line", () => {
    const text =
      "Štefan Ëma Çelik\nReact | Next.js | https://example.test\n+49 (0) 89 555-0102";
    expect(literal(text, "personalWebsiteUrl")?.value).toBe(
      "https://example.test",
    );
  });

  test.each(headers)(
    "preserves %s and the Unicode header for %s",
    (phone, location) => {
      const text = [
        "Štefan Ëma Çelik",
        location,
        phone,
        "01.04.2020 - 31.08.2023",
      ].join("\n");
      expect(literal(text, "phone")?.value).toBe(phone);
      expect(literal(text, "fullName")?.value).toBe("Štefan Ëma Çelik");
      expect(literal(text, "currentLocation")?.value).toBe(location);
    },
  );

  test.each([
    "01.04.2020 - 31.08.2023",
    "01.04.2020 – 31.08.2023",
    "03.2021 – 12.2023",
  ])("does not import %s as a phone", (dates) => {
    expect(literal(`Experience\n${dates}`, "phone")).toBeUndefined();
  });

  test("keeps every category when all skills occupy one line", async () => {
    const seed = createSeed();
    seed.profile = createFreshStartCandidateProfile();
    const fullText = [
      "Alex Rivera",
      "alex@example.test",
      "Skills",
      "Languages: TypeScript, Go | Frameworks: React, Next.js | Cloud: AWS, Docker",
    ].join("\n");
    const { profileWork } = createProfileServiceHarness({ seed });
    const { profile } = await profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        id: "offline",
        fileName: "offline.txt",
        textContent: fullText,
      },
      documentBundle: {
        ...createTestBundle({ fullText, primaryParserKind: "plain_text" }),
        sourceFileKind: "plain_text",
      },
    });
    expect(profile.skills).toEqual([
      "TypeScript",
      "Go",
      "React",
      "Next.js",
      "AWS",
      "Docker",
    ]);
    expect(profile.skillGroups).toMatchObject({
      languagesAndFrameworks: ["TypeScript", "Go", "React", "Next.js"],
      tools: ["AWS", "Docker"],
    });
  });

  test.each([
    "alexrivera.dev",
    "Web: alexrivera.dev",
    "Web: https://alexrivera.dev",
  ])("keeps %s distinct from a preceding portfolio", (web) => {
    const text = `Alex Rivera\nPortfolio: https://portfolio.example.test/work\n${web}\nSkills\nNext.js`;
    expect(literal(text, "personalWebsiteUrl")?.value).toBe(
      "https://alexrivera.dev",
    );
    expect(literal(text, "portfolioUrl")?.value).toBe(
      "https://portfolio.example.test/work",
    );
  });

  test("extracts a second distinct phone and secondary email offline while deduplicating repeats", () => {
    const text = [
      "Nadia Lindholm",
      "Copenhagen, Denmark",
      "nadia.lindholm@example.test | NADIA.LINDHOLM@EXAMPLE.TEST | nadia.alt@example.test",
      "+45 31 55 01 42 | (+45) 31-55-01-42 | Backup: +49 170 555 0198",
      "Experience",
      "01.04.2020 - 31.08.2023",
    ].join("\n");
    expect(literal(text, "email")?.value).toBe("nadia.lindholm@example.test");
    expect(literal(text, "secondaryEmail")?.value).toBe(
      "nadia.alt@example.test",
    );
    expect(literal(text, "phone")?.value).toBe("+45 31 55 01 42");
    expect(literal(text, "backupPhone")?.value).toBe("+49 170 555 0198");
  });

  test("does not propose an employer's contact information as a backup", () => {
    const text = [
      "Nadia Lindholm",
      "Nadia@example.test | +45 31 55 01 42",
      "Experience",
      "Example Studio, support team",
      "team@example.test | +49 170 555 0198",
    ].join("\n");
    expect(literal(text, "email")?.value).toBe("Nadia@example.test");
    expect(literal(text, "secondaryEmail")).toBeUndefined();
    expect(literal(text, "backupPhone")).toBeUndefined();
  });

  test("persists inferred timeZone, inferred EUR currency over first-run USD default, backupPhone, secondaryEmail, pay and location across SQLite restart", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-cv-import-restart-"));
    const dbPath = path.join(dir, "job-finder.sqlite");
    const store = openJobStore(dbPath);
    try {
      const seed = createSeed();
      seed.profile = createFreshStartCandidateProfile();
      seed.profileSetupState = ProfileSetupStateSchema.parse({});
      seed.searchPreferences = JobSearchPreferencesSchema.parse({
        workModes: [],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      });
      const contactEmailLine =
        "nadia.lindholm@example.test | nadia.alt@example.test";
      const contactPhoneLine = "+45 31 55 01 42 | Backup: +49 170 555 0198";
      const fullText = [
        "Nadia Lindholm",
        "Senior Backend Engineer",
        "Copenhagen, Denmark",
        "Address: Bredgade 45, Apt 2, 1260",
        contactEmailLine,
        contactPhoneLine,
        "Minimum salary: EUR 85,000 per year",
      ].join("\n");
      const documentBundle = {
        ...createTestBundle({ fullText, primaryParserKind: "pdfjs_text" }),
        sourceFileKind: "pdf" as const,
      };
      const base = createAiClient();
      const stageReadings: Partial<Record<ResumeImportTextStage, Reading[]>> = {
        identity_summary: [
          ["identity", "fullName", "Nadia Lindholm", "Nadia Lindholm"],
          [
            "identity",
            "headline",
            "Senior Backend Engineer",
            "Senior Backend Engineer",
          ],
          [
            "contact",
            "email",
            "nadia.lindholm@example.test",
            contactEmailLine,
          ],
          [
            "contact",
            "secondaryEmail",
            "nadia.alt@example.test",
            contactEmailLine,
          ],
          ["contact", "phone", "+45 31 55 01 42", contactPhoneLine],
          ["contact", "backupPhone", "+49 170 555 0198", contactPhoneLine],
          [
            "location",
            "currentLocation",
            "Copenhagen, Denmark",
            "Copenhagen, Denmark",
          ],
          ["location", "currentCity", "Copenhagen", "Copenhagen, Denmark"],
          ["location", "currentRegion", null, "Copenhagen, Denmark"],
          ["location", "currentCountry", "Denmark", "Copenhagen, Denmark"],
          [
            "location",
            "streetAddress",
            "Bredgade 45, Apt 2",
            "Address: Bredgade 45, Apt 2, 1260",
          ],
          ["location", "postalCode", "1260", "Address: Bredgade 45, Apt 2, 1260"],
          [
            "location",
            "timeZone",
            "Europe/Copenhagen",
            "Copenhagen, Denmark",
          ],
          [
            "search_preferences",
            "compensation",
            {
              minimum: 85000,
              maximum: null,
              interval: "year",
              currency: "EUR",
              currencyStatus: "explicit",
              basis: null,
              taxBasis: null,
            },
            "Minimum salary: EUR 85,000 per year",
          ],
          [
            "search_preferences",
            "salaryCurrency",
            "EUR",
            "Minimum salary: EUR 85,000 per year",
          ],
        ],
      };

      const { profileWork } = createProfileServiceHarness({
        seed,
        store,
        aiClient: {
          ...base,
          getStatus: () => ({ ...base.getStatus(), kind: "openai_compatible" }),
          extractResumeImportStage: ({ stage, documentBundle: bundle }) =>
            Promise.resolve({
              stage,
              analysisProviderKind: "openai_compatible",
              analysisProviderLabel: "Synthetic model",
              notes: [],
              candidates: (stageReadings[stage] ?? []).map(
                ([section, key, value, line]) =>
                  createStageCandidate({
                    target: { section, key, recordId: null },
                    label: key,
                    value,
                    sourceBlockIds: bundle.blocks
                      .filter((block) => block.text === line)
                      .map((block) => block.id),
                    confidence: 0.96,
                    recommendation: "auto_apply",
                  }),
              ),
            }),
        },
      });

      await profileWork.runResumeImport({
        baseResume: {
          ...seed.profile.baseResume,
          id: "nadia_pdf",
          fileName: "nadia-lindholm-synthetic.pdf",
          textContent: fullText,
        },
        documentBundle,
      });
      await profileWork.refreshProfileSetup();

      // Simulate user review/save before restart.
      const beforeRestart = await profileWork.read();
      await profileWork.saveProfile(beforeRestart.profile);
      await profileWork.saveSearchPreferences(beforeRestart.searchPreferences);
      store.db.close();

      const reopened = openJobStore(dbPath);
      try {
        const reopenedRepo = createJobFinderRepository(reopened);
        const persistedProfile = await reopenedRepo.getProfile();
        const persistedPrefs = await reopenedRepo.getSearchPreferences();

        expect(persistedProfile).toMatchObject({
          fullName: "Nadia Lindholm",
          email: "nadia.lindholm@example.test",
          secondaryEmail: "nadia.alt@example.test",
          phone: "+45 31 55 01 42",
          backupPhone: "+49 170 555 0198",
          timeZone: "Europe/Copenhagen",
          currentLocation: "Copenhagen, Denmark",
          currentCity: "Copenhagen",
          currentRegion: null,
          currentCountry: "Denmark",
          streetAddress: "Bredgade 45, Apt 2",
          postalCode: "1260",
        });
        expect(persistedPrefs).toMatchObject({
          salaryCurrency: "EUR",
          minimumSalaryUsd: null,
          targetSalaryUsd: null,
          compensation: {
            minimum: 85000,
            maximum: null,
            interval: "year",
            currency: "EUR",
            currencyStatus: "explicit",
          },
        });
      } finally {
        reopened.db.close();
      }
    } finally {
      if (store.db.isOpen) store.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applies inferred salaryCurrency and timeZone on a fresh profile without pay amounts, and preserves explicit prior choices on re-import", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-cv-inference-"));
    const dbPath = path.join(dir, "job-finder.sqlite");
    const store = openJobStore(dbPath);
    try {
      const seed = createSeed();
      seed.profile = createFreshStartCandidateProfile();
      seed.profileSetupState = ProfileSetupStateSchema.parse({});
      seed.searchPreferences = JobSearchPreferencesSchema.parse({
        workModes: [],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      });
      // Confirm first-run schema default starts with salaryCurrency: "USD" and unset compensation.
      expect(seed.searchPreferences.salaryCurrency).toBe("USD");
      expect(seed.searchPreferences.compensation.currencyStatus).toBe("needs_clarification");

      const emailLine = "marta.kovalenko@example.test | marta.work@example.test";
      const phoneLine = "+49 30 5550 1842 | Backup: +48 500 555 014";
      const fullText = [
        "Marta Kovalenko",
        "Berlin, Germany",
        emailLine,
        phoneLine,
      ].join("\n");
      const documentBundle = {
        ...createTestBundle({ fullText, primaryParserKind: "pdfjs_text" }),
        sourceFileKind: "pdf" as const,
      };
      const base = createAiClient();
      const stageReadings: Partial<Record<ResumeImportTextStage, Reading[]>> = {
        identity_summary: [
          ["identity", "fullName", "Marta Kovalenko", "Marta Kovalenko"],
          ["contact", "email", "marta.kovalenko@example.test", emailLine],
          ["contact", "secondaryEmail", "marta.work@example.test", emailLine],
          ["contact", "phone", "+49 30 5550 1842", phoneLine],
          ["contact", "backupPhone", "+48 500 555 014", phoneLine],
          ["location", "currentLocation", "Berlin, Germany", "Berlin, Germany"],
          ["location", "currentCity", "Berlin", "Berlin, Germany"],
          ["location", "currentRegion", null, "Berlin, Germany"],
          ["location", "currentCountry", "Germany", "Berlin, Germany"],
          ["location", "timeZone", "Europe/Berlin", "Berlin, Germany"],
          ["search_preferences", "salaryCurrency", "EUR", "Berlin, Germany"],
        ],
      };

      const { profileWork } = createProfileServiceHarness({
        seed,
        store,
        aiClient: {
          ...base,
          getStatus: () => ({ ...base.getStatus(), kind: "openai_compatible" }),
          extractResumeImportStage: ({ stage, documentBundle: bundle }) =>
            Promise.resolve({
              stage,
              analysisProviderKind: "openai_compatible",
              analysisProviderLabel: "Synthetic model",
              notes: [],
              candidates: (stageReadings[stage] ?? []).map(
                ([section, key, value, line]) =>
                  createStageCandidate({
                    target: { section, key, recordId: null },
                    label: key,
                    value,
                    sourceBlockIds: bundle.blocks
                      .filter((block) => block.text === line)
                      .map((block) => block.id),
                    confidence: 0.94,
                    recommendation:
                      key === "timeZone" || key === "salaryCurrency"
                        ? "needs_review"
                        : "auto_apply",
                  }),
              ),
            }),
        },
      });

      const first = await profileWork.runResumeImport({
        baseResume: {
          ...seed.profile.baseResume,
          id: "marta_pdf_1",
          fileName: "marta-kovalenko-inference-synthetic.pdf",
          textContent: fullText,
        },
        documentBundle,
      });
      expect(first.profile.timeZone).toBe("Europe/Berlin");
      expect(first.profile.backupPhone).toBe("+48 500 555 014");
      expect(first.profile.secondaryEmail).toBe("marta.work@example.test");
      expect(first.searchPreferences.salaryCurrency).toBe("EUR");
      expect(first.searchPreferences.compensation).toMatchObject({
        minimum: null,
        maximum: null,
        currency: "EUR",
        currencyStatus: "explicit",
      });

      // Save explicit prior user choices, then re-import: explicit choices stay intact.
      await profileWork.saveProfile({
        ...first.profile,
        backupPhone: "+44 7700 900999",
        timeZone: "UTC",
      });
      await profileWork.saveSearchPreferences(
        JobSearchPreferencesSchema.parse({
          ...first.searchPreferences,
          salaryCurrency: "GBP",
          compensation: {
            ...first.searchPreferences.compensation,
            currency: "GBP",
            currencyStatus: "explicit",
          },
        }),
      );

      const second = await profileWork.runResumeImport({
        baseResume: {
          ...seed.profile.baseResume,
          id: "marta_pdf_2",
          fileName: "marta-kovalenko-inference-synthetic-v2.pdf",
          textContent: `${fullText}\nUpdated`,
        },
        documentBundle: {
          ...documentBundle,
          id: "bundle_marta_2",
          runId: "run_marta_2",
        },
      });
      expect(second.profile.backupPhone).toBe("+44 7700 900999");
      expect(second.profile.timeZone).toBe("UTC");
      expect(second.searchPreferences.salaryCurrency).toBe("GBP");
      expect(second.searchPreferences.compensation.currency).toBe("GBP");

      store.db.close();
      const reopened = openJobStore(dbPath);
      try {
        const repo = createJobFinderRepository(reopened);
        expect((await repo.getProfile()).backupPhone).toBe("+44 7700 900999");
        expect((await repo.getProfile()).timeZone).toBe("UTC");
        expect((await repo.getSearchPreferences()).salaryCurrency).toBe("GBP");
      } finally {
        reopened.db.close();
      }
    } finally {
      if (store.db.isOpen) store.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
