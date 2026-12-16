import { describe, expect, test, vi } from "vitest";
import {
  AgentProviderStatusSchema,
  CandidateProfileSchema,
  type AgentProviderStatus,
} from "@nestor/contracts";
import {
  ResumeVisionExtractionResultSchema,
  type ResumeVisionProvider,
} from "@nestor/ai-providers";

import {
  buildResumeAnalysisCacheIdentity,
  resumeAnalysisCacheIdentitiesMatch,
} from "./internal/resume-analysis-cache";
import { createTestBundle } from "./resume-import.test-support";
import {
  createAiClient,
  createSeed,
  createProfileServiceHarness,
} from "./profile-service.test-support";

const SOURCE_SHA = "a".repeat(64);

function createCacheInput() {
  const seed = createSeed();
  const profile = CandidateProfileSchema.parse({
    ...seed.profile,
    baseResume: {
      ...seed.profile.baseResume,
      id: "resume_cache_source",
      sha256: SOURCE_SHA,
    },
  });
  const bundle = createTestBundle({
    fullText: profile.baseResume.textContent ?? "Alex Vanguard",
  });

  return { seed, profile, bundle };
}

describe("resume analysis cache", () => {
  test("reuses unchanged compatible analysis without calling providers again", async () => {
    const { seed, profile, bundle } = createCacheInput();
    const aiClient = createAiClient();
    const extractionSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { repository, profileWork } = createProfileServiceHarness({
      seed: { ...seed, profile },
      aiClient,
    });

    const first = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: bundle,
    });
    const callsAfterFirstRun = extractionSpy.mock.calls.length;
    expect(callsAfterFirstRun).toBeGreaterThan(0);
    expect(first.latestResumeImportRun?.analysisCacheHit).toBe(false);

    // The first import filled the profile and the targeting fields; restore
    // both so the second run's context matches the first.
    await repository.saveProfile(profile);
    await repository.saveSearchPreferences(seed.searchPreferences);
    const second = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: bundle,
    });

    expect(extractionSpy).toHaveBeenCalledTimes(callsAfterFirstRun);
    expect(second.latestResumeImportRun).toMatchObject({
      analysisCacheHit: true,
      analysisCacheSourceRunId: first.latestResumeImportRun?.id,
      analysisCacheIdentity: { sourceSha256: SOURCE_SHA },
    });

    expect(second.latestResumeImportRun?.timing?.textBranchMs).toBe(0);
  });

  test("does not reuse analysis after source bytes or parser version changes", async () => {
    const { seed, profile, bundle } = createCacheInput();
    const aiClient = createAiClient();
    const extractionSpy = vi.spyOn(aiClient, "extractResumeImportStage");
    const { repository, profileWork } = createProfileServiceHarness({
      seed: { ...seed, profile },
      aiClient,
    });

    await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: bundle,
    });
    const callsPerRun = extractionSpy.mock.calls.length;

    const changedBytesProfile = CandidateProfileSchema.parse({
      ...profile,
      baseResume: { ...profile.baseResume, sha256: "b".repeat(64) },
    });
    await repository.saveProfile(changedBytesProfile);
    const changedBytes = await profileWork.runResumeImport({
      baseResume: changedBytesProfile.baseResume,
      documentBundle: bundle,
    });
    expect(extractionSpy).toHaveBeenCalledTimes(callsPerRun * 2);
    expect(changedBytes.latestResumeImportRun?.analysisCacheHit).toBe(false);

    await repository.saveProfile(profile);
    const changedParserBundle = {
      ...bundle,
      parserManifest: bundle.parserManifest
        ? { ...bundle.parserManifest, manifestVersion: "019-test-v2" }
        : undefined,
    };
    const changedParser = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: changedParserBundle,
    });
    expect(extractionSpy).toHaveBeenCalledTimes(callsPerRun * 3);
    expect(changedParser.latestResumeImportRun?.analysisCacheHit).toBe(false);
  });

  test("treats every prompt, schema, policy, provider, and context version as compatibility-critical", () => {
    const { seed, profile, bundle } = createCacheInput();
    const status = createAiClient().getStatus();
    const baseline = buildResumeAnalysisCacheIdentity({
      profile,
      searchPreferences: seed.searchPreferences,
      documentBundle: bundle,
      textProviderStatus: status,
      visionProviderStatus: null,
    });
    expect(baseline).not.toBeNull();

    const incompatible = [
      { promptVersion: "resume-analysis-prompts-v1" },
      { schemaVersion: "resume-analysis-schema-v2" },
      { policyVersion: "resume-analysis-policy-v1" },
      {
        textProviderStatus: {
          ...status,
          model: "different-model",
        },
      },
      {
        searchPreferences: {
          ...seed.searchPreferences,
          targetRoles: ["Different role"],
        },
      },
    ];

    for (const override of incompatible) {
      const candidate = buildResumeAnalysisCacheIdentity({
        profile,
        searchPreferences: seed.searchPreferences,
        documentBundle: bundle,
        textProviderStatus: status,
        visionProviderStatus: null,
        ...override,
      });
      expect(resumeAnalysisCacheIdentitiesMatch(baseline, candidate)).toBe(
        false,
      );
    }
  });

  test("disables caching when no verified source-byte digest is available", () => {
    const { seed, profile, bundle } = createCacheInput();
    const withoutDigest = CandidateProfileSchema.parse({
      ...profile,
      baseResume: { ...profile.baseResume, sha256: null },
    });

    expect(
      buildResumeAnalysisCacheIdentity({
        profile: withoutDigest,
        searchPreferences: seed.searchPreferences,
        documentBundle: bundle,
        textProviderStatus: createAiClient().getStatus(),
        visionProviderStatus: null,
      }),
    ).toBeNull();
  });
  test("never reuses partial provider analysis and refresh always recomputes", async () => {
    const { seed, profile, bundle } = createCacheInput();
    const aiClient = createAiClient();
    const baseExtract = aiClient.extractResumeImportStage.bind(aiClient);
    let firstFailurePending = true;
    const extractionSpy = vi
      .spyOn(aiClient, "extractResumeImportStage")
      .mockImplementation((input) => {
        if (firstFailurePending && input.stage === "identity_summary") {
          firstFailurePending = false;
          return Promise.reject(new Error("transient provider failure"));
        }
        return baseExtract(input);
      });
    const { repository, profileWork } = createProfileServiceHarness({
      seed: { ...seed, profile },
      aiClient,
    });

    await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: bundle,
    });
    const callsAfterPartialRun = extractionSpy.mock.calls.length;
    expect(callsAfterPartialRun).toBeGreaterThan(0);

    await repository.saveProfile(profile);
    const retry = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: bundle,
    });
    expect(extractionSpy.mock.calls.length).toBeGreaterThan(
      callsAfterPartialRun,
    );
    expect(retry.latestResumeImportRun?.analysisCacheHit).toBe(false);

    const callsAfterRetry = extractionSpy.mock.calls.length;
    await repository.saveProfile(profile);
    const refresh = await profileWork.analyzeProfileFromResume();
    expect(extractionSpy.mock.calls.length).toBeGreaterThan(callsAfterRetry);
    expect(refresh.latestResumeImportRun?.trigger).toBe("refresh");
    expect(refresh.latestResumeImportRun?.analysisCacheIdentity).toBeNull();
    expect(refresh.latestResumeImportRun?.analysisCacheHit).toBe(false);
  });

  test("invalidates scanned resume cache when dynamic vision provider status switches from deterministic to a configured route or another model", async () => {
    const { seed, profile } = createCacheInput();
    const scannedBundle = createTestBundle({
      fullText: "Alex Vanguard\nalex.vanguard@example.test",
      routeKind: "ocr_first",
      qualityScore: 0.35,
    });
    const visionArtifact = {
      id: "vision_artifact_cache_1",
      runId: "vision_run_1",
      sourceResumeId: profile.baseResume.id,
      sourceFileKind: "pdf" as const,
      createdAt: "2026-04-10T10:00:00.000Z",
      retained: "temporary" as const,
      pages: [
        {
          id: "vision_page_1",
          sourceResumeId: profile.baseResume.id,
          sourceFileKind: "pdf" as const,
          pageNumber: 1,
          renderKind: "pdf_page_image" as const,
          mimeType: "image/png",
          width: 1200,
          height: 1600,
          byteLength: 4,
          sha256: "c".repeat(64),
          dataUrl: "data:image/png;base64,AAAA",
          storagePath: null,
          retained: "temporary" as const,
          generatedAt: "2026-04-10T10:00:00.000Z",
          warnings: [],
        },
      ],
      warnings: [],
    };

    let currentStatus: AgentProviderStatus = AgentProviderStatusSchema.parse({
      kind: "deterministic",
      role: "vision",
      ready: true,
      label: "Deterministic resume vision fallback",
      model: null,
      baseUrl: null,
    });
    const visionCalls: Array<{ kind: string; model: string | null }> = [];
    const dynamicVisionProvider: ResumeVisionProvider = {
      getStatus: () => currentStatus,
      extractResumeVision: () => {
        visionCalls.push({
          kind: currentStatus.kind,
          model: currentStatus.model,
        });
        return Promise.resolve(
          ResumeVisionExtractionResultSchema.parse({
            analysisProviderKind: currentStatus.kind,
            analysisProviderLabel: currentStatus.label,
            candidates: [],
            notes: [],
            warnings: [],
            fallbackUsed: currentStatus.kind === "deterministic",
          }),
        );
      },
    };

    const aiClient = createAiClient();
    const { repository, profileWork } = createProfileServiceHarness({
      seed: { ...seed, profile },
      aiClient,
      visionProvider: dynamicVisionProvider,
    });

    // 1. Initial scanned import runs with deterministic vision.
    const first = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: scannedBundle,
      visionArtifact,
    });
    expect(first.latestResumeImportRun?.analysisCacheHit).toBe(false);
    expect(
      first.latestResumeImportRun?.analysisCacheIdentity?.visionProviderKind,
    ).toBe("deterministic");
    expect(visionCalls).toEqual([{ kind: "deterministic", model: null }]);

    // 2. Settings > AI configures live vision (Meta Model API / muse-ember-1.1).
    currentStatus = AgentProviderStatusSchema.parse({
      kind: "openai_compatible_vision",
      role: "vision",
      ready: true,
      label: "Resume visual scan",
      model: "muse-ember-1.1",
      baseUrl: "https://api.meta.ai/v1",
      modelContextWindowTokens: 128_000,
    });
    await repository.saveProfile(profile);
    await repository.saveSearchPreferences(seed.searchPreferences);
    const second = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: scannedBundle,
      visionArtifact,
    });
    expect(second.latestResumeImportRun?.analysisCacheHit).toBe(false);
    expect(
      second.latestResumeImportRun?.analysisCacheIdentity?.visionProviderKind,
    ).toBe("openai_compatible_vision");
    expect(
      second.latestResumeImportRun?.analysisCacheIdentity
        ?.visionProviderFingerprint,
    ).not.toBe(
      first.latestResumeImportRun?.analysisCacheIdentity
        ?.visionProviderFingerprint,
    );
    expect(visionCalls).toEqual([
      { kind: "deterministic", model: null },
      { kind: "openai_compatible_vision", model: "muse-ember-1.1" },
    ]);

    // 3. Switching vision model/baseUrl invalidates the previous live cache.
    currentStatus = AgentProviderStatusSchema.parse({
      kind: "openai_compatible_vision",
      role: "vision",
      ready: true,
      label: "Resume visual scan",
      model: "gpt-6.2-sol",
      baseUrl: "https://api.openai.com/v1",
      modelContextWindowTokens: 128_000,
    });
    await repository.saveProfile(profile);
    await repository.saveSearchPreferences(seed.searchPreferences);
    const third = await profileWork.runResumeImport({
      baseResume: profile.baseResume,
      documentBundle: scannedBundle,
      visionArtifact,
    });
    expect(third.latestResumeImportRun?.analysisCacheHit).toBe(false);
    expect(
      third.latestResumeImportRun?.analysisCacheIdentity
        ?.visionProviderFingerprint,
    ).not.toBe(
      second.latestResumeImportRun?.analysisCacheIdentity
        ?.visionProviderFingerprint,
    );
    expect(visionCalls).toHaveLength(3);
    expect(visionCalls[2]).toEqual({
      kind: "openai_compatible_vision",
      model: "gpt-6.2-sol",
    });
  });
});
