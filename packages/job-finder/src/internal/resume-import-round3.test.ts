import {
  describeResumeIdentityOwnershipChoice,
  resolveResumeIdentity,
} from "./resume-identity";
import {
  toReviewDraft,
  shouldIncludeCandidateInSetupReview,
} from "./profile-setup-review-mapping";
import { describe, expect, test, vi } from "vitest";
import {
  ResumeImportFieldCandidateSchema,
  type ResumeImportFieldCandidate,
  type CandidateProfile,
} from "@nestor/contracts";
import {
  createAiClient,
  createFreshStartSeedProfile,
  createSeed,
  createProfileServiceHarness,
} from "../profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";
import { reconcileCandidates } from "./resume-import-reconciliation";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import { promoteGroundedSharedMemoryCandidates } from "./resume-import-shared-memory-candidates";
import {
  RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE,
  RESUME_IMPORT_CANCELLED_MESSAGE,
  shouldRunResumeVisionAnalysis,
} from "./resume-import-workflow";

const seed = createSeed();
const text =
  "Fatima Noor\nfatima@example.test\nCopperline Studio\nDigital Marketing Intern\nJune 2025 - August 2025";
const bundle = createTestBundle({ fullText: text });
const fresh = (): CandidateProfile => ({
  ...createFreshStartSeedProfile(),
  experiences: [],
  projects: [],
  links: [],
  education: [],
  certifications: [],
  proofBank: [],
  applicationIdentity: {
    ...createFreshStartSeedProfile().applicationIdentity,
    preferredLinkIds: [],
  },
});
function candidate(
  section: ResumeImportFieldCandidate["target"]["section"],
  key: string,
  value: ResumeImportFieldCandidate["value"],
  recordId: string | null = null,
) {
  return ResumeImportFieldCandidateSchema.parse({
    ...createStageCandidate({
      target: { section, key, recordId },
      label: key,
      value,
      confidence: 0.95,
      overall: 0.95,
      sourceBlockIds: [bundle.blocks[0]!.id],
    }),
    id: `${section}_${key}_${recordId ?? "scalar"}`,
    runId: "round3",
    sourceKind: "model_background",
    resolution: "needs_review",
    createdAt: "2026-10-04T10:00:00.000Z",
  });
}
function apply(
  candidates: ResumeImportFieldCandidate[],
  profile = fresh(),
  confirmedCandidateId: string | null = null,
) {
  return applyResolvedResumeImportCandidatesToWorkspace({
    profile,
    searchPreferences: {
      ...seed.searchPreferences,
      workModes: [],
      targetRoles: [],
    },
    candidates,
    confirmedCandidateId,
    analysisProviderKind: "openai_compatible",
    analysisProviderLabel: "Test model",
    analysisWarnings: [],
  });
}

describe("round-three resume import regressions", () => {
  test("R3-041 reports an AI outage even if the context-only stage succeeds, and keeps the selected file", async () => {
    const ai = createAiClient();
    const { profileWork, repository } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: (input) => {
          if (input.stage !== "shared_memory")
            return Promise.reject(new Error("connection refused"));
          return Promise.resolve({
            stage: input.stage,
            analysisProviderKind: "deterministic",
            analysisProviderLabel: "Context",
            candidates: [],
            notes: [],
          });
        },
      },
    });
    const baseResume = {
      ...seed.profile.baseResume,
      id: "resume_123",
      fileName: "fatima-noor.md",
      textContent: text,
    };
    await expect(
      profileWork.runResumeImport({ baseResume, documentBundle: bundle }),
    ).rejects.toThrow(RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE);
    expect((await repository.getProfile()).baseResume).toMatchObject({
      id: "resume_123",
      fileName: "fatima-noor.md",
      extractionStatus: "failed",
    });
    expect((await repository.getLatestResumeImportRun())?.errorMessage).toBe(
      RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE,
    );
  });

  test("R3-163 cancels a pending read immediately and never applies its late result", async () => {
    const ai = createAiClient();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = vi.fn();
    const { profileWork, repository } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: async (input) => {
          entered();
          await waiting;
          return {
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Model",
            candidates: [],
            notes: [],
          };
        },
      },
    });
    const controller = new AbortController();
    const result = profileWork.runResumeImport({
      signal: controller.signal,
      baseResume: {
        ...seed.profile.baseResume,
        id: "resume_cancelled",
        textContent: text,
      },
      documentBundle: bundle,
    });
    const rejected = expect(result).rejects.toThrow(
      RESUME_IMPORT_CANCELLED_MESSAGE,
    );
    await vi.waitFor(() => expect(entered).toHaveBeenCalled());
    controller.abort();
    await rejected;
    expect(
      (await repository.getLatestResumeImportRun())?.modelRoles?.text.status,
    ).toBe("failed");
    expect((await repository.getProfile()).baseResume.id).toBe(
      "resume_cancelled",
    );
    const before = await repository.getProfile();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await repository.getProfile()).toEqual(before);
  });

  test.each([
    ["workModes", ["onsite", "remote"]],
    ["targetRoles", ["Illustrator", "Visual Designer"]],
  ])(
    "R3-053/R3-086 imported %s fill the empty preference, but never replace a saved one",
    (key, values) => {
      const proposed = candidate("search_preferences", key, values);
      const emptyPreferences = {
        ...seed.searchPreferences,
        workModes: [],
        targetRoles: [],
      };
      const reconciled = reconcileCandidates(
        fresh(),
        emptyPreferences,
        [proposed],
        bundle,
        { readByModel: true },
      );
      expect(reconciled[0]?.resolution).toBe("auto_applied");
      expect(
        apply(reconciled, fresh()).searchPreferences[
          key as "workModes" | "targetRoles"
        ],
      ).toEqual(values);

      const saved = reconcileCandidates(
        seed.profile,
        seed.searchPreferences,
        [proposed],
        bundle,
        { readByModel: true },
      );
      expect(saved[0]?.resolution).toBe("needs_review");
    },
  );

  test("a second read of an identical undated role does not ask to add it again", () => {
    const role = {
      title: "Operadora de caixa",
      companyName: "Supermercado Ribeirinho",
      startDate: null,
      endDate: null,
      isCurrent: false,
      achievements: [],
      skills: [],
    };
    const fromText = candidate("experience", "record", role, "experience_2");
    const first = reconcileCandidates(
      fresh(),
      seed.searchPreferences,
      [fromText],
      bundle,
      { readByModel: true },
    );
    const { profile } = apply(first);
    expect(profile.experiences).toHaveLength(1);
    const fromPhoto = (changes: Record<string, string>) =>
      reconcileCandidates(
        profile,
        seed.searchPreferences,
        [candidate("experience", "record", { ...role, ...changes })],
        bundle,
        { readByModel: true },
      )[0];
    expect(fromPhoto({})).toMatchObject({
      resolution: "rejected",
      resolutionReason: "already_matches_workspace_value",
    });
    for (const changes of [
      { location: "Porto" },
      { startDate: "2021" },
      { title: "Gerente" },
      { summary: "Atendimento ao cliente" },
    ]) {
      expect(fromPhoto(changes)?.resolution).toBe("needs_review");
    }
  });

  test("R3-028 preserves training project research, prototype and testing details", () => {
    const projects = [
      {
        name: "Pantry app",
        projectType: "training",
        role: "UX design student",
        summary: "Researched with eight users and built a Figma prototype.",
        skills: ["User research", "Figma"],
        outcome: "Tested with five participants.",
      },
      {
        name: "Library holds redesign",
        projectType: "volunteer",
        summary: "Researched the holds flow and built a prototype.",
        skills: ["User research"],
        outcome: "Tested the revised flow with participants.",
      },
    ].map((value, index) => ({
      ...candidate("project", "record", value, `project_${index}`),
      resolution: "auto_applied" as const,
    }));
    const result = apply(projects);
    expect(result.profile.projects[0]).toMatchObject(
      projects[0]!.value as object,
    );
    expect(result.profile.projects[1]).toMatchObject(
      projects[1]!.value as object,
    );
    expect(result.profile.experiences).toEqual([]);
  });

  test("R3-028 maps equivalent project field names without losing model-read evidence", () => {
    const project = candidate(
      "project",
      "record",
      {
        name: "Pantry app",
        type: "training",
        description: "Research with eight users and a Figma prototype.",
        technologies: ["Figma"],
        impact: "Tested with five participants.",
      },
      "pantry",
    );
    const reconciled = reconcileCandidates(
      fresh(),
      seed.searchPreferences,
      [project],
      bundle,
      { readByModel: true },
    );
    expect(apply(reconciled).profile.projects[0]).toMatchObject({
      projectType: "training",
      summary: "Research with eight users and a Figma prototype.",
      skills: ["Figma"],
      outcome: "Tested with five participants.",
    });
  });

  test("R3-054 retains a contact Website as one selectable public link", () => {
    const website = {
      ...candidate(
        "contact",
        "personalWebsiteUrl",
        "https://example.test/folio",
      ),
      resolution: "auto_applied" as const,
    };
    const first = apply([website]);
    const second = apply([website], first.profile);
    expect(second.profile.links).toHaveLength(1);
    expect(second.profile.links[0]).toMatchObject({
      label: "Website",
      url: "https://example.test/folio",
    });
    expect(second.profile.applicationIdentity.preferredLinkIds).toContain(
      second.profile.links[0]!.id,
    );
  });

  test("R3-055 completes a model-matched partial internship and retains all achievements", () => {
    const saved = {
      ...fresh(),
      experiences: [
        {
          ...seed.profile.experiences[0]!,
          id: "partial_internship",
          companyName: "Copperline Studio",
          title: null,
          startDate: null,
          endDate: null,
          isCurrent: false,
          achievements: ["Wrote social captions.", "Created Canva assets."],
        },
      ],
    };
    const incoming = {
      ...candidate(
        "experience",
        "record",
        {
          companyName: "Copperline Studio",
          title: "Digital Marketing Intern",
          startDate: "2025-06",
          endDate: "2025-08",
          isCurrent: false,
          achievements: ["Improved campaign engagement."],
        },
        "partial_internship",
      ),
      resolution: "auto_applied" as const,
    };
    const result = apply([incoming], saved, incoming.id);
    expect(result.profile.experiences).toHaveLength(1);
    expect(result.profile.experiences[0]).toMatchObject({
      id: "partial_internship",
      title: "Digital Marketing Intern",
      startDate: "2025-06",
      endDate: "2025-08",
      achievements: [
        "Wrote social captions.",
        "Created Canva assets.",
        "Improved campaign engagement.",
      ],
    });
  });

  test.each([
    ["Copenhagen", "Denmark"],
    ["Hamburg", "Germany"],
  ])(
    "R3-096 preserves model-separated city and country for %s",
    (city, country) => {
      const proposed = [
        candidate("location", "currentLocation", `${city}, ${country}`),
        candidate("location", "currentCity", city),
        candidate("location", "currentCountry", country),
        candidate("location", "currentRegion", null),
      ];
      const reconciled = reconcileCandidates(
        fresh(),
        seed.searchPreferences,
        proposed,
        bundle,
        { readByModel: true },
      );
      const result = apply(reconciled);
      expect(result.profile).toMatchObject({
        currentCity: city,
        currentCountry: country,
        currentRegion: null,
      });
    },
  );

  test("R3-140 retains a labelled Dribbble public link", () => {
    const link = {
      ...candidate(
        "link",
        "record",
        {
          label: "Dribbble",
          kind: "other",
          url: "https://dribbble.com/synthetic-example",
        },
        "dribbble",
      ),
      resolution: "auto_applied" as const,
    };
    expect(apply([link]).profile.links[0]).toMatchObject({
      label: "Dribbble",
      url: "https://dribbble.com/synthetic-example",
    });
  });

  test("retains the model's proof-bank entry when it quotes a work-history achievement", () => {
    const proof = candidate(
      "proof_point",
      "record",
      {
        title: "Account Executive",
        claim: "Reduced regressions by 40%.",
        heroMetric: "40%",
      },
      "proof_sales",
    );
    const experience = {
      ...candidate(
        "experience",
        "record",
        {
          title: "Account Executive",
          companyName: "Example Sales",
          achievements: ["Reduced regressions by 40%."],
        },
        "sales",
      ),
      resolution: "auto_applied" as const,
    };
    expect(
      promoteGroundedSharedMemoryCandidates([experience, proof])[1],
    ).toEqual(proof);
  });
});

test.each(["Hannah Berg", "Omar Farouk", "Fatima Noor"])(
  "uses the saved model-read identity for a # %s Markdown header",
  (name) => {
    const imported = {
      ...candidate("identity", "fullName", name),
      sourceKind: "model_identity_summary" as const,
      resolution: "auto_applied" as const,
    };
    const profile = apply([imported], {
      ...fresh(),
      baseResume: {
        ...fresh().baseResume,
        textContent: `# ${name}\nBA Visual\nMSc Business\nSocial Media Volunteer`,
      },
    }).profile;
    expect(profile.baseResume.sourceIdentity?.fullName).toBe(name);
    expect(describeResumeIdentityOwnershipChoice(profile).sourceFullName).toBe(
      name,
    );
    expect(resolveResumeIdentity(profile).mismatchReasons).toEqual([]);
  },
);
test("work modes produce a pending visible review draft", () => {
  const imported = candidate("search_preferences", "workModes", [
    "onsite",
    "remote",
  ]);
  expect(shouldIncludeCandidateInSetupReview(imported)).toBe(true);
  expect(toReviewDraft(imported, bundle)).toMatchObject({
    step: "targeting",
    proposedValue: "onsite, remote",
    sourceCandidateId: imported.id,
  });
});
test("retains the exact scheme-less Dribbble and portfolio links", () => {
  const links = [
    "dribbble.com/hannah-berg-example",
    "hannahberg.example.com",
  ].map((url, index) => ({
    ...candidate(
      "link",
      "record",
      { label: index ? "Portfolio" : "Dribbble", url },
      `link_${index}`,
    ),
    resolution: "auto_applied" as const,
  }));
  expect(apply(links).profile.links.map((link) => link.url)).toEqual([
    "https://dribbble.com/hannah-berg-example",
    "https://hannahberg.example.com/",
  ]);
});
test("proof review gives a plain achievement summary and its own reason", () => {
  const draft = toReviewDraft(
    candidate("proof_point", "record", {
      title: "Ledger rewrite",
      claim: "Reduced latency from 420ms to 85ms",
      heroMetric: "85ms",
      supportingContext: "Ledger rewrite",
      roleFamilies: ["Engineering"],
    }),
    bundle,
  );
  expect(draft?.proposedValue).toBe(
    "Reduced latency from 420ms to 85ms · 85ms · Ledger rewrite",
  );
  expect(draft?.reason).toBe(
    "Check this achievement before saving it for future applications.",
  );
  expect(draft?.proposedValue).not.toMatch(
    /Title:|Claim:|Hero Metric:|Role Families:/,
  );
});
test("stopping the profile service cancels an outstanding shared-memory read before finalization", async () => {
  const ai = createAiClient();
  let evidenceStarted!: () => void;
  const entered = new Promise<void>((resolve) => {
    evidenceStarted = resolve;
  });
  let evidenceAborted = false;
  const { profileWork, repository, service } = createProfileServiceHarness({
    aiClient: {
      ...ai,
      getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: async (input) => {
        if (input.stage === "shared_memory") {
          evidenceStarted();
          await new Promise<void>((_, reject) =>
            input.signal!.addEventListener(
              "abort",
              () => {
                evidenceAborted = true;
                reject(new DOMException("Resume import stopped.", "AbortError"));
              },
              { once: true },
            ),
          );
        }
        return ai.extractResumeImportStage(input);
      },
    },
  });
  const importing = profileWork.runResumeImport({
    baseResume: {
      ...seed.profile.baseResume,
      textContent: seed.profile.fullName,
    },
    documentBundle: { ...bundle, fullText: seed.profile.fullName },
  });
  const cancelled = expect(importing).rejects.toThrow(
    RESUME_IMPORT_CANCELLED_MESSAGE,
  );
  await entered;
  expect((await repository.getLatestResumeImportRun())?.completedAt).toBeNull();
  await service.stop();
  await cancelled;
  expect(evidenceAborted).toBe(true);
  expect((await repository.getLatestResumeImportRun())?.status).toBe("failed");
});

test("an empty evidence stage completes without a second read or a saved diagnostic", async () => {
  const ai = createAiClient();
  let evidenceCalls = 0;
  const { profileWork } = createProfileServiceHarness({
    aiClient: {
      ...ai,
      getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: (input) => {
        if (input.stage === "shared_memory") evidenceCalls += 1;
        return Promise.resolve({
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: "Test",
          candidates:
            input.stage === "identity_summary"
              ? [
                  createStageCandidate({
                    target: {
                      section: "identity",
                      key: "fullName",
                      recordId: null,
                    },
                    label: "Name",
                    value: seed.profile.fullName,
                    confidence: 0.95,
                    overall: 0.95,
                    sourceBlockIds: [bundle.blocks[0]!.id],
                  }),
                ]
              : [],
          notes: ["Internal extraction diagnostic"],
        });
      },
    },
  });
  const result = await profileWork.runResumeImport({
    baseResume: {
      ...seed.profile.baseResume,
      textContent: seed.profile.fullName,
    },
    documentBundle: { ...bundle, fullText: seed.profile.fullName },
  });
  expect(evidenceCalls).toBe(1);
  expect(result.latestResumeImportRun?.warnings).not.toContain(
    "Internal extraction diagnostic",
  );
  expect(JSON.stringify(result.profile)).not.toContain(
    "Internal extraction diagnostic",
  );
  expect(
    result.latestResumeImportRun?.timing?.textStages.find(
      (stage) => stage.stage === "shared_memory",
    )?.status,
  ).toBe("completed");
});

test("evidence appears before a slow visual scan and survives its later save", async () => {
  const ai = createAiClient();
  let releaseEvidence!: () => void;
  let releaseVision!: () => void;
  const evidenceWait = new Promise<void>((resolve) => {
    releaseEvidence = resolve;
  });
  const visionWait = new Promise<void>((resolve) => {
    releaseVision = resolve;
  });
  const { profileWork, repository } = createProfileServiceHarness({
    aiClient: {
      ...ai,
      getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: async (input) => {
        if (input.stage === "shared_memory") await evidenceWait;
        return {
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: "Test",
          candidates:
            input.stage === "shared_memory"
              ? [
                  createStageCandidate({
                    target: {
                      section: "proof_point",
                      key: "record",
                      recordId: "proof_before_vision",
                    },
                    label: "Delivered work",
                    value: {
                      title: "Delivered work",
                      claim: "Delivered work on time",
                    },
                    sourceBlockIds: [bundle.blocks[0]!.id],
                    confidence: 0.95,
                    overall: 0.95,
                  }),
                ]
              : input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      sourceBlockIds: [bundle.blocks[0]!.id],
                      confidence: 0.95,
                      overall: 0.95,
                    }),
                  ]
                : [],
          notes: [],
        };
      },
    },
    visionProvider: {
      getStatus: () => ({
        ...ai.getStatus(),
        role: "vision",
        kind: "openai_compatible_vision",
      }),
      extractResumeVision: async () => {
        await visionWait;
        return {
          analysisProviderKind: "openai_compatible_vision",
          analysisProviderLabel: "Slow scan",
          primaryErrorMessage: null,
          candidates: [],
          notes: [],
          warnings: [],
        };
      },
    },
  });
  const sourceResumeId = seed.profile.baseResume.id;
  const importing = profileWork.runResumeImport({
    baseResume: {
      ...seed.profile.baseResume,
      textContent: seed.profile.fullName,
    },
    documentBundle: { ...bundle, fullText: seed.profile.fullName },
    visionArtifact: {
      id: "slow_visual_scan",
      runId: "seed_run",
      sourceResumeId,
      sourceFileKind: "pdf",
      createdAt: "2026-10-04T00:00:00.000Z",
      retained: "temporary",
      warnings: [],
      pages: [
        {
          id: "page_1",
          sourceResumeId,
          sourceFileKind: "pdf",
          pageNumber: 1,
          renderKind: "pdf_page_image",
          mimeType: "image/png",
          width: 100,
          height: 100,
          byteLength: 4,
          sha256: "abc123",
          dataUrl: "data:image/png;base64,AAAA",
          storagePath: null,
          retained: "temporary",
          generatedAt: "2026-10-04T00:00:00.000Z",
          warnings: [],
        },
      ],
    },
  });
  releaseEvidence();
  const result = await importing;
  const runId = result.latestResumeImportRun!.id;
  await vi.waitFor(async () =>
    expect(
      (await repository.listResumeImportFieldCandidates({ runId })).some(
        (candidate) => candidate.target.recordId === "proof_before_vision",
      ),
    ).toBe(true),
  );
  expect(
    (await repository.getLatestResumeImportRun())?.modelRoles?.vision.status,
  ).toBe("running");
  releaseVision();
  await vi.waitFor(async () =>
    expect(
      (await repository.getLatestResumeImportRun())?.modelRoles?.vision.status,
    ).toBe("completed"),
  );
  expect(
    (await repository.listResumeImportFieldCandidates({ runId })).some(
      (candidate) => candidate.target.recordId === "proof_before_vision",
    ),
  ).toBe(true);
  expect(
    (await repository.getLatestResumeImportRun())?.timing?.textStages.some(
      (stage) =>
        stage.stage === "shared_memory" && stage.status === "completed",
    ),
  ).toBe(true);
});

test.each([true, false])(
  "starts all text reads together and finalizes with their evidence (late: %s)",
  async (late) => {
    const ai = createAiClient();
    const stages = [
      "identity_summary",
      "experience",
      "background",
      "shared_memory",
    ] as const;
    const releases = new Map<string, () => void>();
    const gates = new Map(
      stages.map((stage) => [
        stage,
        new Promise<void>((resolve) => releases.set(stage, resolve)),
      ]),
    );
    const started: string[] = [];
    let active = 0,
      peak = 0;
    const { profileWork, repository } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: async (input) => {
          started.push(input.stage);
          active++;
          peak = Math.max(peak, active);
          await gates.get(input.stage);
          active--;
          return {
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Controlled model",
            notes: [],
            candidates:
              input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      confidence: 0.95,
                      overall: 0.95,
                      sourceBlockIds: [bundle.blocks[0]!.id],
                    }),
                  ]
                : input.stage === "shared_memory"
                  ? [
                      createStageCandidate({
                        target: {
                          section: "proof_point",
                          key: "record",
                          recordId: "queued_evidence",
                        },
                        label: "Delivered work",
                        value: {
                          title: "Delivered work",
                          claim: "Delivered work on time",
                        },
                        confidence: 0.95,
                        overall: 0.95,
                        sourceBlockIds: [bundle.blocks[0]!.id],
                      }),
                    ]
                  : [],
          };
        },
      },
    });
    const importing = profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        textContent: seed.profile.fullName,
      },
      documentBundle: { ...bundle, fullText: seed.profile.fullName },
    });
    await vi.waitFor(() => expect(started).toEqual([...stages]));
    expect(peak).toBe(4);
    releases.get("background")!();
    if (!late) {
      releases.get("shared_memory")!();
      await vi.waitFor(() => expect(active).toBe(2));
    }
    releases.get("identity_summary")!();
    releases.get("experience")!();
    if (late) {
      await vi.waitFor(() => expect(active).toBe(1));
      // Core import resolves immediately without waiting on slow shared_memory.
      const result = await importing;
      expect(result.profile.fullName).toBe(seed.profile.fullName);
      expect(result.latestResumeImportRun?.completedAt).not.toBeNull();
      expect(
        result.latestResumeImportRun?.timing?.textStages.map(
          (stage) => stage.stage,
        ),
      ).toEqual(["identity_summary", "experience", "background"]);
      expect(active).toBe(1);
      releases.get("shared_memory")!();
      await vi.waitFor(async () =>
        expect(
          (
            await repository.listResumeImportFieldCandidates({
              runId: result.latestResumeImportRun!.id,
            })
          ).some(
            (candidate) => candidate.target.recordId === "queued_evidence",
          ),
        ).toBe(true),
      );
      await vi.waitFor(async () =>
        expect(
          (await repository.getLatestResumeImportRun())?.timing?.textStages.map(
            (stage) => stage.stage,
          ),
        ).toEqual([...stages]),
      );
    } else {
      const result = await importing;
      expect(result.profile.fullName).toBe(seed.profile.fullName);
      expect(
        result.latestResumeImportRun?.timing?.textStages.map(
          (stage) => stage.stage,
        ),
      ).toEqual([...stages]);
      expect(
        (
          await repository.listResumeImportFieldCandidates({
            runId: result.latestResumeImportRun!.id,
          })
        ).some((candidate) => candidate.target.recordId === "queued_evidence"),
      ).toBe(true);
    }
    expect(
      (await repository.getLatestResumeImportRun())?.timing?.textStages.some(
        (stage) =>
          stage.stage === "shared_memory" && stage.status === "completed",
      ),
    ).toBe(true);
    expect(peak).toBe(4);
    expect(started).toHaveLength(4);
  },
);

describe("background shared_memory enrichment", () => {
  test("unblocks import when shared_memory is slow and merges its profile items in the background", async () => {
    const ai = createAiClient();
    let releaseSharedMemory!: () => void;
    const sharedMemoryGate = new Promise<void>((resolve) => {
      releaseSharedMemory = resolve;
    });
    const transitionSummary =
      "Transitioned from frontend engineering into platform leadership.";
    const resumeText = `${seed.profile.fullName}\n${transitionSummary}`;
    const localBundle = createTestBundle({ fullText: resumeText });
    const { profileWork, repository, service } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: async (input) => {
          if (input.stage === "shared_memory") {
            await sharedMemoryGate;
            return {
              stage: "shared_memory",
              analysisProviderKind: "openai_compatible",
              analysisProviderLabel: "Test",
              notes: [],
              candidates: [
                {
                  ...createStageCandidate({
                    target: {
                      section: "narrative",
                      key: "careerTransitionSummary",
                      recordId: null,
                    },
                    label: "Career transition summary",
                    value: transitionSummary,
                    sourceBlockIds: [localBundle.blocks[0]!.id],
                    confidence: 0.95,
                    overall: 0.95,
                  }),
                  evidenceText: transitionSummary,
                },
              ],
            };
          }
          return {
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Test",
            notes: [],
            candidates:
              input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      sourceBlockIds: [localBundle.blocks[0]!.id],
                      confidence: 0.95,
                      overall: 0.95,
                    }),
                  ]
                : [],
          };
        },
      },
    });

    const result = await profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        textContent: resumeText,
      },
      documentBundle: localBundle,
    });
    expect(result.profile.fullName).toBe(seed.profile.fullName);
    expect(result.resumeImportActive).toBe(false);
    expect(result.profile.narrative.careerTransitionSummary).not.toBe(
      transitionSummary,
    );

    // A concurrent profile edit while shared_memory is still running survives.
    await repository.commitProfileUpdate((current) => ({
      ...current,
      headline: "Edited while shared_memory ran",
    }));

    releaseSharedMemory();

    await vi.waitFor(async () =>
      expect(
        (await repository.getProfile()).narrative.careerTransitionSummary,
      ).toBe(transitionSummary),
    );
    const updatedProfile = await repository.getProfile();
    expect(updatedProfile.headline).toBe("Edited while shared_memory ran");
    await service.stop();
  });

  test("stopping service aborts a deferred shared_memory stage cleanly without failing the applied import", async () => {
    const ai = createAiClient();
    let sharedMemoryAborted = false;
    const { profileWork, repository, service } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: async (input) => {
          if (input.stage === "shared_memory") {
            return await new Promise((_, reject) => {
              input.signal?.addEventListener(
                "abort",
                () => {
                  sharedMemoryAborted = true;
                  reject(
                    new DOMException("Resume import stopped.", "AbortError"),
                  );
                },
                { once: true },
              );
            });
          }
          return {
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Test",
            notes: [],
            candidates:
              input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      sourceBlockIds: [bundle.blocks[0]!.id],
                      confidence: 0.95,
                      overall: 0.95,
                    }),
                  ]
                : [],
          };
        },
      },
    });

    const result = await profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        textContent: seed.profile.fullName,
      },
      documentBundle: { ...bundle, fullText: seed.profile.fullName },
    });
    expect(result.latestResumeImportRun?.status).toBe("applied");

    await expect(
      Promise.race([
        service.stop().then(() => "stopped"),
        new Promise((resolve) =>
          setTimeout(() => resolve("still waiting"), 1000),
        ),
      ]),
    ).resolves.toBe("stopped");
    expect(sharedMemoryAborted).toBe(true);
    expect((await repository.getLatestResumeImportRun())?.status).toBe(
      "applied",
    );
  });

  test("a deferred shared_memory failure leaves the applied import intact and records stage status", async () => {
    const ai = createAiClient();
    let failSharedMemory!: (error: Error) => void;
    const sharedMemoryGate = new Promise<never>((_, reject) => {
      failSharedMemory = reject;
    });
    const { profileWork, repository, service } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: async (input) => {
          if (input.stage === "shared_memory") {
            return await sharedMemoryGate;
          }
          return {
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Test",
            notes: [],
            candidates:
              input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      sourceBlockIds: [bundle.blocks[0]!.id],
                      confidence: 0.95,
                      overall: 0.95,
                    }),
                  ]
                : [],
          };
        },
      },
    });

    const result = await profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        textContent: seed.profile.fullName,
      },
      documentBundle: { ...bundle, fullText: seed.profile.fullName },
    });
    expect(result.latestResumeImportRun?.status).toBe("applied");

    failSharedMemory(new Error("shared_memory provider hiccup"));

    await vi.waitFor(async () =>
      expect(
        (await repository.getLatestResumeImportRun())?.timing?.textStages.find(
          (stage) => stage.stage === "shared_memory",
        )?.status,
      ).toBe("failed"),
    );
    expect((await repository.getLatestResumeImportRun())?.status).toBe(
      "applied",
    );
    await service.stop();
  });
});

describe("clean-text PDF vision skipping", () => {
  const cleanPdfText = [
    seed.profile.fullName,
    "alex.taylor@example.test | +1 555-010-2233 | Berlin, Germany",
    "SUMMARY",
    "Senior full-stack software engineer with 8 years of experience designing, building, and scaling web applications, distributed services, and data-intensive developer tools using TypeScript, React, Node.js, PostgreSQL, and cloud infrastructure.",
    "EXPERIENCE",
    "Northstar Labs — Senior Software Engineer (2022 - Present)",
    "- Architected a multi-region document ingestion pipeline processing over 2 million files per week with 99.95% availability.",
    "- Led migration from monolithic REST endpoints to typed GraphQL and event-driven microservices, cutting median API latency by 42%.",
    "- Mentored six engineers across frontend and platform teams and established automated contract testing.",
    "Copperline Systems — Software Engineer (2019 - 2022)",
    "- Built interactive workflow builders and live analytics dashboards in React and TypeScript for enterprise operations teams.",
    "- Optimized PostgreSQL indexing and batch workers to reduce nightly billing reconciliation runtime from 3 hours to 18 minutes.",
    "EDUCATION",
    "B.Sc. in Computer Science, Technical University of Berlin (2015 - 2019)",
  ].join("\n");

  test("shouldRunResumeVisionAnalysis skips clean high-confidence local_pdf_layout PDFs and runs for sparse/OCR/low-quality PDFs", () => {
    const cleanBundle = createTestBundle({
      fullText: cleanPdfText,
      primaryParserKind: "local_pdf_layout",
      parserKinds: ["local_pdf_layout"],
      routeKind: "native_first",
      qualityScore: 0.94,
    });
    expect(shouldRunResumeVisionAnalysis(cleanBundle)).toBe(false);

    const sparseBundle = createTestBundle({
      fullText: "Alex Taylor\nalex@example.test",
      primaryParserKind: "local_pdf_layout",
      parserKinds: ["local_pdf_layout"],
    });
    expect(shouldRunResumeVisionAnalysis(sparseBundle)).toBe(true);

    const ocrBundle = createTestBundle({
      fullText: cleanPdfText,
      primaryParserKind: "macos_vision_ocr",
      parserKinds: ["macos_vision_ocr"],
      routeKind: "ocr_first",
      qualityScore: 0.9,
    });
    expect(shouldRunResumeVisionAnalysis(ocrBundle)).toBe(true);

    const hybridBundle = createTestBundle({
      fullText: cleanPdfText,
      primaryParserKind: "local_pdf_layout",
      parserKinds: ["local_pdf_layout"],
      routeKind: "hybrid_compare",
      qualityScore: 0.9,
    });
    expect(shouldRunResumeVisionAnalysis(hybridBundle)).toBe(true);

    const lowQualityBundle = createTestBundle({
      fullText: cleanPdfText,
      primaryParserKind: "local_pdf_layout",
      parserKinds: ["local_pdf_layout"],
      routeKind: "native_first",
      qualityScore: 0.62,
    });
    expect(shouldRunResumeVisionAnalysis(lowQualityBundle)).toBe(true);

    const scannedPageBundle = {
      ...cleanBundle,
      pages: [
        {
          ...cleanBundle.pages[0]!,
          quality: {
            ...cleanBundle.pages[0]!.quality!,
            imageCoverageRatio: 0.85,
          },
        },
      ],
    };
    expect(shouldRunResumeVisionAnalysis(scannedPageBundle)).toBe(true);
  });

  test("skips resume_visual_analysis and omits canvas warnings on a clean-text PDF import", async () => {
    const ai = createAiClient();
    const extractResumeVision = vi.fn(() =>
      Promise.resolve({
        analysisProviderKind: "openai_compatible_vision" as const,
        analysisProviderLabel: "Vision",
        primaryErrorMessage: null,
        candidates: [],
        notes: [],
        warnings: [],
      }),
    );
    const cleanBundle = createTestBundle({
      fullText: cleanPdfText,
      primaryParserKind: "local_pdf_layout",
      parserKinds: ["local_pdf_layout"],
      routeKind: "native_first",
      qualityScore: 0.94,
    });
    const { profileWork } = createProfileServiceHarness({
      aiClient: {
        ...ai,
        getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
        extractResumeImportStage: (input) =>
          Promise.resolve({
            stage: input.stage,
            analysisProviderKind: "openai_compatible",
            analysisProviderLabel: "Test",
            candidates:
              input.stage === "identity_summary"
                ? [
                    createStageCandidate({
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Name",
                      value: seed.profile.fullName,
                      confidence: 0.96,
                      overall: 0.96,
                      sourceBlockIds: [cleanBundle.blocks[0]!.id],
                    }),
                  ]
                : [],
            notes: [],
          }),
      },
      visionProvider: {
        getStatus: () => ({
          ...ai.getStatus(),
          role: "vision",
          kind: "openai_compatible_vision",
        }),
        extractResumeVision,
      },
    });

    const sourceResumeId = seed.profile.baseResume.id;
    const result = await profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        fileName: "clean-resume.pdf",
        textContent: cleanPdfText,
      },
      documentBundle: cleanBundle,
      importWarnings: [
        'Local resume image generation failed: Cannot load "@napi-rs/canvas" package.',
      ],
      visionArtifact: {
        id: "clean_pdf_vision_artifact",
        runId: "seed_run",
        sourceResumeId,
        sourceFileKind: "pdf",
        createdAt: "2026-12-01T00:00:00.000Z",
        retained: "temporary",
        warnings: [],
        pages: [
          {
            id: "page_1",
            sourceResumeId,
            sourceFileKind: "pdf",
            pageNumber: 1,
            renderKind: "pdf_page_image",
            mimeType: "image/png",
            width: 1200,
            height: 1600,
            byteLength: 4,
            sha256: "abc123",
            dataUrl: "data:image/png;base64,AAAA",
            storagePath: null,
            retained: "temporary",
            generatedAt: "2026-12-01T00:00:00.000Z",
            warnings: [],
          },
        ],
      },
    });

    expect(extractResumeVision).not.toHaveBeenCalled();
    expect(result.latestResumeImportRun?.modelRoles?.vision.status).toBe(
      "skipped",
    );
    expect(result.latestResumeImportRun?.modelRoles?.vision.warning).toContain(
      "complete, high-confidence text",
    );
    expect(
      result.latestResumeImportRun?.warnings.some((w) =>
        w.includes("@napi-rs/canvas"),
      ),
    ).toBe(false);
  });
});
