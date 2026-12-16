import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  JobSearchPreferencesSchema,
  type CandidateProfile,
  type ResumeImportTextStage,
  ResumeImportVisionArtifactSchema,
} from "@nestor/contracts";
import { createJobFinderRepository, openJobStore } from "@nestor/db/job-store";
import type {
  JobFinderAiClient,
  ResumeVisionProvider,
} from "@nestor/ai-providers";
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
import { NO_USABLE_RESUME_MESSAGE } from "./resume-import-workflow";

// Synthetic people and documents only. These run the model path (ADR 0079):
// a scripted model stands in for the configured one, and whatever it returns
// is what the import keeps. The offline rule reader has its own fixtures.

type StageOutputs = Partial<
  Record<ResumeImportTextStage, ReturnType<typeof createStageCandidate>[]>
>;

function scriptedModel(
  outputs: StageOutputs | (() => StageOutputs),
): JobFinderAiClient {
  const ai = createAiClient();
  const current = () => (typeof outputs === "function" ? outputs() : outputs);
  return {
    ...ai,
    getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
    extractResumeImportStage: (input) =>
      Promise.resolve({
        stage: input.stage,
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: "Scripted model",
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
    confidence: 0.98,
    overall: 0.98,
    recommendation: "auto_apply",
    sourceBlockIds: [bundle.blocks[0]!.id],
  });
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
  id: string,
  fileName: string,
  text: string,
) {
  return {
    ...seed.profile.baseResume,
    id,
    fileName,
    textContent: text,
  };
}

const groceryText =
  "Weekly Grocery List\n- Oat milk\n- Sourdough bread\n- Coffee beans";

const arbenText = [
  "Arben Krasniqi",
  "arben@synthetic.test",
  "SKILLS",
  "Languages: Go, Rust, Albanian (native), English (fluent)",
  "EXPERIENCE",
  "Drita Labs, Prishtina (2018 – Present)",
  "Senior Backend Engineer | 2021 – Present",
  "Backend Engineer | 2018 – 2021",
].join("\n");

function arbenModel(bundle: ReturnType<typeof createTestBundle>) {
  return scriptedModel({
    identity_summary: [
      said(bundle, "identity", "fullName", "Arben Krasniqi"),
      said(bundle, "contact", "email", "arben@synthetic.test"),
    ],
    experience: [
      said(
        bundle,
        "experience",
        "record",
        {
          companyName: "Drita Labs",
          title: "Senior Backend Engineer",
          location: "Prishtina",
          startDate: "2021",
          endDate: null,
          isCurrent: true,
        },
        "experience_1",
      ),
      said(
        bundle,
        "experience",
        "record",
        {
          companyName: "Drita Labs",
          title: "Backend Engineer",
          location: "Prishtina",
          startDate: "2018",
          endDate: "2021",
          isCurrent: false,
        },
        "experience_2",
      ),
    ],
    background: [
      // "Languages:" under Skills mixes both kinds; the model sorts them.
      said(bundle, "skill", "skills", ["Go", "Rust"]),
      said(
        bundle,
        "language",
        "record",
        { language: "Albanian", proficiency: "Native" },
        "language_1",
      ),
      said(
        bundle,
        "language",
        "record",
        { language: "English", proficiency: "Fluent" },
        "language_2",
      ),
    ],
  });
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the model decides what the resume says", () => {
  test("a document the model returns nothing for is not a resume, and the working profile stays", async () => {
    const seed = createSeed();
    const notes = createTestBundle({ fullText: groceryText });
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient: scriptedModel({}),
    });
    const before = await repository.getProfile();

    await expect(
      profileWork.runResumeImport({
        baseResume: resumeFile(seed, "notes", "notes.txt", groceryText),
        documentBundle: notes,
      }),
    ).rejects.toThrow(NO_USABLE_RESUME_MESSAGE);

    expect(await repository.getProfile()).toEqual(before);
    expect((await repository.getLatestResumeImportRun())?.failureKind).toBe(
      "invalid_document",
    );
  });

  test("a sparse German CV keeps the model's reading even where it is not a verbatim quote", async () => {
    const text = [
      "Lebenslauf",
      "MÜLLER, Anna",
      "Wohnort: Berlin, Deutschland",
      "Sprachen: Deutsch (Muttersprache), Englisch (C1)",
    ].join("\n");
    const bundle = createTestBundle({ fullText: text });
    const seed = freshSeed();
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient: scriptedModel({
        identity_summary: [
          said(bundle, "identity", "fullName", "Anna Müller"),
          said(bundle, "location", "currentLocation", "Berlin, Germany"),
          said(bundle, "location", "currentCity", "Berlin"),
          said(bundle, "location", "currentCountry", "Germany"),
        ],
        background: [
          said(
            bundle,
            "language",
            "record",
            { language: "German", proficiency: "Native" },
            "language_1",
          ),
          said(
            bundle,
            "language",
            "record",
            { language: "English", proficiency: "C1" },
            "language_2",
          ),
        ],
      }),
    });

    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, "anna_cv", "lebenslauf.txt", text),
      documentBundle: bundle,
    });

    const run = await repository.getLatestResumeImportRun();
    expect(run?.status).not.toBe("failed");
    const candidates = await repository.listResumeImportFieldCandidates({
      runId: run!.id,
    });
    const kept = (section: string, key: string) =>
      candidates.filter(
        (candidate) =>
          candidate.target.section === section &&
          candidate.target.key === key &&
          candidate.resolution !== "rejected" &&
          candidate.resolution !== "abstained",
      );
    expect(kept("identity", "fullName").map((c) => c.value)).toEqual([
      "Anna Müller",
    ]);
    expect(
      kept("language", "record").map(
        (c) => (c.value as { language: string }).language,
      ),
    ).toEqual(["German", "English"]);

    const profile = await repository.getProfile();
    expect(profile.fullName).toBe("Anna Müller");
    expect(profile.spokenLanguages.map((entry) => entry.language)).toEqual([
      "German",
      "English",
    ]);
  });

  test("keeps the model's split of skills and spoken languages and its two roles at one employer", async () => {
    const bundle = createTestBundle({ fullText: arbenText });
    const seed = freshSeed();
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient: arbenModel(bundle),
    });

    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, "arben_cv", "arben.txt", arbenText),
      documentBundle: bundle,
    });

    const profile = await repository.getProfile();
    expect(profile.skills).toEqual(expect.arrayContaining(["Go", "Rust"]));
    expect(profile.skills).not.toEqual(expect.arrayContaining(["Albanian"]));
    expect(profile.spokenLanguages.map((entry) => entry.language)).toEqual([
      "Albanian",
      "English",
    ]);
    expect(
      profile.experiences.map((entry) => [entry.companyName, entry.title]),
    ).toEqual([
      ["Drita Labs", "Senior Backend Engineer"],
      ["Drita Labs", "Backend Engineer"],
    ]);
  });

  test("keeps the person's corrections after a failed import and a restart", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-import-restart-"));
    tempDirs.push(dir);
    const file = path.join(dir, "jobs.sqlite");
    const bundle = createTestBundle({ fullText: arbenText });
    const seed = freshSeed();
    const store = openJobStore(file);
    const arben = arbenModel(bundle);
    let readingArben = true;
    const { profileWork } = createProfileServiceHarness({
      seed,
      store,
      aiClient: {
        ...arben,
        extractResumeImportStage: (input) =>
          readingArben
            ? arben.extractResumeImportStage(input)
            : scriptedModel({}).extractResumeImportStage(input),
      },
    });
    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, "arben_cv", "arben.txt", arbenText),
      documentBundle: bundle,
    });

    const imported = (await profileWork.read()).profile;
    const corrected = await profileWork.saveProfile({
      ...imported,
      headline: "Platform engineer",
      experiences: imported.experiences.map((entry) =>
        entry.title === "Backend Engineer"
          ? { ...entry, title: "Backend Engineer II" }
          : entry,
      ),
    });
    expect(corrected.profile.headline).toBe("Platform engineer");

    // A later file the model says is not a resume leaves the edits alone.
    const notes = createTestBundle({ fullText: groceryText });
    readingArben = false;
    await expect(
      profileWork.runResumeImport({
        baseResume: resumeFile(seed, "notes", "notes.txt", groceryText),
        documentBundle: notes,
      }),
    ).rejects.toThrow(NO_USABLE_RESUME_MESSAGE);

    store.db.close();
    const reopened = openJobStore(file);
    try {
      const profile = await createJobFinderRepository(reopened).getProfile();
      expect(profile.headline).toBe("Platform engineer");
      expect(profile.experiences.map((entry) => entry.title)).toEqual([
        "Senior Backend Engineer",
        "Backend Engineer II",
      ]);
      expect(profile.spokenLanguages.map((entry) => entry.language)).toEqual([
        "Albanian",
        "English",
      ]);
      expect(profile.baseResume.fileName).toBe("arben.txt");
    } finally {
      reopened.db.close();
    }
  });

  test("does not run completeness regex/verbatim synthesis on fresh, cached, or deferred-vision configured-model imports", async () => {
    const messyText = [
      "Maja Lindqvist",
      "maja@synthetic.test | Berlin, Germany",
      "EXPERIENCE",
      "Senior Platform Engineer — Northstar Cloud GmbH (Berlin)",
      "2022 - Present",
      "- Built multi-region event pipeline.",
      "OldForge Systems - Backend Developer",
      "2018 - 2022",
      "- Maintained PostgreSQL billing ledger.",
      "EDUCATION",
      "BSc Computer Science - TU Munich (Honors)",
      "2014 - 2018",
    ].join("\n");
    const bundle = {
      ...createTestBundle({ fullText: messyText, qualityScore: 0.45 }),
      sourceResumeId: "maja_cv",
    };
    const modelOutputs: StageOutputs = {
      identity_summary: [
        said(bundle, "identity", "fullName", "Maja Lindqvist"),
        said(bundle, "contact", "email", "maja@synthetic.test"),
      ],
      experience: [
        said(
          bundle,
          "experience",
          "record",
          {
            companyName: "Northstar Cloud GmbH",
            title: "Senior Platform Engineer",
            location: "Berlin",
            startDate: "2022",
            endDate: null,
            isCurrent: true,
          },
          "experience_1",
        ),
        said(
          bundle,
          "experience",
          "record",
          {
            companyName: "OldForge Systems",
            title: "Backend Developer",
            startDate: "2018",
            endDate: "2022",
            isCurrent: false,
          },
          "experience_2",
        ),
      ],
      background: [
        said(
          bundle,
          "education",
          "record",
          {
            schoolName: "TU Munich",
            degree: "BSc",
            fieldOfStudy: "Computer Science",
            startDate: "2014",
            endDate: "2018",
          },
          "education_1",
        ),
      ],
    };

    let releaseVision!: () => void;
    const visionGate = new Promise<void>((resolve) => {
      releaseVision = resolve;
    });
    const aiClient = scriptedModel(modelOutputs);
    const visionProvider: ResumeVisionProvider = {
      getStatus: () => ({
        ...aiClient.getStatus(),
        kind: "openai_compatible_vision",
        role: "vision",
        label: "Scripted Vision",
        model: "scripted-vision",
      }),
      extractResumeVision: async () => {
        await visionGate;
        return {
          analysisProviderKind: "openai_compatible_vision",
          analysisProviderLabel: "Scripted Vision",
          candidates: [said(bundle, "identity", "fullName", "Maja Lindqvist")],
          notes: [],
          warnings: [],
          primaryErrorMessage: null,
        };
      },
    };
    const visionArtifact = ResumeImportVisionArtifactSchema.parse({
      id: "maja_visual",
      runId: bundle.runId,
      sourceResumeId: bundle.sourceResumeId,
      sourceFileKind: bundle.sourceFileKind,
      createdAt: bundle.createdAt,
      pages: [
        {
          id: "maja_visual_page_1",
          sourceResumeId: bundle.sourceResumeId,
          sourceFileKind: bundle.sourceFileKind,
          generatedAt: bundle.createdAt,
          pageNumber: 1,
          renderKind: "pdf_page_image",
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
          width: 800,
          height: 1000,
          sha256: "2".repeat(64),
        },
      ],
    });
    const seed = freshSeed();
    const baseResume = {
      ...resumeFile(seed, "maja_cv", "maja.pdf", messyText),
      sha256: "d".repeat(64),
    };
    const { repository, profileWork } = createProfileServiceHarness({
      seed: { ...seed, profile: { ...seed.profile, baseResume } },
      aiClient,
      visionProvider,
    });

    await profileWork.runResumeImport({
      baseResume,
      documentBundle: bundle,
      visionArtifact,
    });
    expect(
      (await repository.getLatestResumeImportRun())?.modelRoles?.vision.status,
    ).toBe("running");
    releaseVision();
    await vi.waitFor(async () =>
      expect(
        (await repository.getLatestResumeImportRun())?.modelRoles?.vision.status,
      ).toBe("completed"),
    );

    const firstRun = await repository.getLatestResumeImportRun();
    const firstCandidates = await repository.listResumeImportFieldCandidates({
      runId: firstRun!.id,
    });
    expect(
      firstCandidates.some(
        (c) =>
          c.resolutionReason === "grounded_completeness_suggestion" ||
          c.sourceKind === "parser_literal",
      ),
    ).toBe(false);
    expect(firstRun?.warnings).toEqual([]);
    const afterBg = await repository.getProfile();
    expect(
      afterBg.experiences.map((e) => [e.companyName, e.title]),
    ).toEqual([
      ["Northstar Cloud GmbH", "Senior Platform Engineer"],
      ["OldForge Systems", "Backend Developer"],
    ]);

    // Cached replay also emits zero completeness suggestions.
    await repository.saveProfile({ ...seed.profile, baseResume });
    await repository.saveSearchPreferences(seed.searchPreferences);
    await profileWork.runResumeImport({
      baseResume,
      documentBundle: bundle,
      visionArtifact,
    });
    const cachedRun = await repository.getLatestResumeImportRun();
    expect(cachedRun?.analysisCacheHit).toBe(true);
    const cachedCandidates = await repository.listResumeImportFieldCandidates({
      runId: cachedRun!.id,
    });
    expect(
      cachedCandidates.some(
        (c) =>
          c.resolutionReason === "grounded_completeness_suggestion" ||
          c.sourceKind === "parser_literal",
      ),
    ).toBe(false);
  });

  test("preserves career-switcher editable targetRoles without fabricating a past-role summary", async () => {
    const switchText = [
      "Samira Patel",
      "samira@synthetic.test",
      "Targeting: Junior Frontend Developer, UI Engineer",
      "EXPERIENCE",
      "High School Math Teacher - Lincoln High School",
      "2018 - 2023",
      "- Taught AP Calculus.",
    ].join("\n");
    const bundle = createTestBundle({ fullText: switchText });
    const seed = freshSeed();
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient: scriptedModel({
        identity_summary: [
          said(bundle, "identity", "fullName", "Samira Patel"),
          said(bundle, "contact", "email", "samira@synthetic.test"),
          said(bundle, "identity", "headline", "Junior Frontend Developer"),
          said(bundle, "search_preferences", "targetRoles", [
            "Junior Frontend Developer",
            "UI Engineer",
          ]),
        ],
        experience: [
          said(
            bundle,
            "experience",
            "record",
            {
              companyName: "Lincoln High School",
              title: "High School Math Teacher",
              startDate: "2018",
              endDate: "2023",
              isCurrent: false,
            },
            "experience_1",
          ),
        ],
      }),
    });

    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, "switch_cv", "samira.txt", switchText),
      documentBundle: bundle,
    });

    const run = await repository.getLatestResumeImportRun();
    const candidates = await repository.listResumeImportFieldCandidates({
      runId: run!.id,
    });
    expect(
      candidates.some((c) => c.target.section === "identity" && c.target.key === "summary"),
    ).toBe(false);
    expect((await repository.getSearchPreferences()).targetRoles).toEqual([
      "Junior Frontend Developer",
      "UI Engineer",
    ]);
  });

  test("keeps incoming salaryCurrency in review for an older desired salary needing clarification and applies it once confirmed", async () => {
    const payText = [
      "Devon Brooks",
      "devon@synthetic.test | Toronto, ON",
      "EXPERIENCE",
      "Backend Engineer — Northstar Freight",
      "2022 - Present",
      "WORK PREFERENCES",
      "Minimum salary: EUR 95,000",
    ].join("\n");
    const bundle = createTestBundle({ fullText: payText });
    const baseSeed = freshSeed();
    const seed = {
      ...baseSeed,
      profile: {
        ...baseSeed.profile,
        fullName: "Devon Brooks",
        firstName: "Devon",
        lastName: "Brooks",
      },
      searchPreferences: JobSearchPreferencesSchema.parse({
        ...baseSeed.searchPreferences,
        minimumSalaryUsd: null,
        targetSalaryUsd: null,
        salaryCurrency: null,
        compensation: {
          minimum: 115000,
          maximum: null,
          interval: "year",
          currency: null,
          currencyStatus: "needs_clarification",
        },
      }),
    };
    const { repository, profileWork } = createProfileServiceHarness({
      seed,
      aiClient: scriptedModel({
        identity_summary: [
          said(bundle, "identity", "fullName", "Devon Brooks"),
          said(bundle, "search_preferences", "compensation", {
            minimum: 95000,
            maximum: null,
            interval: "year",
            currency: "EUR",
            currencyStatus: "explicit",
          }),
          said(bundle, "search_preferences", "salaryCurrency", "CAD"),
        ],
        experience: [
          said(
            bundle,
            "experience",
            "record",
            {
              companyName: "Northstar Freight",
              title: "Backend Engineer",
              startDate: "2022",
              endDate: null,
              isCurrent: true,
            },
            "experience_1",
          ),
        ],
      }),
    });

    await profileWork.runResumeImport({
      baseResume: resumeFile(seed, "devon_pay", "devon.txt", payText),
      documentBundle: bundle,
    });
    await profileWork.refreshProfileSetup();

    const run = await repository.getLatestResumeImportRun();
    const candidates = await repository.listResumeImportFieldCandidates({
      runId: run!.id,
    });
    const currencyCandidate = candidates.find(
      (c) =>
        c.target.section === "search_preferences" &&
        c.target.key === "salaryCurrency",
    );
    expect(currencyCandidate?.resolution).toBe("needs_review");
    expect((await repository.getSearchPreferences()).compensation).toMatchObject(
      {
        minimum: 115000,
        currency: null,
        currencyStatus: "needs_clarification",
      },
    );

    const setupBefore = await repository.getProfileSetupState();
    const currencyItem = setupBefore.reviewItems.find(
      (item) =>
        item.target.domain === "search_preferences" &&
        item.target.key === "salaryCurrency" &&
        item.status === "pending",
    );
    expect(currencyItem?.sourceCandidateId).toBe(currencyCandidate?.id);

    await profileWork.applyProfileSetupReviewAction(currencyItem!.id, "confirm");
    const prefsAfter = await repository.getSearchPreferences();
    expect(prefsAfter.compensation).toMatchObject({
      minimum: 115000,
      currency: "CAD",
      currencyStatus: "explicit",
    });
    expect(prefsAfter.salaryCurrency).toBe("CAD");
    const setupAfter = await repository.getProfileSetupState();
    expect(
      setupAfter.reviewItems.some(
        (item) =>
          item.target.domain === "search_preferences" &&
          item.target.key === "salaryCurrency" &&
          item.status === "pending",
      ),
    ).toBe(false);
  });
});
