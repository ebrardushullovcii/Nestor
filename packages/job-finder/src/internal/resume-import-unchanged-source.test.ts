import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  type CandidateProfile,
  type ResumeImportTextStage,
  type ResumeSourceDocument,
} from "@nestor/contracts";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import {
  createAiClient,
  createFreshStartSeedProfile,
  createProfileServiceHarness,
  createSeed,
} from "../profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";

type StageOutputs = Partial<
  Record<ResumeImportTextStage, ReturnType<typeof createStageCandidate>[]>
>;

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function freshSeed() {
  const fresh: CandidateProfile = {
    ...createFreshStartSeedProfile(),
    experiences: [],
    projects: [],
    links: [],
    education: [],
    certifications: [],
    proofBank: [],
    skills: [],
    spokenLanguages: [],
  };
  return { ...createSeed(), profile: fresh };
}

function resumeFile(
  seed: ReturnType<typeof createSeed>,
  input: {
    id: string;
    fileName: string;
    textContent: string;
    digest?: string | null;
  },
): ResumeSourceDocument {
  return {
    ...seed.profile.baseResume,
    id: input.id,
    fileName: input.fileName,
    storagePath: `/tmp/${input.id}_${input.fileName}`,
    sha256:
      input.digest === undefined ? sha256(input.textContent) : input.digest,
    textContent: input.textContent,
    extractionStatus: "not_started",
    lastAnalyzedAt: null,
  };
}

function scriptedModel(
  outputs: StageOutputs | (() => StageOutputs),
  modelName = "scripted-model-v1",
): JobFinderAiClient {
  const ai = createAiClient();
  const current = () => (typeof outputs === "function" ? outputs() : outputs);
  return {
    ...ai,
    getStatus: () => ({
      ...ai.getStatus(),
      kind: "openai_compatible",
      model: modelName,
      label: `Scripted (${modelName})`,
    }),
    extractResumeImportStage: (input) =>
      Promise.resolve({
        stage: input.stage,
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: `Scripted (${modelName})`,
        candidates: current()[input.stage] ?? [],
        notes: [],
      }),
  };
}

function said(
  bundle: ReturnType<typeof createTestBundle>,
  section: Parameters<typeof createStageCandidate>[0]["target"]["section"],
  key: string,
  value: Parameters<typeof createStageCandidate>[0]["value"],
  recordId: string | null = null,
) {
  return createStageCandidate({
    target: { section, key, recordId },
    label: key,
    value,
    confidence: 0.96,
    overall: 0.96,
    recommendation: "auto_apply",
    sourceBlockIds: [bundle.blocks[0]!.id],
  });
}

const MESSY_SOURCE_TEXT = [
  "WIECZOREK-HALE, Tom",
  "Data Engineer / Analytics Engineer",
  "tom.wh@mail.example | +31 10 555 0147 | Rotterdam, NL | https://github.example/twh-data",
  "",
  "SKILLS",
  "python, SQL, dbt, Airflow, Spark, basic, JS, adv., TALEN / LANGUAGES, CERTS, 2023, LOOKING FOR",
  "",
  "EXPERIENCE",
  "Senior Data Engineer — Havenlijn Logistics",
  "Sep 2022 – Present",
  "- Rebuilt shipment ETA pipeline (Airflow -> dbt + Spark), cut nightly run from 5h to 40m.",
  "",
  "Bartender — De Gouden Kroon",
  "Jun 2016 – Aug 2019",
  "- Part-time hospitality work while studying.",
  "",
  "CERTIFICATIONS",
  "Legacy Spreadsheet Certificate — Old Institute (2018)",
  "dbt Analytics Engineering — dbt Labs (2023)",
  "",
  "PROJECTS",
  "Old Toy Scraper",
  "- Small weekend script from university.",
  "https://example.test/toy-scraper",
  "",
  "LANGUAGES",
  "Dutch - native",
  "English - fluent",
  "German - basic",
].join("\n");

const CLEAN_MODEL_SOURCE_TEXT = [
  "Tom Wieczorek-Hale",
  "Data Engineer / Analytics Engineer",
  "tom.wh@mail.example | +31 10 555 0147 | Rotterdam, Netherlands | https://portfolio.example/twh",
  "Summary: Builds reliable logistics and retail analytics pipelines.",
  "Skills: Python, SQL, dbt, Airflow, basic, JS, adv., TALEN / LANGUAGES, CERTS, 2023, LOOKING FOR",
  "Experience: Senior Data Engineer at Havenlijn Logistics (2022-09 - Present); Bartender at De Gouden Kroon (2016-06 - 2019-08)",
  "Certifications: Legacy Spreadsheet Certificate (2018); dbt Analytics Engineering (2023)",
  "Projects: Old Toy Scraper (https://example.test/toy-scraper)",
  "Languages: Dutch (Native), English (Fluent), German (Basic)",
].join("\n");

const JUNK_SKILLS = [
  "basic",
  "JS",
  "adv.",
  "TALEN / LANGUAGES",
  "CERTS",
  "2023",
  "LOOKING FOR",
];

function buildModelOutputs(
  bundle: ReturnType<typeof createTestBundle>,
): StageOutputs {
  return {
    identity_summary: [
      said(bundle, "identity", "fullName", "Tom Wieczorek-Hale"),
      said(
        bundle,
        "identity",
        "headline",
        "Data Engineer / Analytics Engineer",
      ),
      said(
        bundle,
        "identity",
        "summary",
        "Builds reliable logistics and retail analytics pipelines.",
      ),
      said(bundle, "contact", "email", "tom.wh@mail.example"),
      said(bundle, "contact", "phone", "+31 10 555 0147"),
      said(bundle, "contact", "portfolioUrl", "https://portfolio.example/twh"),
      said(bundle, "location", "currentLocation", "Rotterdam, Netherlands"),
      said(bundle, "search_preferences", "targetRoles", [
        "Data Engineer",
        "Analytics Engineer",
      ]),
    ],
    experience: [
      said(
        bundle,
        "experience",
        "record",
        {
          companyName: "Havenlijn Logistics",
          title: "Senior Data Engineer",
          startDate: "2022-09",
          endDate: null,
          isCurrent: true,
          achievements: ["Rebuilt shipment ETA pipeline."],
        },
        "exp_havenlijn",
      ),
      said(
        bundle,
        "experience",
        "record",
        {
          companyName: "De Gouden Kroon",
          title: "Bartender",
          startDate: "2016-06",
          endDate: "2019-08",
          isCurrent: false,
          achievements: ["Part-time hospitality work while studying."],
        },
        "exp_kroon",
      ),
    ],
    background: [
      said(bundle, "skill", "skills", [
        "Python",
        "SQL",
        "dbt",
        "Airflow",
        ...JUNK_SKILLS,
      ]),
      said(bundle, "skill", "skillGroups.tools", ["Airflow", "Old Tool"]),
      said(
        bundle,
        "certification",
        "record",
        {
          name: "Legacy Spreadsheet Certificate",
          issuer: "Old Institute",
          issueDate: "2018",
        },
        "cert_old",
      ),
      said(
        bundle,
        "certification",
        "record",
        {
          name: "dbt Analytics Engineering",
          issuer: "dbt Labs",
          issueDate: "2023",
        },
        "cert_dbt",
      ),
      said(
        bundle,
        "project",
        "record",
        {
          name: "Old Toy Scraper",
          summary: "Small weekend script from university.",
          projectUrl: "https://example.test/toy-scraper",
        },
        "project_toy",
      ),
      said(
        bundle,
        "link",
        "record",
        {
          label: "Toy Scraper",
          url: "https://example.test/toy-scraper",
          kind: "website",
        },
        "link_toy",
      ),
      said(
        bundle,
        "language",
        "record",
        { language: "Dutch", proficiency: "Native" },
        "lang_nl",
      ),
      said(
        bundle,
        "language",
        "record",
        { language: "German", proficiency: "Basic" },
        "lang_de",
      ),
    ],
  };
}

describe("unchanged-source resume reimport keeps manual corrections", () => {
  test("an unresolved suggestion survives a renamed copy, then a dismissal sticks on every reimport", async () => {
    const seed = freshSeed();
    seed.profile.headline = "My saved headline";
    seed.profile.email = "tom.wh@mail.example";
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const aiClient = scriptedModel({
      identity_summary: [
        said(bundle, "identity", "fullName", "Tom Wieczorek-Hale"),
        said(
          bundle,
          "identity",
          "headline",
          "Data Engineer / Analytics Engineer",
        ),
      ],
    });
    const extract = vi.spyOn(aiClient, "extractResumeImportStage");
    const { profileWork, repository } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const upload = (id: string) =>
      profileWork.runResumeImport({
        baseResume: resumeFile(seed, {
          id,
          fileName: id + ".pdf",
          textContent: CLEAN_MODEL_SOURCE_TEXT,
        }),
        documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
      });
    const pending = async () =>
      (await repository.getProfileSetupState()).reviewItems.filter(
        (item) => item.target.key === "headline" && item.status === "pending",
      );
    await upload("original");
    await profileWork.refreshProfileSetup();
    expect(await pending()).toHaveLength(1);
    const firstCount = extract.mock.calls.length;
    const second = await upload("renamed");
    await profileWork.refreshProfileSetup();
    const pendingCopy = await pending();
    expect(pendingCopy).toHaveLength(1);
    expect(pendingCopy[0]?.sourceRunId).toBe(second.latestResumeImportRun?.id);
    expect(second.profile.headline).toBe("My saved headline");
    expect(second.latestResumeImportRun?.status).toBe("review_ready");
    await profileWork.applyProfileSetupReviewAction(
      pendingCopy[0]!.id,
      "dismiss",
    );
    for (const id of ["after-dismiss", "second-copy"]) {
      const next = await upload(id);
      await profileWork.refreshProfileSetup();
      expect(next.profile.headline).toBe("My saved headline");
      expect(await pending()).toHaveLength(0);
      expect(next.latestResumeImportRun?.analysisCacheHit).toBe(true);
    }
    expect(extract).toHaveBeenCalledTimes(firstCount);
  });

  test("changing extraction models preserves both pending questions and decisions on cached copies", async () => {
    const seed = freshSeed();
    seed.profile.headline = "My saved headline";
    seed.profile.email = "tom.wh@mail.example";
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const outputs = {
      identity_summary: [
        said(bundle, "identity", "fullName", "Tom Wieczorek-Hale"),
        said(
          bundle,
          "identity",
          "headline",
          "Data Engineer / Analytics Engineer",
        ),
      ],
    };
    const aiClient = scriptedModel(outputs);
    const { profileWork, repository } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const upload = async (id: string, model: string, cached = false) => {
      const modelClient = scriptedModel(outputs, model);
      aiClient.getStatus = () => modelClient.getStatus();
      const result = await profileWork.runResumeImport({
        baseResume: resumeFile(seed, {
          id,
          fileName: id + ".pdf",
          textContent: CLEAN_MODEL_SOURCE_TEXT,
        }),
        documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
      });
      await profileWork.refreshProfileSetup();
      expect(result.profile.headline).toBe("My saved headline");
      expect(result.latestResumeImportRun?.analysisCacheHit).toBe(cached);
      const runId = result.latestResumeImportRun!.id;
      const current = (
        await repository.listResumeImportFieldCandidates({ runId })
      ).filter(
        (c) => c.target.key === "headline" && c.resolution === "needs_review",
      );
      const items = (
        await repository.getProfileSetupState()
      ).reviewItems.filter(
        (item) => item.target.key === "headline" && item.status === "pending",
      );
      expect(items.map((i) => i.sourceRunId)).toEqual(current.map(() => runId));
      return items;
    };
    expect(await upload("initial", "first")).toHaveLength(1);
    expect(await upload("upgraded", "second")).toHaveLength(1);
    const pending = await upload("same-model-copy", "second", true);
    expect(pending).toHaveLength(1);
    await profileWork.applyProfileSetupReviewAction(pending[0]!.id, "dismiss");
    expect(await upload("after-dismiss", "third")).toHaveLength(0);
    expect(await upload("reused-old-model", "first", true)).toHaveLength(0);
  });

  test("deterministic path: byte-identical reimport (same name, renamed file, and after another import) keeps all removed skills, removed roles/records, cleared fields, and edits", async () => {
    const seed = freshSeed();
    const aiClient = createAiClient();
    const extractSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const digest = sha256(MESSY_SOURCE_TEXT);
    const bundle = createTestBundle({ fullText: MESSY_SOURCE_TEXT });

    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "resume_1",
        fileName: "p19-messy-roles.pdf",
        textContent: MESSY_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    const callsAfterFirst = extractSpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const imported = await repository.getProfile();
    const importedPrefs = await repository.getSearchPreferences();
    const junkSet = new Set(JUNK_SKILLS.map((s) => s.toLowerCase()));
    const removedSkills = imported.skills.filter((s) =>
      junkSet.has(s.trim().toLowerCase()),
    );
    expect(removedSkills.length).toBeGreaterThan(0);

    const correctedProfile = CandidateProfileSchema.parse({
      ...imported,
      phone: "+31 10 555 0199",
      headline: "Senior data engineer, logistics and retail analytics",
      portfolioUrl: null,
      currentCountry: "Netherlands",
      skills: [
        ...imported.skills.filter((s) => !junkSet.has(s.trim().toLowerCase())),
        "Data contracts",
      ],
      experiences: imported.experiences
        .filter(
          (e) => !/bartender|gouden kroon/i.test(`${e.title} ${e.companyName}`),
        )
        .map((e, i) =>
          i === 0 ? { ...e, title: "Senior Data Engineer (Logistics)" } : e,
        ),
      certifications: imported.certifications.filter(
        (c) => !/legacy spreadsheet/i.test(c.name ?? ""),
      ),
      projects: imported.projects.filter(
        (p) => !/toy scraper/i.test(p.name ?? ""),
      ),
      spokenLanguages: imported.spokenLanguages.filter(
        (l) => !/german/i.test(l.language),
      ),
    });
    const correctedPrefs = {
      ...importedPrefs,
      targetRoles: ["Lead Data Engineer", "Staff Analytics Engineer"],
    };
    await profileWork.saveProfileAndSearchPreferences(
      correctedProfile,
      correctedPrefs,
    );

    const beforeReimport = await repository.getProfile();
    const beforePrefs = await repository.getSearchPreferences();
    const originalRun = await repository.getLatestResumeImportRun();
    const undecided = await repository.listResumeImportFieldCandidates({
      runId: originalRun!.id,
      resolutions: ["needs_review", "abstained"],
    });
    const reviewDetails = (items: typeof undecided) =>
      items.map(({ target, value, resolution }) => ({
        target,
        value,
        resolution,
      }));
    expect(undecided.map(({ target }) => target.key)).toEqual(["summary"]);

    for (const [id, fileName] of [
      ["resume_2", "p19-messy-roles.pdf"],
      ["resume_3", "p19-messy-roles (1).pdf"],
    ] as const) {
      const snapshot = await profileWork.runResumeImport({
        baseResume: resumeFile(seed, {
          id,
          fileName,
          textContent: MESSY_SOURCE_TEXT,
          digest,
        }),
        documentBundle: createTestBundle({ fullText: MESSY_SOURCE_TEXT }),
      });

      expect(extractSpy).toHaveBeenCalledTimes(callsAfterFirst);
      expect(snapshot.latestResumeImportRun).toMatchObject({
        status: "applied",
        analysisCacheHit: true,
      });
      expect(snapshot.latestResumeImportRun?.timing?.textBranchMs).toBe(0);
      expect(snapshot.profile.baseResume.fileName).toBe(fileName);
      expect(snapshot.profile.skills).toEqual(beforeReimport.skills);
      expect(
        snapshot.profile.skills.some((s) =>
          junkSet.has(s.trim().toLowerCase()),
        ),
      ).toBe(false);
      expect(snapshot.profile.skills).toContain("Data contracts");
      expect(snapshot.profile.phone).toBe("+31 10 555 0199");
      expect(snapshot.profile.headline).toBe(
        "Senior data engineer, logistics and retail analytics",
      );
      expect(snapshot.profile.portfolioUrl).toBeNull();
      expect(snapshot.profile.currentCountry).toBe("Netherlands");
      expect(snapshot.profile.experiences).toEqual(beforeReimport.experiences);
      expect(snapshot.profile.certifications).toEqual(
        beforeReimport.certifications,
      );
      expect(snapshot.profile.projects).toEqual(beforeReimport.projects);
      expect(snapshot.profile.spokenLanguages).toEqual(
        beforeReimport.spokenLanguages,
      );
      expect(snapshot.searchPreferences.targetRoles).toEqual(
        beforePrefs.targetRoles,
      );

      const openCandidates = await repository.listResumeImportFieldCandidates({
        runId: snapshot.latestResumeImportRun!.id,
        resolutions: ["needs_review", "abstained"],
      });
      expect(reviewDetails(openCandidates)).toEqual(reviewDetails(undecided));
    }
  });

  test("model + cache path: byte-identical reimport (same name and renamed file) skips model calls and preserves removed skills, skillGroups, roles, certs, projects, links, languages, and cleared scalars", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const aiClient = scriptedModel(() => buildModelOutputs(bundle));
    const extractSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "model_resume_1",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    const callsAfterFirst = extractSpy.mock.calls.length;
    expect(callsAfterFirst).toBe(4);
    expect(first.profile.skills).toEqual(expect.arrayContaining(JUNK_SKILLS));
    expect(first.profile.experiences).toHaveLength(2);
    expect(first.profile.certifications).toHaveLength(2);
    expect(first.profile.projects).toHaveLength(1);
    expect(first.profile.spokenLanguages).toHaveLength(2);

    const junkSet = new Set(JUNK_SKILLS.map((s) => s.toLowerCase()));
    const edited = CandidateProfileSchema.parse({
      ...first.profile,
      phone: null,
      summary: null,
      portfolioUrl: null,
      headline: "Staff Data Engineer",
      skills: [
        ...first.profile.skills.filter(
          (s) => !junkSet.has(s.trim().toLowerCase()),
        ),
        "Data contracts",
      ],
      skillGroups: {
        ...first.profile.skillGroups,
        tools: ["Airflow"],
      },
      experiences: first.profile.experiences
        .filter((e) => e.companyName !== "De Gouden Kroon")
        .map((e) => ({ ...e, title: "Staff Data Engineer" })),
      certifications: first.profile.certifications.filter(
        (c) => c.name !== "Legacy Spreadsheet Certificate",
      ),
      projects: [],
      links: [],
      spokenLanguages: first.profile.spokenLanguages.filter(
        (l) => l.language !== "German",
      ),
    });
    await profileWork.saveProfileAndSearchPreferences(edited, {
      ...first.searchPreferences,
      targetRoles: ["Staff Data Engineer"],
    });

    for (const [id, fileName] of [
      ["model_resume_2", "tom-cv.pdf"],
      ["model_resume_3", "tom-cv (1).pdf"],
    ] as const) {
      const reimported = await profileWork.runResumeImport({
        baseResume: resumeFile(seed, {
          id,
          fileName,
          textContent: CLEAN_MODEL_SOURCE_TEXT,
          digest,
        }),
        documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
      });

      expect(extractSpy).toHaveBeenCalledTimes(callsAfterFirst);
      expect(reimported.latestResumeImportRun).toMatchObject({
        status: "applied",
        analysisCacheHit: true,
        analysisCacheSourceRunId: first.latestResumeImportRun?.id,
      });
      expect(reimported.profile.baseResume.fileName).toBe(fileName);
      expect(reimported.profile.phone).toBeNull();
      expect(reimported.profile.summary).toBeNull();
      expect(reimported.profile.portfolioUrl).toBeNull();
      expect(reimported.profile.headline).toBe("Staff Data Engineer");
      expect(reimported.profile.skills).toEqual([
        "Python",
        "SQL",
        "dbt",
        "Airflow",
        "Data contracts",
      ]);
      expect(reimported.profile.skillGroups.tools).toEqual(["Airflow"]);
      expect(
        reimported.profile.experiences.map((e) => [e.companyName, e.title]),
      ).toEqual([["Havenlijn Logistics", "Staff Data Engineer"]]);
      expect(reimported.profile.certifications.map((c) => c.name)).toEqual([
        "dbt Analytics Engineering",
      ]);
      expect(reimported.profile.projects).toEqual([]);
      expect(reimported.profile.links).toEqual([]);
      expect(reimported.profile.spokenLanguages.map((l) => l.language)).toEqual(
        ["Dutch"],
      );
      expect(reimported.searchPreferences.targetRoles).toEqual([
        "Staff Data Engineer",
      ]);

      const openCandidates = await repository.listResumeImportFieldCandidates({
        runId: reimported.latestResumeImportRun!.id,
        resolutions: ["needs_review", "abstained"],
      });
      expect(openCandidates).toEqual([]);
    }
  });

  test("model-result path when model upgrades on unchanged bytes: imports genuinely new facts while keeping user-removed skills, roles, certs, and cleared fields removed", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);

    let currentModel = "scripted-model-v1";
    const v1Outputs = (): StageOutputs => {
      const base = buildModelOutputs(bundle);
      return {
        ...base,
        // v1 missed fullName and missed Polder Labs role and Kafka skill
        identity_summary: (base.identity_summary ?? []).filter(
          (c) => c.target.key !== "fullName",
        ),
      };
    };
    const v2Outputs = (): StageOutputs => {
      const base = buildModelOutputs(bundle);
      return {
        ...base,
        experience: [
          ...(base.experience ?? []),
          said(
            bundle,
            "experience",
            "record",
            {
              companyName: "Polder Labs",
              title: "Analytics Engineer",
              startDate: "2019-09",
              endDate: "2022-08",
              isCurrent: false,
              achievements: ["Built retail forecasting marts."],
            },
            "exp_polder",
          ),
        ],
        background: [
          ...(base.background ?? []).map((c) =>
            c.target.section === "skill" && c.target.key === "skills"
              ? {
                  ...c,
                  value: [...(c.value as string[]), "Kafka"],
                }
              : c,
          ),
        ],
      };
    };

    const aiBase = createAiClient();
    const aiClient: JobFinderAiClient = {
      ...aiBase,
      getStatus: () => ({
        ...aiBase.getStatus(),
        kind: "openai_compatible",
        model: currentModel,
        label: `Scripted (${currentModel})`,
      }),
      extractResumeImportStage: (input) =>
        Promise.resolve({
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: `Scripted (${currentModel})`,
          candidates:
            (currentModel === "scripted-model-v1" ? v1Outputs() : v2Outputs())[
              input.stage
            ] ?? [],
          notes: [],
        }),
    };

    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "upgrade_resume_1",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    expect(first.profile.fullName).toBeNull();

    const junkSet = new Set(JUNK_SKILLS.map((s) => s.toLowerCase()));
    await profileWork.saveProfileAndSearchPreferences(
      CandidateProfileSchema.parse({
        ...first.profile,
        phone: null,
        headline: "Staff Data Engineer",
        skills: [
          ...first.profile.skills.filter(
            (s) => !junkSet.has(s.trim().toLowerCase()),
          ),
          "Data contracts",
        ],
        experiences: first.profile.experiences.filter(
          (e) => e.companyName !== "De Gouden Kroon",
        ),
        certifications: first.profile.certifications.filter(
          (c) => c.name !== "Legacy Spreadsheet Certificate",
        ),
      }),
      {
        ...first.searchPreferences,
        targetRoles: ["Staff Data Engineer"],
      },
    );

    // Upgrade the model and re-import the exact same bytes (under a new filename).
    currentModel = "scripted-model-v2";
    const second = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "upgrade_resume_2",
        fileName: "tom-cv-renamed.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });

    expect(second.latestResumeImportRun?.analysisCacheHit).toBe(false);
    // Genuinely new facts missed by v1 ARE imported by v2:
    expect(second.profile.fullName).toBe("Tom Wieczorek-Hale");
    expect(second.profile.skills).toContain("Kafka");
    expect(second.profile.experiences.map((e) => e.companyName)).toEqual([
      "Havenlijn Logistics",
      "Polder Labs",
    ]);

    // User's manual removals, clears, and edits STAY preserved:
    expect(
      second.profile.skills.some((s) => junkSet.has(s.trim().toLowerCase())),
    ).toBe(false);
    expect(second.profile.skills).toContain("Data contracts");
    expect(
      second.profile.experiences.some(
        (e) => e.companyName === "De Gouden Kroon",
      ),
    ).toBe(false);
    expect(
      second.profile.certifications.some(
        (c) => c.name === "Legacy Spreadsheet Certificate",
      ),
    ).toBe(false);
    expect(second.profile.phone).toBeNull();
    expect(second.profile.headline).toBe("Staff Data Engineer");
    expect(second.searchPreferences.targetRoles).toEqual([
      "Staff Data Engineer",
    ]);

    const openCandidates = await repository.listResumeImportFieldCandidates({
      runId: second.latestResumeImportRun!.id,
      resolutions: ["needs_review", "abstained"],
    });
    expect(openCandidates).toEqual([]);
  });

  test("genuinely new resume bytes still import new roles, skills, and certifications without overwriting edited fields", async () => {
    const seed = freshSeed();
    const bundleV1 = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const textV2 = `${CLEAN_MODEL_SOURCE_TEXT}\nNew Role: Staff Platform Engineer at Globex (2025-01 - Present)\nNew Skill: Rust\nNew Certification: CKAD`;
    const bundleV2 = createTestBundle({ fullText: textV2 });

    let version: "v1" | "v2" = "v1";
    const aiClient = scriptedModel(() =>
      version === "v1"
        ? buildModelOutputs(bundleV1)
        : {
            identity_summary: [
              said(bundleV2, "identity", "fullName", "Tom Wieczorek-Hale"),
              said(bundleV2, "contact", "phone", "+31 10 555 0147"),
            ],
            experience: [
              ...buildModelOutputs(bundleV2).experience!,
              said(
                bundleV2,
                "experience",
                "record",
                {
                  companyName: "Globex",
                  title: "Staff Platform Engineer",
                  startDate: "2025-01",
                  endDate: null,
                  isCurrent: true,
                  achievements: ["Built distributed event streaming platform."],
                },
                "exp_globex",
              ),
            ],
            background: [
              said(bundleV2, "skill", "skills", ["Python", "SQL", "dbt", "Rust"]),
              said(
                bundleV2,
                "certification",
                "record",
                { name: "CKAD", issuer: "CNCF", issueDate: "2025" },
                "cert_ckad",
              ),
            ],
          },
    );

    const { profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "v1_resume",
        fileName: "tom-v1.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
      }),
      documentBundle: bundleV1,
    });

    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...first.profile,
        phone: "+31 10 555 0199",
        skills: ["Python", "SQL", "Data contracts"],
        experiences: first.profile.experiences.filter(
          (e) => e.companyName !== "De Gouden Kroon",
        ),
      }),
    );

    version = "v2";
    const second = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "v2_resume",
        fileName: "tom-v2.pdf",
        textContent: textV2,
      }),
      documentBundle: bundleV2,
    });

    expect(second.latestResumeImportRun?.analysisCacheHit).toBe(false);
    expect(second.profile.skills).toEqual(
      expect.arrayContaining(["Python", "SQL", "Data contracts", "Rust"]),
    );
    expect(second.profile.experiences.map((e) => e.companyName)).toEqual(
      expect.arrayContaining(["Havenlijn Logistics", "Globex"]),
    );
    expect(second.profile.certifications.map((c) => c.name)).toContain("CKAD");
    expect(second.profile.skills).not.toContain("dbt");
    expect(second.profile.experiences.map((e) => e.companyName)).not.toContain("De Gouden Kroon");
    expect(second.profile.phone).toBe("+31 10 555 0199");
  });

  test("explicit refresh (analyzeProfileFromResume) still re-reads the stored resume for review without silently overwriting manual edits", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const outputs = buildModelOutputs(bundle);
    const aiClient = scriptedModel(() => outputs);
    const extractSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "refresh_resume_1",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    const callsAfterFirst = extractSpy.mock.calls.length;

    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...first.profile,
        headline: "Staff Data Engineer",
        skills: ["Python", "SQL"],
      }),
    );

    // The second reading noticed a new detail as well as the old corrections.
    outputs.background!.push(
      said(bundle, "certification", "record", { name: "CKAD", issueDate: "2025" }, "cert_ckad"),
    );
    const refreshed = await profileWork.analyzeProfileFromResume();
    expect(extractSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    expect(refreshed.latestResumeImportRun?.trigger).toBe("refresh");
    expect(refreshed.latestResumeImportRun?.analysisCacheHit).toBe(false);
    // Refresh holds suggestions for review instead of silently re-adding removed skills
    expect(refreshed.profile.headline).toBe("Staff Data Engineer");
    expect(refreshed.profile.skills).toEqual(["Python", "SQL"]);
    const reviewCandidates = await repository.listResumeImportFieldCandidates({
      runId: refreshed.latestResumeImportRun!.id,
      resolutions: ["needs_review"],
    });
    expect(reviewCandidates.map((candidate) => candidate.value)).toEqual([
      expect.objectContaining({ name: "CKAD" }),
    ]);
  });

  test("reimporting same bytes after resetting back to untouched fresh-start still populates the empty profile", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const aiClient = scriptedModel(() => buildModelOutputs(bundle));
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient,
    });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);
    const baseResume = resumeFile(seed, {
      id: "reset_resume_1",
      fileName: "tom-cv.pdf",
      textContent: CLEAN_MODEL_SOURCE_TEXT,
      digest,
    });

    await profileWork.runResumeImport({ baseResume, documentBundle: bundle });

    // Reset profile & preferences back to untouched fresh-start
    await repository.saveProfile(seed.profile);
    await repository.saveSearchPreferences(seed.searchPreferences);

    const reimported = await profileWork.runResumeImport({
      baseResume: { ...baseResume, id: "reset_resume_2" },
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });
    expect(reimported.profile.fullName).toBe("Tom Wieczorek-Hale");
    expect(reimported.profile.experiences).toHaveLength(2);
    expect(reimported.profile.skills).toContain("Python");
  });

  test("same bytes reimported after an intermediate import of another file still preserve earlier manual corrections", async () => {
    const seed = freshSeed();
    const bundleA = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const textB = [
      "Tom Wieczorek-Hale",
      "Short summary update.",
      "tom.wh@mail.example",
    ].join("\n");
    const bundleB = createTestBundle({ fullText: textB });
    const digestA = sha256(CLEAN_MODEL_SOURCE_TEXT);
    const digestB = sha256(textB);

    let active: "A" | "B" = "A";
    const aiClient = scriptedModel(() =>
      active === "A"
        ? buildModelOutputs(bundleA)
        : {
            identity_summary: [
              said(bundleB, "identity", "fullName", "Tom Wieczorek-Hale"),
              said(bundleB, "contact", "email", "tom.wh@mail.example"),
            ],
          },
    );
    const extractSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { profileWork } = createProfileServiceHarness({ seed, aiClient });

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "inter_a_1",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest: digestA,
      }),
      documentBundle: bundleA,
    });

    const junkSet = new Set(JUNK_SKILLS.map((s) => s.toLowerCase()));
    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...first.profile,
        skills: [
          ...first.profile.skills.filter(
            (s) => !junkSet.has(s.trim().toLowerCase()),
          ),
          "Data contracts",
        ],
        experiences: first.profile.experiences.filter(
          (e) => e.companyName !== "De Gouden Kroon",
        ),
      }),
    );

    active = "B";
    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "inter_b_1",
        fileName: "short-note.pdf",
        textContent: textB,
        digest: digestB,
      }),
      documentBundle: bundleB,
    });
    const callsAfterB = extractSpy.mock.calls.length;

    active = "A";
    const backToA = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "inter_a_2",
        fileName: "tom-cv (1).pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest: digestA,
      }),
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });

    expect(extractSpy).toHaveBeenCalledTimes(callsAfterB);
    expect(backToA.latestResumeImportRun).toMatchObject({
      status: "applied",
      analysisCacheHit: true,
      analysisCacheSourceRunId: first.latestResumeImportRun?.id,
    });
    expect(backToA.profile.baseResume.fileName).toBe("tom-cv (1).pdf");
    expect(
      backToA.profile.skills.some((s) => junkSet.has(s.trim().toLowerCase())),
    ).toBe(false);
    expect(backToA.profile.skills).toContain("Data contracts");
    expect(backToA.profile.experiences.map((e) => e.companyName)).toEqual([
      "Havenlijn Logistics",
    ]);
  });

  test("a prior run held for identity mismatch does not block importing the same bytes once profile identity matches", async () => {
    const seed = freshSeed();
    seed.profile = CandidateProfileSchema.parse({
      ...seed.profile,
      fullName: "Alice Lindholm",
      firstName: "Alice",
      lastName: "Lindholm",
      email: "alice@example.test",
    });
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const aiClient = scriptedModel(() => buildModelOutputs(bundle));
    const { profileWork } = createProfileServiceHarness({ seed, aiClient });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);

    // First import: Bob/Tom's resume onto Alice's profile -> held for identity mismatch
    const blocked = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "mismatch_1",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    expect(blocked.profile.fullName).toBe("Alice Lindholm");
    expect(blocked.profile.experiences).toEqual([]);

    // Now the profile identity matches Tom; re-importing the same bytes MUST apply.
    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...blocked.profile,
        fullName: "Tom Wieczorek-Hale",
        firstName: "Tom",
        lastName: "Wieczorek-Hale",
        email: "tom.wh@mail.example",
      }),
    );

    const allowed = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "mismatch_2",
        fileName: "tom-cv.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });
    expect(allowed.profile.experiences).toHaveLength(2);
    expect(allowed.profile.skills).toContain("Python");
  });

  test("same text without sha256 digest still protects user-removed skills and roles on immediate reimport", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const aiClient = scriptedModel(() => buildModelOutputs(bundle));
    const { profileWork } = createProfileServiceHarness({ seed, aiClient });

    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "no_sha_1",
        fileName: "tom.txt",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest: null,
      }),
      documentBundle: bundle,
    });

    const junkSet = new Set(JUNK_SKILLS.map((s) => s.toLowerCase()));
    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...first.profile,
        phone: null,
        skills: [
          ...first.profile.skills.filter(
            (s) => !junkSet.has(s.trim().toLowerCase()),
          ),
          "Data contracts",
        ],
        experiences: first.profile.experiences.filter(
          (e) => e.companyName !== "De Gouden Kroon",
        ),
      }),
    );

    const second = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "no_sha_2",
        fileName: "tom-copy.txt",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest: null,
      }),
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });

    expect(second.latestResumeImportRun?.analysisCacheHit).toBe(false);
    expect(
      second.profile.skills.some((s) => junkSet.has(s.trim().toLowerCase())),
    ).toBe(false);
    expect(second.profile.skills).toContain("Data contracts");
    expect(second.profile.experiences.map((e) => e.companyName)).toEqual([
      "Havenlijn Logistics",
    ]);
    expect(second.profile.phone).toBeNull();
  });

  test("upgraded model can still categorize a kept skill into skillGroups while keeping removed skills removed", async () => {
    const seed = freshSeed();
    const bundle = createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT });
    const digest = sha256(CLEAN_MODEL_SOURCE_TEXT);

    let currentModel = "scripted-model-v1";
    const aiBase = createAiClient();
    const aiClient: JobFinderAiClient = {
      ...aiBase,
      getStatus: () => ({
        ...aiBase.getStatus(),
        kind: "openai_compatible",
        model: currentModel,
        label: `Scripted (${currentModel})`,
      }),
      extractResumeImportStage: (input) =>
        Promise.resolve({
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: `Scripted (${currentModel})`,
          candidates:
            input.stage === "identity_summary"
              ? [
                  said(bundle, "identity", "fullName", "Tom Wieczorek-Hale"),
                  said(bundle, "contact", "email", "tom.wh@mail.example"),
                ]
              : input.stage === "background"
                ? currentModel === "scripted-model-v1"
                  ? [
                      said(bundle, "skill", "skills", [
                        "Python",
                        "Airflow",
                        "basic",
                        "JS",
                      ]),
                    ]
                  : [
                      said(bundle, "skill", "skills", [
                        "Python",
                        "Airflow",
                        "basic",
                        "JS",
                      ]),
                      said(bundle, "skill", "skillGroups.tools", [
                        "Airflow",
                        "basic",
                      ]),
                    ]
                : [],
          notes: [],
        }),
    };

    const { profileWork } = createProfileServiceHarness({ seed, aiClient });
    const first = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "cat_1",
        fileName: "tom.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: bundle,
    });
    expect(first.profile.skillGroups.tools).toEqual([]);

    // User removes junk skills ("basic", "JS") and keeps "Python" and "Airflow"
    await profileWork.saveProfile(
      CandidateProfileSchema.parse({
        ...first.profile,
        skills: ["Python", "Airflow"],
      }),
    );

    currentModel = "scripted-model-v2";
    const second = await profileWork.runResumeImport({
      baseResume: resumeFile(seed, {
        id: "cat_2",
        fileName: "tom.pdf",
        textContent: CLEAN_MODEL_SOURCE_TEXT,
        digest,
      }),
      documentBundle: createTestBundle({ fullText: CLEAN_MODEL_SOURCE_TEXT }),
    });

    // Kept skill "Airflow" is categorized into tools; removed "basic" and "JS" stay removed
    expect(second.profile.skillGroups.tools).toEqual(["Airflow"]);
    expect(second.profile.skills).toEqual(["Python", "Airflow"]);
  });
});
