import {
  AI_ACCESS_MESSAGES,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  AI_SERVICE_PAUSED_MESSAGE,
  AiProviderNotConfiguredError,
  NO_AI_PROVIDER_REASON,
  createDeterministicJobFinderAiClient,
  ModelRequestHttpError,
  type AiAccessStatus,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import {
  DiscoveryRunResultSchema,
  JobFilterSchema,
  type DiscoveryAccessBlockerReason,
  type FoundJob,
  type JobPosting,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  openJobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiAccessWatch } from "../internal/ai-access-watch";
import { createSeed } from "../test-fixtures";
import { createDocumentManager } from "../test-runtimes";
import { createResumeService } from "./resume-service";

function createScriptedAiAccess() {
  let status: AiAccessStatus = "unknown";
  const listeners = new Set<(next: AiAccessStatus) => void>();
  const rechecks: Array<() => boolean> = [];
  const watch: AiAccessWatch = {
    status: () => status,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onRefused: () => () => undefined,
    onRecheck: (recheck) => {
      rechecks.push(recheck);
      return () => {
        const index = rechecks.indexOf(recheck);
        if (index >= 0) rechecks.splice(index, 1);
      };
    },
    letCallsThrough: vi.fn(),
  };
  return {
    watch,
    set(next: AiAccessStatus) {
      status = next;
      for (const listener of listeners) listener(next);
    },
  };
}

function makeJob(index: number, overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: `Senior TypeScript Engineer ${index}`,
    company: `Employer ${index}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://replica.test/jobs/${index}`,
    applyUrl: `https://replica.test/apply/${index}`,
    sourceId: "replica",
    sourceLabel: "Replica Board",
    sourceJobId: String(index),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description:
      "Design and ship distributed TypeScript services, collaborate across engineering teams, own API reliability, and mentor peers.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function makePostingDiscovery(
  seedJob: JobPosting,
  url: string,
  title: string,
  override: Partial<JobPosting>,
) {
  return DiscoveryRunResultSchema.parse({
    source: "target_site",
    startedAt: "2026-12-13T10:00:00.000Z",
    completedAt: "2026-12-13T10:00:05.000Z",
    querySummary: "Requested listing",
    warning: null,
    jobs: [
      {
        ...seedJob,
        canonicalUrl: url,
        applicationUrl: url,
        title,
        listingDetailFetch: {
          attemptedAt: "2026-12-13T10:00:05.000Z",
          outcome: "enriched",
          method: "page_text",
          detail: "Verified live employer posting.",
        },
        ...override,
      },
    ],
  });
}

function makeBlockedDiscovery(
  url: string,
  accessBlockerReason: DiscoveryAccessBlockerReason,
  warning: string,
) {
  return DiscoveryRunResultSchema.parse({
    source: "target_site",
    startedAt: "2026-12-13T10:00:00.000Z",
    completedAt: "2026-12-13T10:00:02.000Z",
    querySummary: "Requested listing",
    inventoryCompleteness: "partial",
    jobs: [],
    agentMetadata: {
      steps: 1,
      incomplete: true,
      transcriptMessageCount: 0,
      reviewTranscript: [],
      compactionState: null,
      compactionUsedFallbackTrigger: false,
      phaseCompletionMode:
        accessBlockerReason === "site_protection"
          ? "blocked_site_protection"
          : accessBlockerReason === "auth_required"
            ? "blocked_auth"
            : "blocked_manual",
      phaseCompletionReason: warning,
      accessBlockerReason,
      parkedTab: { tabId: null, url, title: null },
    },
    warning,
  });
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setupEnv(options: {
  tailoringMode?: "conservative" | "balanced" | "aggressive";
  aiAccess?: AiAccessWatch;
  onDiscovery: (url: string, title: string, seedJob: JobPosting) => ReturnType<
    typeof DiscoveryRunResultSchema.parse
  >;
  onCreateResumeDraft?: (
    input: Parameters<JobFinderAiClient["createResumeDraft"]>[0],
    base: JobFinderAiClient["createResumeDraft"],
  ) => ReturnType<JobFinderAiClient["createResumeDraft"]>;
}) {
  const store = openJobStore(":memory:");
  const seed = createSeed();
  const profileStore = createProfileStore(store);
  profileStore.replace(seed.profile);
  const preferences = createPreferencesStore(store);
  preferences.settings.patch({ fields: { writeResumesOnShortlist: true } });
  preferences.goals.patch({
    fields: { tailoringMode: options.tailoringMode ?? "balanced" },
  });

  const baseAi = createDeterministicJobFinderAiClient();
  const createResumeDraft = vi.fn(
    (input: Parameters<JobFinderAiClient["createResumeDraft"]>[0]) =>
      options.onCreateResumeDraft
        ? options.onCreateResumeDraft(
            input,
            baseAi.createResumeDraft.bind(baseAi),
          )
        : baseAi.createResumeDraft(input),
  );
  const aiClient: JobFinderAiClient = {
    ...baseAi,
    createResumeDraft,
  };

  const discoveryCalls: string[] = [];
  const browserRuntime: Pick<BrowserSessionRuntime, "runAgentDiscovery"> = {
    runAgentDiscovery: vi.fn(
      (_source, agentOptions: AgentDiscoveryOptions) => {
        const url =
          agentOptions.requestedListing?.url ?? agentOptions.startingUrls[0]!;
        const title = agentOptions.requestedListing?.title ?? "Role";
        discoveryCalls.push(url);
        return Promise.resolve().then(() =>
          options.onDiscovery(url, title, seed.savedJobs[0]!),
        );
      },
    ),
  };

  const documentManager = {
    ...createDocumentManager(),
    renderResumeArtifact: vi.fn(() => Promise.resolve({
      id: "art-1",
      format: "pdf" as const,
      fileName: "resume.pdf",
      storagePath: "/tmp/resume.pdf",
      sha256: "b".repeat(64),
      pageCount: 1,
      lastPageFillRatio: 0.78,
      lastPageLineCount: 38,
      warnings: [],
    })),
    discardResumeArtifact: vi.fn(() => Promise.resolve()),
    renderResumePreview: vi.fn(() => Promise.resolve({
      html: "<div>Preview</div>",
      pageCount: 1,
    })),
  };

  const buildService = () =>
    createResumeService({
      store,
      aiClient,
      documentManager,
      browserRuntime,
      ...(options.aiAccess ? { aiAccess: options.aiAccess } : {}),
      readInputs: () => Promise.resolve({
        profile: profileStore.read(),
        searchPreferences: preferences.goals.read(),
        settings: preferences.settings.read(),
      }),
    });

  const service = buildService();
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  cleanups.push(() => {
    service.stop();
    store.close();
  });

  return {
    store,
    resumes,
    applications,
    service,
    buildService,
    discoveryCalls,
    createResumeDraft,
  };
}

describe("resume failure attribution, right-step retry, and survival", () => {
  it("classifies AI access warnings from browser discovery as ai_access (never recoverableRead/Posting unverified), preserves structured accessBlockerReason when warning is set, and keeps exclusionKind on person_exclusion", async () => {
    const aiAccess = createScriptedAiAccess();
    let aiMode: "funding" | "open" = "funding";
    const env = setupEnv({
      aiAccess: aiAccess.watch,
      onDiscovery: (url, title, seedJob) => {
        if (url.endsWith("/1")) {
          if (aiMode === "funding") {
            aiAccess.set("blocked");
            return DiscoveryRunResultSchema.parse({
              source: "target_site",
              startedAt: "2026-12-13T10:00:00.000Z",
              completedAt: "2026-12-13T10:00:01.000Z",
              querySummary: "Requested listing",
              inventoryCompleteness: "unknown",
              jobs: [],
              agentMetadata: null,
              warning: AI_ACCESS_MESSAGES.funding,
            });
          }
          return makePostingDiscovery(seedJob, url, title, {
            description:
              "Open remote TypeScript platform role with distributed systems ownership.",
          });
        }
        if (url.endsWith("/2")) {
          return makeBlockedDiscovery(
            url,
            "site_protection",
            "Could not verify this posting because a site security check blocked access. Turnstile challenge did not clear.",
          );
        }
        if (url.endsWith("/3")) {
          return makePostingDiscovery(seedJob, url, title, {
            searchRejection: {
              category: "person_exclusion",
              exclusionKind: "cooldown",
              reason: "90-day reapplication cooldown applies.",
            },
          });
        }
        return DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: "2026-12-13T10:00:00.000Z",
          completedAt: "2026-12-13T10:00:01.000Z",
          querySummary: "Requested listing",
          inventoryCompleteness: "unknown",
          jobs: [],
          agentMetadata: null,
          warning: AI_SERVICE_PAUSED_MESSAGE,
        });
      },
    });

    const [aiFundingId, siteBlockedId, cooldownId, aiPausedId] =
      env.store.saveFoundJobs({
        searchId: null,
        jobs: [makeJob(1), makeJob(2), makeJob(3), makeJob(4)],
      }).added as [number, number, number, number];

    env.service.start();
    env.store.moveJobs({
      selection: { ids: [aiFundingId, siteBlockedId, cooldownId, aiPausedId] },
      to: "shortlisted",
    });
    // Trigger each job explicitly since job 1 switches aiAccess to blocked mid-batch.
    env.service.rewrite(siteBlockedId);
    env.service.rewrite(cooldownId);
    env.service.rewrite(aiPausedId);

    await vi.waitFor(
      () => {
        expect(env.resumes.get(aiFundingId)?.state).toBe("failed");
        expect(env.resumes.get(siteBlockedId)?.state).toBe("failed");
        expect(env.resumes.get(cooldownId)?.state).toBe("failed");
        expect(env.resumes.get(aiPausedId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    // 1. Browser discovery AI access failure is recorded as ai_access, NOT recoverableRead/unverified.
    expect(env.resumes.get(aiFundingId)).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.funding,
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    });
    expect(env.resumes.get(aiFundingId)?.recoverableRead).toBeUndefined();
    expect(env.resumes.get(aiFundingId)?.postingResult).toBeUndefined();
    expect(env.resumes.get(aiPausedId)).toMatchObject({
      state: "failed",
      error: AI_SERVICE_PAUSED_MESSAGE,
      failure: { stage: "verify", kind: "ai_access" },
    });
    expect(env.resumes.get(aiPausedId)?.recoverableRead).toBeUndefined();
    // AI access failures are NOT apply-ready!
    expect(
      env.applications.applyJobs({ selection: { ids: [aiFundingId] } }),
    ).toMatchObject({ queued: 0, notReady: 1 });

    // 2. Site security blocker keeps structured accessBlockerReason even when discovery.warning is present.
    expect(env.resumes.get(siteBlockedId)).toMatchObject({
      state: "failed",
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });
    expect(env.resumes.get(siteBlockedId)?.postingResult).toBeUndefined();
    expect(env.resumes.get(siteBlockedId)?.error).toContain("Turnstile");

    // 3. person_exclusion preserves exclusionKind: "cooldown".
    expect(env.resumes.get(cooldownId)?.postingResult).toEqual({
      category: "person_exclusion",
      reason: "90-day reapplication cooldown applies.",
      exclusionKind: "cooldown",
    });

    const counts = env.resumes.statusCounts(
      JobFilterSchema.parse({ stage: "shortlisted" }),
    );
    expect(counts).toMatchObject({
      ai_access: 2,
      unverified: 1,
      person_exclusion: 1,
    });
    expect(counts.write_failed ?? 0).toBe(0);

    // 4. When AI access recovers, aiFundingId retries at Stage 1 and writes cleanly.
    aiMode = "open";
    aiAccess.set("available");
    await vi.waitFor(
      () => expect(env.resumes.get(aiFundingId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(
      env.discoveryCalls.filter((url) => url.endsWith("/1")).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("retries Stage 2 generation and AI access failures directly at Stage 2 without repeating Stage 1 browser verification", async () => {
    const aiAccess = createScriptedAiAccess();
    let genAttempts = 0;
    let aiStage2Attempts = 0;

    const env = setupEnv({
      aiAccess: aiAccess.watch,
      onDiscovery: (url, title, seedJob) =>
        makePostingDiscovery(seedJob, url, title, {
          description:
            "Verified full employer posting for Senior TypeScript Engineer.",
        }),
      onCreateResumeDraft: async (input, base) => {
        if (input.job.canonicalUrl.endsWith("/11")) {
          genAttempts += 1;
          if (genAttempts === 1) {
            throw new Error("Model output failed schema check.");
          }
        }
        if (input.job.canonicalUrl.endsWith("/12")) {
          aiStage2Attempts += 1;
          if (aiStage2Attempts === 1) {
            aiAccess.set("blocked");
            throw new ModelRequestHttpError(
              "Insufficient credit balance.",
              402,
              null,
            );
          }
        }
        return base(input);
      },
    });

    const [genFailId, aiStage2Id] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(11), makeJob(12)],
    }).added as [number, number];

    env.service.start();
    env.store.moveJobs({
      selection: { ids: [genFailId, aiStage2Id] },
      to: "shortlisted",
    });

    await vi.waitFor(
      () => {
        expect(env.resumes.get(genFailId)?.state).toBe("failed");
        expect(env.resumes.get(aiStage2Id)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    expect(env.resumes.get(genFailId)?.failure).toEqual({
      stage: "write",
      kind: "generation",
      verifiedListing: true,
    });
    expect(env.resumes.get(aiStage2Id)?.failure).toEqual({
      stage: "write",
      kind: "ai_access",
      accessReason: "funding",
      verifiedListing: true,
    });
    expect(env.discoveryCalls.filter((u) => u.endsWith("/11"))).toHaveLength(1);
    expect(env.discoveryCalls.filter((u) => u.endsWith("/12"))).toHaveLength(1);

    // Retry Stage 2 generation failure: MUST skip Stage 1 verification (still 1 discovery call!).
    env.service.rewrite(genFailId);
    await vi.waitFor(
      () => expect(env.resumes.get(genFailId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(env.discoveryCalls.filter((u) => u.endsWith("/11"))).toHaveLength(1);
    expect(genAttempts).toBe(2);

    // Recover AI access for Stage 2 AI failure: MUST also skip Stage 1 verification!
    aiAccess.set("available");
    await vi.waitFor(
      () => expect(env.resumes.get(aiStage2Id)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(env.discoveryCalls.filter((u) => u.endsWith("/12"))).toHaveLength(1);
    expect(aiStage2Attempts).toBe(2);
  });

  it(
    "resumes at Stage 2 after app restart mid-write, and preserves prior approved resume across failed rewrite and restart",
    async () => {
    let releaseFirstStage2!: () => void;
    let stage2Started!: () => void;
    const stage2Entered = new Promise<void>((resolve) => {
      stage2Started = resolve;
    });
    let restartJobCalls = 0;
    let failAggressive = false;

    const env = setupEnv({
      onDiscovery: (url, title, seedJob) =>
        makePostingDiscovery(seedJob, url, title, {
          description:
            "Verified live posting for distributed systems backend role.",
        }),
      onCreateResumeDraft: async (input, base) => {
        if (input.job.canonicalUrl.endsWith("/21")) {
          restartJobCalls += 1;
          if (restartJobCalls === 1) {
            stage2Started();
            await new Promise<void>((resolve, reject) => {
              releaseFirstStage2 = resolve;
              input.signal?.addEventListener("abort", () =>
                reject(new DOMException("Aborted", "AbortError")),
              );
            });
          }
        }
        if (input.job.canonicalUrl.endsWith("/22") && failAggressive) {
          throw new Error("Aggressive draft writer error.");
        }
        return base(input);
      },
    });

    const [restartId, surviveId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(21), makeJob(22)],
    }).added as [number, number];

    // 1. Start job 21 and stop service mid-Stage-2 to simulate app restart.
    env.service.start();
    env.store.moveJobs({ selection: { ids: [restartId] }, to: "shortlisted" });
    await stage2Entered;
    expect(env.discoveryCalls.filter((u) => u.endsWith("/21"))).toHaveLength(1);
    expect(env.resumes.isListingVerified(restartId)).toBe(true);
    env.service.stop();
    releaseFirstStage2?.();

    // 2. New ResumeService instance starts on same DB -> resumes Stage 2 directly (still 1 discovery call!).
    const restarted = env.buildService();
    cleanups.push(() => restarted.stop());
    restarted.start();
    await vi.waitFor(
      () => expect(env.resumes.get(restartId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(env.discoveryCalls.filter((u) => u.endsWith("/21"))).toHaveLength(1);
    expect(restartJobCalls).toBe(2);

    // 3. Job 22 gets a ready approved Tailored resume, then switches to Aggressive which fails, then app restarts.
    env.store.moveJobs({ selection: { ids: [surviveId] }, to: "shortlisted" });
    await vi.waitFor(
      () => expect(env.resumes.get(surviveId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    const approved = await restarted.approve(
      surviveId,
      env.resumes.get(surviveId)!.updatedAt,
    );
    expect(approved.approvedAt).not.toBeNull();
    expect(env.store.getJob(surviveId)?.stage).toBe("resume");

    failAggressive = true;
    const changed = restarted.setLevel(surviveId, "aggressive");
    await vi.waitFor(
      () => expect(env.resumes.get(surviveId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );
    restarted.stop();

    // After restart, previous approved Tailored resume is still intact and restorable!
    const afterRestart = env.buildService();
    cleanups.push(() => afterRestart.stop());
    afterRestart.start();
    const failedView = afterRestart.get(surviveId).resume;
    expect(failedView?.state).toBe("failed");
    expect(failedView?.previousLevel).toBe("tailored");
    expect(failedView?.levelChangeId).toBe(changed.levelChangeId);
    const restored = afterRestart.undoLevel(surviveId, changed.levelChangeId!);
    expect(restored.state).toBe("ready");
    expect(restored.level).toBe("tailored");
    expect(restored.approvedAt).not.toBeNull();
    expect(env.store.getJob(surviveId)?.stage).toBe("resume");
    },
    15_000,
  );

  it(
    "keeps Aggressive unverified jobs non-appliable and preserves exact-file approval after recheck succeeds",
    async () => {
      let blocked = true;
      const env = setupEnv({
        tailoringMode: "aggressive",
        onDiscovery: (url, title, seedJob) => {
          if (blocked) {
            return makeBlockedDiscovery(
              url,
              "auth_required",
              "Could not verify this posting because the site requires sign-in.",
            );
          }
          return makePostingDiscovery(seedJob, url, title, {
            description:
              "Senior TypeScript Engineer building high-throughput APIs.",
          });
        },
      });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(31)],
    }).added as [number];

    env.service.start();
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );

    expect(env.resumes.get(jobId)).toMatchObject({
      level: "aggressive",
      recoverableRead: true,
      failure: { stage: "verify", kind: "auth_required" },
    });
    // Aggressive unverified posting MUST NOT be apply-ready!
    expect(env.resumes.applyReadyIds([jobId]).has(jobId)).toBe(false);

    blocked = false;
    env.service.rewrite(jobId);
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );

    // Still requires exact-file approval before Apply!
    expect(env.resumes.applyReadyIds([jobId]).has(jobId)).toBe(false);
    await expect(env.service.approve(jobId)).rejects.toThrow(
      "exact draft you reviewed",
    );
    const exactUpdatedAt = env.resumes.get(jobId)!.updatedAt;
    await env.service.approve(jobId, exactUpdatedAt);
    expect(env.resumes.applyReadyIds([jobId]).has(jobId)).toBe(true);
    },
    15_000,
  );

  it("classifies Stage 1 unconfigured-model warnings/errors and Stage 2 route 404 vs unconfigured model honestly as ai_access/route without marking recoverableRead or generation", async () => {
    const aiAccess = createScriptedAiAccess();
    const env = setupEnv({
      aiAccess: aiAccess.watch,
      onDiscovery: (url, title, seedJob) => {
        if (url.endsWith("/41")) {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-13T10:00:00.000Z",
            completedAt: "2026-12-13T10:00:01.000Z",
            querySummary: "Requested listing",
            inventoryCompleteness: "unknown",
            jobs: [],
            agentMetadata: null,
            warning: NO_AI_PROVIDER_REASON,
          });
        }
        if (url.endsWith("/42")) {
          throw new AiProviderNotConfiguredError();
        }
        return makePostingDiscovery(seedJob, url, title, {
          description:
            "Verified full employer posting for Senior TypeScript Engineer.",
        });
      },
      onCreateResumeDraft: async (input, base) => {
        if (input.job.canonicalUrl.endsWith("/43")) {
          throw new ModelRequestHttpError(
            "Model muse-ember-1.1-free not found",
            404,
            null,
          );
        }
        if (input.job.canonicalUrl.endsWith("/44")) {
          throw new AiProviderNotConfiguredError();
        }
        return base(input);
      },
    });

    const [stage1WarningId, stage1ErrorId, stage2RouteId, stage2UnconfiguredId] =
      env.store.saveFoundJobs({
        searchId: null,
        jobs: [makeJob(41), makeJob(42), makeJob(43), makeJob(44)],
      }).added as [number, number, number, number];

    env.service.start();
    env.store.moveJobs({
      selection: {
        ids: [
          stage1WarningId,
          stage1ErrorId,
          stage2RouteId,
          stage2UnconfiguredId,
        ],
      },
      to: "shortlisted",
    });

    await vi.waitFor(
      () => {
        expect(env.resumes.get(stage1WarningId)?.state).toBe("failed");
        expect(env.resumes.get(stage1ErrorId)?.state).toBe("failed");
        expect(env.resumes.get(stage2RouteId)?.state).toBe("failed");
        expect(env.resumes.get(stage2UnconfiguredId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    expect(env.resumes.get(stage1WarningId)).toMatchObject({
      state: "failed",
      error: AI_MODEL_NOT_CONFIGURED_MESSAGE,
      failure: { stage: "verify", kind: "ai_access", accessReason: "route" },
    });
    expect(env.resumes.get(stage1WarningId)?.recoverableRead).toBeUndefined();

    expect(env.resumes.get(stage1ErrorId)).toMatchObject({
      state: "failed",
      error: AI_MODEL_NOT_CONFIGURED_MESSAGE,
      failure: { stage: "verify", kind: "ai_access", accessReason: "route" },
    });
    expect(env.resumes.get(stage1ErrorId)?.recoverableRead).toBeUndefined();

    expect(env.resumes.get(stage2RouteId)).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.route,
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });

    expect(env.resumes.get(stage2UnconfiguredId)).toMatchObject({
      state: "failed",
      error: AI_MODEL_NOT_CONFIGURED_MESSAGE,
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });
    expect(env.resumes.get(stage2UnconfiguredId)?.error).not.toContain(
      "HTTP 404",
    );

    const counts = env.resumes.statusCounts(
      JobFilterSchema.parse({ stage: "shortlisted" }),
    );
    expect(counts).toMatchObject({ ai_access: 4 });
    expect(counts.write_failed ?? 0).toBe(0);
    expect(counts.unverified ?? 0).toBe(0);
  });
});
