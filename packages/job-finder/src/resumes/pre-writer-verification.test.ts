import {
  AI_ACCESS_MESSAGES,
  createDeterministicJobFinderAiClient,
  ModelRequestHttpError,
  type AiAccessStatus,
} from "@nestor/ai-providers";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  DiscoveryRunResultSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type FoundJob,
  type JobPosting,
  type ResumeLevel,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApplicationService } from "../applications/application-service";
import type { AiAccessWatch } from "../internal/ai-access-watch";
import { seedResumeDraft } from "../internal/resume-workspace-structure";
import { createSeed } from "../test-fixtures";
import { createResumeService } from "./resume-service";
import { RESUME_WRITER_VERSION } from "./write-resume";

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
    recheck: () => rechecks.some((fn) => fn()),
  };
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function makeJob(
  index: number,
  overrides: Partial<FoundJob> = {},
): FoundJob {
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
  override: Partial<JobPosting> & { fullPostingText?: boolean },
) {
  const { fullPostingText = true, ...rest } = override;
  return DiscoveryRunResultSchema.parse({
    source: "target_site",
    startedAt: "2026-12-04T10:00:00.000Z",
    completedAt: "2026-12-04T10:00:05.000Z",
    querySummary: "Requested listing",
    warning: null,
    jobs: [
      {
        ...seedJob,
        canonicalUrl: url,
        title,
        ...(fullPostingText
          ? {
              listingDetailFetch: {
                attemptedAt: "2026-12-04T10:00:05.000Z",
                outcome: "enriched",
                method: "page_text",
                detail: "Read this listing page in full.",
              },
            }
          : { detailQuality: "card_only" }),
        ...rest,
      },
    ],
  });
}

async function setupApplyEnv(options: {
  writeResumesOnShortlist: boolean;
  tailoringMode?: "conservative" | "balanced" | "aggressive";
  resumeApplicationMode?: "tailored_per_job" | "original_resume";
  readsByUrl?: Record<
    string,
    Partial<JobPosting> & { fullPostingText?: boolean }
  >;
  aiAccess?: AiAccessWatch;
  createResumeDraft?: (
    input: Parameters<
      ReturnType<typeof createDeterministicJobFinderAiClient>["createResumeDraft"]
    >[0],
    base: ReturnType<typeof createDeterministicJobFinderAiClient>["createResumeDraft"],
  ) => ReturnType<
    ReturnType<typeof createDeterministicJobFinderAiClient>["createResumeDraft"]
  >;
  onDiscovery?: (
    discoveryOptions: AgentDiscoveryOptions,
  ) => Promise<void> | void;
  readInputsWrapper?: (
    base: () => Promise<{
      profile: ReturnType<typeof createSeed>["profile"];
      settings: ReturnType<typeof createSeed>["settings"];
      searchPreferences: ReturnType<typeof createSeed>["searchPreferences"];
    }>,
  ) => Promise<{
    profile: ReturnType<typeof createSeed>["profile"];
    settings: ReturnType<typeof createSeed>["settings"];
    searchPreferences: ReturnType<typeof createSeed>["searchPreferences"];
  }>;
}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-prewriter-"));
  const originalPdfPath = path.join(dir, "original-resume.pdf");
  const tailoredPdfPath = path.join(dir, "tailored-resume.pdf");
  const originalBytes = Buffer.from("%PDF-1.4\n%original-resume\n");
  const tailoredBytes = Buffer.from("%PDF-1.4\n%tailored-resume\n");
  await writeFile(originalPdfPath, originalBytes);
  await writeFile(tailoredPdfPath, tailoredBytes);
  const tailoredSha = createHash("sha256").update(tailoredBytes).digest("hex");

  const store: JobStore = openJobStore(":memory:");
  const seed = createSeed();
  seed.profile.baseResume.storagePath = originalPdfPath;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update(originalBytes)
    .digest("hex");
  seed.settings.writeResumesOnShortlist = options.writeResumesOnShortlist;
  if (options.resumeApplicationMode) {
    seed.settings.resumeApplicationMode = options.resumeApplicationMode;
  }
  if (options.tailoringMode) {
    seed.searchPreferences.tailoringMode = options.tailoringMode;
  }

  const profileStore = createProfileStore(store);
  profileStore.replace(seed.profile);
  const preferences = createPreferencesStore(store);
  preferences.settings.patch({
    fields: {
      writeResumesOnShortlist: options.writeResumesOnShortlist,
      ...(options.resumeApplicationMode
        ? { resumeApplicationMode: options.resumeApplicationMode }
        : {}),
    },
  });
  if (options.tailoringMode) {
    preferences.goals.patch({
      fields: { tailoringMode: options.tailoringMode },
    });
  }

  const applications = createApplicationStore(store);
  const resumes = createResumeStore(store);
  const sendGuards = createSendGuards(store);

  const baseAi = createDeterministicJobFinderAiClient();
  const defaultCreateResumeDraft: typeof baseAi.createResumeDraft = async (
    input,
  ) => ({
    ...(await baseAi.createResumeDraft(input)),
    summary: `Tailored for ${input.job.title} (${input.searchPreferences.tailoringMode}).`,
    coreSkills: ["TypeScript"],
  });
  const createResumeDraft = vi.fn(
    (input: Parameters<typeof baseAi.createResumeDraft>[0]) =>
      options.createResumeDraft
        ? options.createResumeDraft(input, defaultCreateResumeDraft)
        : defaultCreateResumeDraft(input),
  );
  const aiClient = { ...baseAi, createResumeDraft };

  const renderResumeArtifact = vi.fn(() =>
    Promise.resolve({
      format: "pdf" as const,
      fileName: "tailored-resume.pdf",
      storagePath: tailoredPdfPath,
      sha256: tailoredSha,
      pageCount: 1,
      warnings: [],
    }),
  );
  const documentManager = {
    listResumeTemplates: () => [],
    renderResumeArtifact: renderResumeArtifact as never,
    renderResumePreview: vi.fn(),
  };

  const discoveryCalls: Array<{ url: string; siteInstructions: string[] }> = [];
  const runAgentDiscovery = vi.fn(
    async (_source: string, discoveryOptions: AgentDiscoveryOptions) => {
      const url = discoveryOptions.requestedListing!.url;
      discoveryCalls.push({
        url,
        siteInstructions: [...(discoveryOptions.siteInstructions ?? [])],
      });
      await options.onDiscovery?.(discoveryOptions);
      const override = options.readsByUrl?.[url] ?? {
        description:
          "Verified open vacancy: build TypeScript services and own API reliability.",
      };
      return makePostingDiscovery(
        seed.savedJobs[0]!,
        url,
        discoveryOptions.requestedListing!.title,
        override,
      );
    },
  );

  const executeApplicationFlow = vi.fn(
    (
      _source: string,
      input: {
        job: { canonicalUrl: string; title: string };
        resumeArtifact: { filePath: string; level?: ResumeLevel };
      },
    ) =>
      Promise.resolve(
        ApplyExecutionResultSchema.parse({
          state: "ready",
          outcome: "ready_for_review",
          submittedAt: "2026-12-04T10:00:10.000Z",
          nextActionLabel: "Review and send",
          summary: `Prepared ${input.job.title}`,
          detail: "Form filled and ready to review.",
          questions: [],
          blocker: null,
          replay: { lastUrl: input.job.canonicalUrl },
          stepReceipts: [],
        }),
      ),
  );

  const browser = {
    runAgentDiscovery,
    executeApplicationFlow,
    releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
    handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
  } as unknown as BrowserSessionRuntime;

  const baseReadInputs = () =>
    Promise.resolve({
      profile: seed.profile,
      settings: seed.settings,
      searchPreferences: seed.searchPreferences,
    });
  const readInputs = () =>
    options.readInputsWrapper
      ? options.readInputsWrapper(baseReadInputs)
      : baseReadInputs();

  const resumeService = createResumeService({
    store,
    aiClient,
    documentManager,
    readInputs,
    browserRuntime: { runAgentDiscovery },
    ...(options.aiAccess ? { aiAccess: options.aiAccess } : {}),
  });

  const onError = vi.fn();
  const applicationService = createApplicationService({
    jobs: store,
    applications,
    browser,
    aiClient,
    documentManager: documentManager as never,
    authorityRepository: sendGuards as never,
    readInputs,
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    authorizeSending: () => Promise.resolve(null),
    concurrency: 1,
    onError,
    ...(options.aiAccess ? { aiAccess: options.aiAccess } : {}),
  });

  cleanups.push(async () => {
    applicationService.stop();
    resumeService.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  return {
    store,
    applications,
    resumes,
    seed,
    resumeService,
    applicationService,
    createResumeDraft,
    renderResumeArtifact,
    runAgentDiscovery,
    executeApplicationFlow,
    discoveryCalls,
    onError,
  };
}

describe("pre-writer posting verification and on-demand resumes", () => {
  it(
    "makes ZERO resume_writer calls for closed, waitlisted, region-ineligible, and cooldown postings on on-demand Apply while generating normally for an eligible control job",
    { timeout: 15_000 },
    async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "aggressive",
      readsByUrl: {
        // 1. Closed posting returned with fullPostingText: false (verifies rejected card_only reads are never dropped!)
        "https://replica.test/jobs/1": {
          fullPostingText: false,
          description: "404 Not Found — this role has been filled.",
          searchRejection: {
            category: "closed",
            reason: "The posting shows a 404 closed notice.",
          },
        },
        // 2. Waitlisted / closed-intake posting
        "https://replica.test/jobs/2": {
          fullPostingText: false,
          description: "Join our talent community waitlist for future roles.",
          searchRejection: {
            category: "not_a_listing",
            reason:
              "Waitlist / closed intake only; not accepting active applications.",
          },
        },
        // 3. Region-ineligible posting
        "https://replica.test/jobs/3": {
          description:
            "Remote within the United States only. Candidates must physically reside in the US.",
          searchRejection: {
            category: "place",
            reason:
              "Employer requires US physical residence, excluding the candidate.",
          },
        },
        // 4. Employer cooldown posting
        "https://replica.test/jobs/4": {
          description:
            "Candidates may only apply once every 90 days across all open roles.",
          searchRejection: {
            category: "person_exclusion",
            reason:
              "Active 90-day employer cooldown from prior recorded application stop.",
          },
        },
        // 5. Eligible control posting
        "https://replica.test/jobs/5": {
          description:
            "Open worldwide remote TypeScript engineer role building reliable APIs.",
        },
      },
    });

    // Seed a prior cooldown stop for Employer 4 so companyApplicationHistory is passed to the reader.
    const [priorCooldownJob] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(40, {
          company: "Employer 4",
          url: "https://replica.test/jobs/40-prior",
          applyUrl: "https://replica.test/apply/40-prior",
        }),
      ],
    }).added;
    env.store.setStage([priorCooldownJob!], "shortlisted");
    env.applications.applyJobs({ selection: { ids: [priorCooldownJob!] } });
    const priorClaimed = env.applications.claimNext()!;
    env.applications.skip(
      priorClaimed.id,
      priorClaimed.attempt,
      "Employer 4 enforces a 90-day application cooldown.",
    );

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3, 4, 5].map((n) => makeJob(n)),
    }).added;
    const [closedId, waitlistId, regionId, cooldownId, eligibleId] = ids;

    // Start resumeService in on-demand mode and shortlist all 5 jobs: ZERO background resume writes must fire.
    env.resumeService.start();
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await new Promise((resolve) => setTimeout(resolve, 1_800));
    expect(env.createResumeDraft).not.toHaveBeenCalled();

    // Queue all 5 jobs for on-demand Apply without any pre-written resumes.
    const queued = env.applications.applyJobs(
      { selection: { ids } },
      "confirm_before_submit",
    );
    expect(queued).toMatchObject({ queued: 5, notReady: 0, skipped: [] });

    await env.applicationService.start();

    // Wait for all 5 applications to settle.
    await vi.waitFor(
      () => {
        expect(env.onError).not.toHaveBeenCalled();
        const rows = env.applications.forJobs(ids);
        expect(rows).toHaveLength(5);
        expect(
          rows.map((row) => ({ jobId: row.jobId, state: row.state })),
        ).toEqual([
          { jobId: closedId, state: "closed" },
          { jobId: waitlistId, state: "skipped" },
          { jobId: regionId, state: "skipped" },
          { jobId: cooldownId, state: "skipped" },
          { jobId: eligibleId, state: "ready" },
        ]);
      },
      { timeout: 10_000 },
    );

    const byJob = new Map(
      env.applications.forJobs(ids).map((row) => [row.jobId, row]),
    );
    expect(byJob.get(closedId!)?.state).toBe("closed");
    expect(byJob.get(closedId!)?.error).toContain("404 closed notice");
    expect(byJob.get(waitlistId!)?.state).toBe("skipped");
    expect(byJob.get(waitlistId!)?.error).toContain("Waitlist / closed intake");
    expect(byJob.get(regionId!)?.state).toBe("skipped");
    expect(byJob.get(regionId!)?.error).toContain("US physical residence");
    expect(byJob.get(cooldownId!)?.state).toBe("skipped");
    expect(byJob.get(cooldownId!)?.error).toContain("90-day employer cooldown");
    expect(byJob.get(eligibleId!)?.state).toBe("ready");

    // Employer 4's recorded cooldown history was supplied as facts to the posting reader.
    const cooldownRead = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/4",
    );
    expect(cooldownRead?.siteInstructions.join("\n")).toContain(
      "Employer 4 enforces a 90-day application cooldown.",
    );

    // PROOF: ZERO resume_writer calls for all 4 early exits; EXACTLY ONE for the eligible control job.
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft.mock.calls[0]?.[0].job.canonicalUrl).toBe(
      "https://replica.test/jobs/5",
    );
    expect(
      env.createResumeDraft.mock.calls[0]?.[0].searchPreferences.tailoringMode,
    ).toBe("aggressive");
    expect(env.resumes.get(eligibleId!)?.state).toBe("ready");
    expect(env.resumes.get(eligibleId!)?.draft?.writerVersion).toBe(
      RESUME_WRITER_VERSION,
    );
    expect(env.resumes.get(closedId!)).toBeNull();
    expect(env.resumes.get(waitlistId!)).toBeNull();
    expect(env.resumes.get(regionId!)).toBeNull();
    expect(env.resumes.get(cooldownId!)).toBeNull();
    expect(env.executeApplicationFlow).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "original",
      resumeApplicationMode: "original_resume" as const,
      tailoringMode: "balanced" as const,
      expectedLevel: "original" as const,
      expectedWriterCalls: 0,
    },
    {
      label: "light (conservative)",
      resumeApplicationMode: "tailored_per_job" as const,
      tailoringMode: "conservative" as const,
      expectedLevel: "light" as const,
      expectedWriterCalls: 1,
    },
    {
      label: "tailored (balanced)",
      resumeApplicationMode: "tailored_per_job" as const,
      tailoringMode: "balanced" as const,
      expectedLevel: "tailored" as const,
      expectedWriterCalls: 1,
    },
    {
      label: "aggressive",
      resumeApplicationMode: "tailored_per_job" as const,
      tailoringMode: "aggressive" as const,
      expectedLevel: "aggressive" as const,
      expectedWriterCalls: 1,
    },
  ])(
    "preserves ADR 0018 tailoring mode $label on on-demand Apply",
    async ({
      resumeApplicationMode,
      tailoringMode,
      expectedLevel,
      expectedWriterCalls,
    }) => {
      const env = await setupApplyEnv({
        writeResumesOnShortlist: false,
        resumeApplicationMode,
        tailoringMode,
      });
      const [jobId] = env.store.saveFoundJobs({
        searchId: null,
        jobs: [makeJob(100)],
      }).added;
      env.store.moveJobs({ selection: { ids: [jobId!] }, to: "shortlisted" });
      env.applications.applyJobs(
        { selection: { ids: [jobId!] } },
        "confirm_before_submit",
      );
      await env.applicationService.start();
      await vi.waitFor(
        () => expect(env.executeApplicationFlow).toHaveBeenCalledOnce(),
        { timeout: 10_000 },
      );

      expect(env.createResumeDraft).toHaveBeenCalledTimes(expectedWriterCalls);
      const savedResume = env.resumes.get(jobId!)!;
      expect(savedResume.state).toBe("ready");
      expect(savedResume.level).toBe(expectedLevel);
      if (expectedWriterCalls === 1) {
        expect(
          env.createResumeDraft.mock.calls[0]?.[0].searchPreferences
            .tailoringMode,
        ).toBe(tailoringMode);
        expect(savedResume.draft?.writerVersion).toBe(RESUME_WRITER_VERSION);
      } else {
        expect(savedResume.draft).toBeNull();
      }
    },
  );

  it("verifies posting status in the background resume queue before invoking resume_writer, skipping closed/waitlisted/region-ineligible/cooldown jobs and writing only the eligible control job", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/11": {
          fullPostingText: false,
          description: "Posting closed.",
          searchRejection: {
            category: "closed",
            reason: "This vacancy is no longer accepting applications.",
          },
        },
        "https://replica.test/jobs/12": {
          fullPostingText: false,
          description: "Talent pool waitlist.",
          searchRejection: {
            category: "not_a_listing",
            reason: "Closed intake waitlist only.",
          },
        },
        "https://replica.test/jobs/13": {
          description: "UK residents only.",
          searchRejection: {
            category: "place",
            reason: "Restricted to UK residents.",
          },
        },
        "https://replica.test/jobs/14": {
          description: "One application per 6 months.",
          searchRejection: {
            category: "person_exclusion",
            reason: "Active 6-month cooldown applies.",
          },
        },
        "https://replica.test/jobs/15": {
          description: "Requires existing US work authorization.",
          searchRejection: {
            category: "place",
            reason: "Requires existing US work authorization.",
          },
        },
        "https://replica.test/jobs/16": {
          description:
            "Open worldwide remote TypeScript engineer building APIs and telemetry.",
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        // Partial/unread jobs verified via live browser read:
        makeJob(11, { facts: { fullListingRead: false } }),
        makeJob(12, { facts: { fullListingRead: false } }),
        makeJob(13, { facts: { fullListingRead: false } }),
        makeJob(14, { facts: { fullListingRead: false } }),
        // Saved full-text job already flagged hard-ineligible by Fit:
        makeJob(15, { facts: { fullListingRead: true } }),
        // Eligible control job:
        makeJob(16, { facts: { fullListingRead: false } }),
      ],
    }).added;
    const [closedId, waitlistId, regionId, cooldownId, fitBlockedId, eligibleId] =
      ids;

    // Job 15 has a non-stale Fit hard eligibility limit stored in DB: passes stored Fit facts to the live reader (no code veto) and skips with 0 writer calls when the live reader confirms ineligibility.
    env.store.setFit([
      {
        id: fitBlockedId!,
        score: 12,
        summary: "Requires existing US work authorization.",
        reasons: [],
        gaps: ["US work authorization"],
        limit: { kind: "eligibility", countries: ["US"] },
      },
    ]);

    env.resumeService.start();
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });

    await vi.waitFor(
      () => {
        expect(env.resumes.get(closedId!)?.state).toBe("failed");
        expect(env.resumes.get(waitlistId!)?.state).toBe("failed");
        expect(env.resumes.get(regionId!)?.state).toBe("failed");
        expect(env.resumes.get(cooldownId!)?.state).toBe("failed");
        expect(env.resumes.get(fitBlockedId!)?.state).toBe("failed");
        expect(env.resumes.get(eligibleId!)?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    expect(env.resumes.get(closedId!)?.error).toContain("no longer accepting");
    expect(env.resumes.get(waitlistId!)?.error).toContain(
      "Closed intake waitlist",
    );
    expect(env.resumes.get(regionId!)?.error).toContain("UK residents");
    expect(env.resumes.get(cooldownId!)?.error).toContain("6-month cooldown");
    expect(env.resumes.get(fitBlockedId!)?.error).toContain(
      "US work authorization",
    );
    const fitBlockedRead = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/15",
    );
    expect(fitBlockedRead?.siteInstructions.join("\n")).toContain(
      '"kind":"eligibility"',
    );

    // ZERO resume_writer calls for all 5 ineligible/closed jobs; EXACTLY ONE for the eligible control job.
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft.mock.calls[0]?.[0].job.canonicalUrl).toBe(
      "https://replica.test/jobs/16",
    );
  });

  it("legacy stale writerVersion rewrite on Apply skips waitlisted, region-ineligible, and cooldown postings with ZERO resume_writer calls", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      readsByUrl: {
        "https://replica.test/jobs/21": {
          searchRejection: {
            category: "not_a_listing",
            reason: "General talent waitlist only.",
          },
        },
        "https://replica.test/jobs/22": {
          searchRejection: {
            category: "place",
            reason: "Canada-only remote restriction.",
          },
        },
        "https://replica.test/jobs/23": {
          searchRejection: {
            category: "person_exclusion",
            reason: "Employer cooldown still active.",
          },
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [21, 22, 23].map((n) => makeJob(n)),
    }).added;
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });

    // Seed legacy drafts (writerVersion: undefined) so Apply triggers a rewrite.
    for (const id of ids) {
      const legacyDraft = {
        ...seedResumeDraft({
          profile: env.seed.profile,
          job: {
            ...env.seed.savedJobs[0]!,
            id: String(id),
          },
          templateId: "classic_ats",
        }),
        writerVersion: undefined,
      };
      env.resumes.startWriting(id, "tailored");
      env.resumes.finishWriting(id, legacyDraft);
    }

    env.applications.applyJobs(
      { selection: { ids } },
      "confirm_before_submit",
    );
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        const rows = env.applications.forJobs(ids);
        expect(rows).toHaveLength(3);
        expect(rows.every((row) => row.state === "skipped")).toBe(true);
      },
      { timeout: 10_000 },
    );

    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.executeApplicationFlow).not.toHaveBeenCalled();
  });

  it("requeues on-demand writeResume failures (transient, AI provider access, rejected model request, abort right as writeResume resolves) so retryPreparation and retryRefusedApplications succeed without deadlock", async () => {
    const access = createScriptedAiAccess();
    let mode: "transient" | "access" | "rejected" | "abort_on_resolve" | "ok" =
      "transient";
    let appIdToStop: number | null = null;
    let stopApplication: ((id: number) => Promise<boolean>) | null = null;

    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      aiAccess: access.watch,
      createResumeDraft: async (input, base) => {
        if (mode === "transient") {
          mode = "ok";
          throw new Error("Transient upstream timeout");
        }
        if (mode === "access") {
          mode = "ok";
          access.set("blocked");
          throw new Error("The AI could not write this resume.", {
            cause: new ModelRequestHttpError(
              "Insufficient balance. Top up at https://model.example.test/billing.",
              402,
              null,
            ),
          });
        }
        if (mode === "rejected") {
          mode = "ok";
          throw new Error("The AI could not write this resume.", {
            cause: new ModelRequestHttpError("Schema rejected", 422, null),
          });
        }
        if (mode === "abort_on_resolve") {
          mode = "ok";
          const draft = await base(input);
          // Abort the application right as writeResume resolves to test the abort-on-resolve race.
          await stopApplication?.(appIdToStop!);
          return draft;
        }
        return base(input);
      },
    });
    stopApplication = (id) => env.applicationService.stopApplication(id);

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [31, 32, 33, 34].map((n) => makeJob(n)),
    }).added;
    const [transientId, accessId, rejectedId, abortId] = ids as [
      number,
      number,
      number,
      number,
    ];
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await env.applicationService.start();

    // 1. Transient error -> resume returns to 'queued', retryPreparation succeeds.
    mode = "transient";
    env.applications.applyJobs({ selection: { ids: [transientId] } });
    await vi.waitFor(() => {
      expect(env.applications.forJobs([transientId])[0]?.state).toBe("failed");
    });
    expect(env.resumes.get(transientId)?.state).toBe("queued");
    const transientApp = env.applications.forJobs([transientId])[0]!;
    expect(env.applicationService.retryPreparation(transientApp.id)).toBe(true);
    await vi.waitFor(() => {
      expect(env.applications.forJobs([transientId])[0]?.state).toBe("ready");
    });
    expect(env.resumes.get(transientId)?.state).toBe("ready");

    // 2. AI provider access refusal -> resume returns to 'queued', AI recovery triggers retryRefusedApplications cleanly.
    mode = "access";
    env.applications.applyJobs({ selection: { ids: [accessId] } });
    await vi.waitFor(() => {
      const app = env.applications.forJobs([accessId])[0];
      expect(app?.state).toBe("failed");
      expect(app?.error).toBe(AI_ACCESS_MESSAGES.funding);
    });
    expect(env.resumes.get(accessId)?.state).toBe("queued");
    access.set("available");
    await vi.waitFor(() => {
      expect(env.applications.forJobs([accessId])[0]?.state).toBe("ready");
    });
    expect(env.resumes.get(accessId)?.state).toBe("ready");

    // 3. Rejected model request -> resume returns to 'queued', app is parked with NESTOR_REQUEST_REJECTED_MESSAGE, and restart retries cleanly.
    mode = "rejected";
    env.applications.applyJobs({ selection: { ids: [rejectedId] } });
    await vi.waitFor(() => {
      const app = env.applications.forJobs([rejectedId])[0];
      expect(app?.state).toBe("queued");
      expect(app?.error).toBe(NESTOR_REQUEST_REJECTED_MESSAGE);
    });
    expect(env.resumes.get(rejectedId)?.state).toBe("queued");
    env.applicationService.stop();
    await env.applicationService.start();
    await vi.waitFor(() => {
      expect(env.applications.forJobs([rejectedId])[0]?.state).toBe("ready");
    });
    expect(env.resumes.get(rejectedId)?.state).toBe("ready");

    // 4. Abort right as writeResume resolves -> resume MUST return to 'queued' (never leaked as 'writing') and emit store.notify.
    mode = "abort_on_resolve";
    env.applications.applyJobs({ selection: { ids: [abortId] } });
    appIdToStop = env.applications.forJobs([abortId])[0]!.id;
    const resumeNotifies: Array<number[] | null> = [];
    const unsubscribe = env.store.onChange((change) => {
      if (change.cause === "resume") resumeNotifies.push(change.ids);
    });
    try {
      await vi.waitFor(() => {
        expect(env.applications.forJobs([abortId])[0]?.state).toBe("stopped");
        expect(env.resumes.get(abortId)?.state).toBe("queued");
      });
      expect(
        resumeNotifies.some((notifiedIds) => notifiedIds?.includes(abortId)),
      ).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it("guards concurrent resumeService (setLevel, setLevel original, finish during listing read) and on-demand Apply without stale-level overwrites or clobbering active leases on start", async () => {
    let releaseApplyWrite!: () => void;
    let enteredApplyWrite!: () => void;
    const applyWriteEntered = new Promise<void>((resolve) => {
      enteredApplyWrite = resolve;
    });
    const applyWriteGate = new Promise<void>((resolve) => {
      releaseApplyWrite = resolve;
    });
    let releaseOriginalWrite!: () => void;
    let enteredOriginalWrite!: () => void;
    const originalWriteEntered = new Promise<void>((resolve) => {
      enteredOriginalWrite = resolve;
    });
    const originalWriteGate = new Promise<void>((resolve) => {
      releaseOriginalWrite = resolve;
    });

    let switchToOriginalDuringDiscoveryJobId: number | null = null;
    let triggerSetLevelOriginal: ((jobId: number) => void) | null = null;

    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "aggressive",
      onDiscovery: (discoveryOptions) => {
        if (
          switchToOriginalDuringDiscoveryJobId !== null &&
          discoveryOptions.requestedListing?.url === "https://replica.test/jobs/43"
        ) {
          triggerSetLevelOriginal?.(switchToOriginalDuringDiscoveryJobId);
        }
      },
      createResumeDraft: async (input, base) => {
        if (
          input.job.canonicalUrl === "https://replica.test/jobs/41" &&
          input.searchPreferences.tailoringMode === "aggressive"
        ) {
          enteredApplyWrite();
          await applyWriteGate;
        }
        if (input.job.canonicalUrl === "https://replica.test/jobs/42") {
          enteredOriginalWrite();
          await originalWriteGate;
        }
        return base(input);
      },
    });
    triggerSetLevelOriginal = (jobId) => {
      env.resumeService.setLevel(jobId, "original");
    };

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [41, 42, 43].map((n) => makeJob(n)),
    }).added;
    const [levelRaceId, originalRaceId, readyDuringReadId] = ids as [
      number,
      number,
      number,
    ];
    switchToOriginalDuringDiscoveryJobId = readyDuringReadId;
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });

    // Start applicationService FIRST (before resumeService) to verify resumeService.start() does NOT clobber active on-demand write lease!
    await env.applicationService.start();

    // Case A: User calls setLevel(levelRaceId, "light") while Apply is mid-writeResume for "aggressive".
    env.applications.applyJobs({ selection: { ids: [levelRaceId] } });
    await applyWriteEntered;
    expect(env.resumes.get(levelRaceId)).toMatchObject({
      level: "aggressive",
      state: "writing",
    });

    // Starting resumeService mid-write MUST NOT requeue/clobber Apply's active writing lease.
    env.resumeService.start();
    expect(env.resumes.get(levelRaceId)).toMatchObject({
      level: "aggressive",
      state: "writing",
    });

    // User switches level to "light": resumeService writes "light".
    env.resumeService.setLevel(levelRaceId, "light");
    await vi.waitFor(() => {
      expect(env.resumes.get(levelRaceId)).toMatchObject({
        level: "light",
        state: "ready",
      });
    });

    // Now Apply's stale "aggressive" write resolves: lease MUST prevent overwriting "light", and Apply reuses the ready "light" resume!
    releaseApplyWrite();
    await vi.waitFor(() => {
      expect(env.applications.forJobs([levelRaceId])[0]?.state).toBe("ready");
    });
    expect(env.resumes.get(levelRaceId)).toMatchObject({
      level: "light",
      state: "ready",
    });
    const savedLightJson = JSON.stringify(env.resumes.get(levelRaceId)?.draft);
    expect(savedLightJson).toContain("conservative");
    expect(savedLightJson).not.toContain("aggressive");

    // Case B: User switches level to "original" while Apply is mid-writeResume -> Apply reuses ready original instead of failing.
    env.applications.applyJobs({ selection: { ids: [originalRaceId] } });
    await originalWriteEntered;
    env.resumeService.setLevel(originalRaceId, "original");
    expect(env.resumes.get(originalRaceId)).toMatchObject({
      level: "original",
      state: "ready",
    });
    releaseOriginalWrite();
    await vi.waitFor(() => {
      expect(env.applications.forJobs([originalRaceId])[0]?.state).toBe("ready");
    });
    expect(env.resumes.get(originalRaceId)).toMatchObject({
      level: "original",
      state: "ready",
      draft: null,
    });

    // Case C: Another writer / setLevel("original") finishes during createResumeListingReader so startWritingLease returns null -> Apply reuses ready resume cleanly.
    env.applications.applyJobs({ selection: { ids: [readyDuringReadId] } });
    await vi.waitFor(() => {
      expect(env.applications.forJobs([readyDuringReadId])[0]?.state).toBe(
        "ready",
      );
    });
    expect(env.resumes.get(readyDuringReadId)).toMatchObject({
      level: "original",
      state: "ready",
    });
  });

  it("does not short-circuit stored fit.limit.kind === 'eligibility' on readFirst: true (on-demand Apply), passing fit facts to the live reader so eligible live pages succeed and ineligible live pages reject with 0 writer calls", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        // Live page turns out to be eligible despite stale/erroneous stored fit limit.
        "https://replica.test/jobs/51": {
          description:
            "Open worldwide remote TypeScript engineer role — applicants welcome globally.",
        },
        // Live page confirms hard US-only restriction -> rejects via 'place'.
        "https://replica.test/jobs/52": {
          description: "US physical residence required.",
          searchRejection: {
            category: "place",
            reason: "Confirmed US-only physical residence on live employer page.",
          },
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [51, 52].map((n) => makeJob(n)),
    }).added;
    const [liveEligibleId, liveIneligibleId] = ids as [number, number];
    // Both jobs have a stored non-stale fit.limit.kind === "eligibility".
    env.store.setFit(
      ids.map((id) => ({
        id,
        score: 10,
        summary: "Stored assessment: requires US work authorization.",
        reasons: [],
        gaps: ["US work authorization"],
        limit: { kind: "eligibility" as const, countries: ["US"] },
      })),
    );
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    env.applications.applyJobs({ selection: { ids } });
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        const byJob = new Map(
          env.applications.forJobs(ids).map((row) => [row.jobId, row]),
        );
        expect(byJob.get(liveEligibleId)?.state).toBe("ready");
        expect(byJob.get(liveIneligibleId)?.state).toBe("skipped");
      },
      { timeout: 10_000 },
    );

    // BOTH jobs opened the live browser posting reader with stored fit facts included in instructions.
    const read51 = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/51",
    );
    const read52 = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/52",
    );
    expect(read51?.siteInstructions.join("\n")).toContain('"kind":"eligibility"');
    expect(read51?.siteInstructions.join("\n")).toContain("extract_jobs rejected");
    expect(read52?.siteInstructions.join("\n")).toContain('"kind":"eligibility"');

    // Eligible live page wrote 1 resume; ineligible live page made 0 resume_writer calls.
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft.mock.calls[0]?.[0].job.canonicalUrl).toBe(
      "https://replica.test/jobs/51",
    );
    expect(env.resumes.get(liveEligibleId)?.state).toBe("ready");
    expect(env.resumes.get(liveIneligibleId)).toBeNull();
  });

  it("retries syncWriteOnShortlist after an initial readInputs rejection and allows explicit rewrite/setLevel to bypass prior skipped state and stored fit eligibility limits", async () => {
    let failFirstReadInputs = true;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readInputsWrapper: (base) => {
        if (failFirstReadInputs) {
          failFirstReadInputs = false;
          return Promise.reject(new Error("Temporary settings read failure"));
        }
        return base();
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [61, 62].map((n) => makeJob(n)),
    }).added;
    const [retrySyncId, explicitRewriteId] = ids as [number, number];

    // Give explicitRewriteId both a prior 'skipped' application and a stored fit eligibility limit.
    env.store.setFit([
      {
        id: explicitRewriteId,
        score: 12,
        summary: "Stored eligibility limit",
        reasons: [],
        gaps: ["Eligibility"],
        limit: { kind: "eligibility", countries: ["US"] },
      },
    ]);
    env.store.setStage([explicitRewriteId], "shortlisted");
    env.resumes.startWriting(explicitRewriteId, "original");
    env.resumes.finishWriting(explicitRewriteId, null);
    env.applications.applyJobs({ selection: { ids: [explicitRewriteId] } });
    const skippedApp = env.applications.claimNext()!;
    env.applications.skip(
      skippedApp.id,
      skippedApp.attempt,
      "Previously skipped by Apply.",
    );

    // Start resumeService while the first readInputs() rejects (syncWriteOnShortlist fails once).
    env.resumeService.start();
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Shortlisting retrySyncId triggers pump() -> retries syncWriteOnShortlist() -> writes automatically!
    env.store.moveJobs({ selection: { ids: [retrySyncId] }, to: "shortlisted" });
    await vi.waitFor(
      () => {
        expect(env.resumes.get(retrySyncId)?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    // Explicit user setLevel / rewrite on explicitRewriteId verifies live with stored fit & prior application facts passed (no stored-state code veto).
    env.resumeService.setLevel(explicitRewriteId, "tailored");
    await vi.waitFor(
      () => {
        expect(env.resumes.get(explicitRewriteId)).toMatchObject({
          level: "tailored",
          state: "ready",
        });
      },
      { timeout: 10_000 },
    );
    const explicitRead = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/62",
    );
    expect(explicitRead?.siteInstructions.join("\n")).toContain(
      "Stored prior application record",
    );
    expect(explicitRead?.siteInstructions.join("\n")).toContain(
      "Previously skipped by Apply.",
    );
  });

  it("passes companyHistory to the pre-writer listing reader when only recordedOutcomes is non-empty", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/71": {
          description:
            "Candidates who were recently rejected may reapply after 6 months.",
          searchRejection: {
            category: "person_exclusion",
            reason: "Recorded prior employer rejection within 6-month cooldown.",
          },
        },
      },
    });

    // Seed a tracker-only recorded rejection (priorSends = [], priorStops = [], recordedOutcomes = [1]).
    const [trackerJobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(70, {
          company: "OutcomeOnly Co",
          url: "https://replica.test/jobs/70-tracker",
          applyUrl: "https://replica.test/apply/70-tracker",
        }),
      ],
    }).added;
    const now = Date.now();
    env.store
      .sql(
        `INSERT INTO tracker (job_id, status, status_at, applied_at)
         VALUES (?, 'rejected', ?, ?)`,
      )
      .run(trackerJobId!, now, now);
    env.store
      .sql(
        `INSERT INTO tracker_events (job_id, kind, at, title, body)
         VALUES (?, 'note', ?, 'Cooldown notice', 'Rejection email: 6-month cooldown applies.')`,
      )
      .run(trackerJobId!, now);

    const [targetId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(71, {
          company: "OutcomeOnly Co",
          url: "https://replica.test/jobs/71",
          applyUrl: "https://replica.test/apply/71",
        }),
      ],
    }).added;
    env.store.moveJobs({ selection: { ids: [targetId!] }, to: "shortlisted" });
    env.applications.applyJobs({ selection: { ids: [targetId!] } });
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([targetId!])[0]?.state).toBe("skipped");
      },
      { timeout: 10_000 },
    );

    const read71 = env.discoveryCalls.find(
      (call) => call.url === "https://replica.test/jobs/71",
    );
    expect(read71?.siteInstructions.join("\n")).toContain(
      "Recorded company application history for OutcomeOnly Co",
    );
    expect(read71?.siteInstructions.join("\n")).toContain("recordedOutcomes");
    expect(env.createResumeDraft).not.toHaveBeenCalled();
  });

  it("propagates redirected/wrong-role mismatch with ZERO resume_writer calls even when full saved text exists, without marking the job closed or skipped", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/81": {
          title: "Principal Finance Controller",
          description:
            "Own financial reporting and quarterly audits — this role is now closed.",
          requestedListingMatch: {
            same: false,
            reason:
              "The link redirected to a Principal Finance Controller vacancy instead of the requested engineer role.",
          },
          // Even when the redirected page is also closed, mismatch wins so the
          // requested job is NOT wrongly marked closed or ineligible.
          searchRejection: {
            category: "closed",
            reason: "The redirected finance role is closed.",
          },
        },
        "https://replica.test/jobs/82": {
          title: "Intern Office Coordinator",
          description: "Support office logistics as a summer intern.",
          requestedListingMatch: {
            same: false,
            reason:
              "The link opened an intern coordinator page instead of the requested role.",
          },
        },
      },
    });

    const [applyJobId, queueJobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        // Full saved description (saved === true!) on on-demand Apply:
        makeJob(81, {
          description:
            "Full saved description for Senior TypeScript Engineer 81: build distributed backend services, lead architecture reviews, and mentor engineers.",
          facts: { fullListingRead: true },
        }),
        // Full saved description with fullListingRead: false for background queue:
        makeJob(82, {
          description:
            "Full saved description for Senior TypeScript Engineer 82: ship TypeScript APIs, own observability, and partner across teams.",
          facts: { fullListingRead: false },
        }),
      ],
    }).added as [number, number];

    env.store.moveJobs({
      selection: { ids: [applyJobId, queueJobId] },
      to: "shortlisted",
    });

    // 1. On-demand Apply path: fails cleanly with mismatch message (not closed/skipped),
    // makes ZERO resume_writer calls, ZERO executeApplicationFlow calls, and ZERO onError calls.
    env.applications.applyJobs(
      { selection: { ids: [applyJobId] } },
      "confirm_before_submit",
    );
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        const app = env.applications.forJobs([applyJobId])[0];
        expect(app?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    const failedApp = env.applications.forJobs([applyJobId])[0]!;
    expect(failedApp.state).toBe("failed");
    expect(failedApp.error).toContain("The listing opened a different role:");
    expect(failedApp.error).toContain("Principal Finance Controller");
    expect(env.resumes.get(applyJobId)).toBeNull();
    expect(env.onError).not.toHaveBeenCalled();
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.executeApplicationFlow).not.toHaveBeenCalled();

    // 2. Background resumeService rewrite path with full saved description:
    // fails cleanly with PostingMismatchError message and makes ZERO resume_writer calls.
    env.resumeService.start();
    env.resumeService.setLevel(queueJobId, "tailored");
    await vi.waitFor(
      () => {
        expect(env.resumes.get(queueJobId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );
    expect(env.resumes.get(queueJobId)?.error).toBe(
      "The listing opened a different role: The link opened an intern coordinator page instead of the requested role. Check the job link before writing its resume.",
    );
    expect(env.createResumeDraft).not.toHaveBeenCalled();
  });
});
