import {
  AI_ACCESS_MESSAGES,
  createDeterministicJobFinderAiClient,
  ModelRequestHttpError,
  type AiAccessStatus,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import { createHttpPageReader } from "@nestor/browser-runtime";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  DiscoveryPageReadError,
  DiscoveryRunResultSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type FoundJob,
  type JobPosting,
  type ReadDiscoveryPostingPage,
  type ResumeLevel,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createDailyRunStore,
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApplicationService } from "../applications/application-service";
import type { AiAccessWatch } from "../internal/ai-access-watch";
import { seedResumeDraft } from "../internal/resume-workspace-structure";
import { createSeed } from "../test-fixtures";
import {
  createResumeListingReader,
  PostingClosedError,
} from "./read-resume-listing";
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
  databasePath?: string;
  writeResumesOnShortlist: boolean;
  tailoringMode?: "conservative" | "balanced" | "aggressive";
  resumeApplicationMode?: "tailored_per_job" | "original_resume";
  readsByUrl?: Record<
    string,
    | (Partial<JobPosting> & { fullPostingText?: boolean })
    | Error
    | (() => (Partial<JobPosting> & { fullPostingText?: boolean }) | Error)
  >;
  waitForBrowserReady?: () => Promise<void>;
  readHttpPage?: ReadDiscoveryPostingPage;
  chatWithTools?: NonNullable<JobFinderAiClient["chatWithTools"]>;
  aiAccess?: AiAccessWatch;
  createResumeDraft?: (
    input: Parameters<
      ReturnType<
        typeof createDeterministicJobFinderAiClient
      >["createResumeDraft"]
    >[0],
    base: ReturnType<
      typeof createDeterministicJobFinderAiClient
    >["createResumeDraft"],
  ) => ReturnType<
    ReturnType<typeof createDeterministicJobFinderAiClient>["createResumeDraft"]
  >;
  onDiscovery?: (
    discoveryOptions: AgentDiscoveryOptions,
  ) =>
    | Promise<ReturnType<typeof DiscoveryRunResultSchema.parse> | void>
    | ReturnType<typeof DiscoveryRunResultSchema.parse>
    | void;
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

  const store: JobStore = openJobStore(options.databasePath ?? ":memory:");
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
  const aiClient: JobFinderAiClient = {
    ...baseAi,
    createResumeDraft,
    ...(options.chatWithTools ? { chatWithTools: options.chatWithTools } : {}),
  };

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

  const discoveryCalls: Array<{
    url: string;
    startingUrls: string[];
    siteInstructions: string[];
    navigationHostnames: string[];
    userProfile: AgentDiscoveryOptions["userProfile"];
  }> = [];
  const runAgentDiscovery = vi.fn(
    async (_source: string, discoveryOptions: AgentDiscoveryOptions) => {
      const url = discoveryOptions.requestedListing!.url;
      discoveryCalls.push({
        url,
        startingUrls: [...(discoveryOptions.startingUrls ?? [])],
        siteInstructions: [...(discoveryOptions.siteInstructions ?? [])],
        navigationHostnames: [...(discoveryOptions.navigationHostnames ?? [])],
        userProfile: discoveryOptions.userProfile,
      });
      const customResult = await options.onDiscovery?.(discoveryOptions);
      if (customResult) return customResult;
      const configured = options.readsByUrl?.[url];
      const resolved =
        typeof configured === "function" ? configured() : configured;
      if (resolved instanceof Error) throw resolved;
      const override = resolved ?? {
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
    ...(options.readHttpPage ? { readHttpPage: options.readHttpPage } : {}),
    ...(options.waitForBrowserReady
      ? { waitForBrowserReady: options.waitForBrowserReady }
      : {}),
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
    ...(options.readHttpPage ? { readHttpPage: options.readHttpPage } : {}),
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
    preferences,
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
        tailoringMode: "balanced",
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

      env.preferences.settings.patch({
        fields: { "aiBehavior.applying.eligibilityConflictBehavior": "skip" },
      });
      env.seed.settings = env.preferences.settings.read();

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
      expect(byJob.get(waitlistId!)?.error).toContain(
        "Waitlist / closed intake",
      );
      expect(byJob.get(regionId!)?.state).toBe("skipped");
      expect(byJob.get(regionId!)?.error).toContain("US physical residence");
      expect(byJob.get(cooldownId!)?.state).toBe("skipped");
      expect(byJob.get(cooldownId!)?.error).toContain(
        "90-day employer cooldown",
      );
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
        env.createResumeDraft.mock.calls[0]?.[0].searchPreferences
          .tailoringMode,
      ).toBe("balanced");
      expect(env.resumes.get(eligibleId!)?.state).toBe("ready");
      expect(env.resumes.get(eligibleId!)?.draft?.writerVersion).toBe(
        RESUME_WRITER_VERSION,
      );
      expect(env.resumes.get(closedId!)).toBeNull();
      expect(env.resumes.get(waitlistId!)).toBeNull();
      expect(env.resumes.get(regionId!)).toBeNull();
      expect(env.resumes.get(cooldownId!)).toBeNull();
      expect(env.executeApplicationFlow).toHaveBeenCalledTimes(1);
    },
  );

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
      const queue = () => env.applications.applyJobs(
        { selection: { ids: [jobId!] } },
        "confirm_before_submit",
      );
      if (expectedLevel === "aggressive") {
        expect(queue()).toMatchObject({
          queued: 0,
          skipped: [{ jobId, reason: "resume_approval_required" }],
        });
        expect(env.createResumeDraft).not.toHaveBeenCalled();
        expect(env.executeApplicationFlow).not.toHaveBeenCalled();
        env.resumeService.start();
        env.resumeService.setLevel(jobId!, "aggressive");
        await vi.waitFor(() =>
          expect(env.resumes.get(jobId!)?.state).toBe("ready"),
        );
        const draft = env.resumes.get(jobId!)!;
        expect(draft.approvedAt).toBeNull();
        expect(queue().queued).toBe(0);
        await env.resumeService.approve(jobId!, draft.updatedAt);
      }
      expect(queue().queued).toBe(1);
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
    const [
      closedId,
      waitlistId,
      regionId,
      cooldownId,
      fitBlockedId,
      eligibleId,
    ] = ids;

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
    expect(env.resumes.get(regionId!)?.postingResult).toEqual({
      category: "place",
      reason: "Restricted to UK residents.",
    });
    expect(env.resumes.get(waitlistId!)?.postingResult?.category).toBe(
      "not_a_listing",
    );
    expect(env.resumes.get(cooldownId!)?.postingResult?.category).toBe(
      "person_exclusion",
    );
    expect(env.resumes.get(closedId!)?.postingResult?.category).toBe("closed");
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

  // Overnight: the shortlist writer settled "ask_once" as "skip", so some
  // selected Poland/UK remote roles stopped on work-auth grounds before
  // Apply could ask, while others went on to Apply under the same setting.
  it("keeps a selected job's place or language conflict for Apply under ask_once and always_apply on the shortlist writer, while skip still reports it", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/71": {
          employerPageLocation: {
            pageUrl: "https://replica.test/jobs/71",
            quote: "Candidates need the right to work in Poland.",
            eligibilityNote: "Polish work authorization is required. Your profile lists Kosovo only.",
          },
          description:
            "Remote in Poland. Candidates need the right to work in Poland. Build TypeScript services.",
        },
        "https://replica.test/jobs/72": {
          description:
            "Remote in the United Kingdom. UK right to work required. Build TypeScript services.",
        },
        "https://replica.test/jobs/73": {
          description: "Remote in Germany. German work permit required.",
          searchRejection: {
            category: "place",
            reason: "German work permit required.",
          },
        },
      },
    });
    const [askOnceId, alwaysApplyId, skipId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [71, 72, 73].map((n) => makeJob(n)),
    }).added as [number, number, number];
    const readFor = (n: number) =>
      env.discoveryCalls
        .filter((call) => call.url === `https://replica.test/jobs/${n}`)
        .at(-1)
        ?.siteInstructions.join("\n") ?? "";
    const reportsConflict =
      "category 'place' if the live/open posting or employer page states an explicit country, region, physical-residence, or work-authorization restriction";
    const keepsConflict =
      "Do NOT reject with category 'place' or for required spoken/written language under 'person_exclusion'";
    env.resumeService.start();

    // Default setting: ask once during Apply.
    expect(
      env.preferences.settings.read().aiBehavior?.applying
        ?.eligibilityConflictBehavior ?? "ask_once",
    ).toBe("ask_once");
    env.store.moveJobs({ selection: { ids: [askOnceId] }, to: "shortlisted" });
    await vi.waitFor(
      () => expect(env.resumes.get(askOnceId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(readFor(71)).toContain(
      "chose to be asked once, during Apply, about any location, residence, work-permit/authorization, or spoken/written language requirement",
    );
    expect(env.store.getJob(askOnceId)?.facts.employerPageLocation?.eligibilityNote)
      .toBe("Polish work authorization is required. Your profile lists Kosovo only.");
    expect(readFor(71)).toContain(keepsConflict);
    expect(readFor(71)).not.toContain(reportsConflict);
    // Closed postings, waitlists, duplicates and cooldowns still stop.
    expect(readFor(71)).toContain(
      "category 'closed' ONLY if the posting itself is proven closed",
    );
    expect(readFor(71)).toContain("exclusionKind: 'cooldown'");

    env.preferences.settings.patch({
      fields: { "aiBehavior.applying.eligibilityConflictBehavior": "always_apply" },
    });
    env.seed.settings = env.preferences.settings.read();
    env.store.moveJobs({
      selection: { ids: [alwaysApplyId] },
      to: "shortlisted",
    });
    await vi.waitFor(
      () => expect(env.resumes.get(alwaysApplyId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(readFor(72)).toContain(
      "authorized applying with their real, accurate details",
    );
    expect(readFor(72)).toContain(keepsConflict);

    env.preferences.settings.patch({
      fields: { "aiBehavior.applying.eligibilityConflictBehavior": "skip" },
    });
    env.seed.settings = env.preferences.settings.read();
    env.store.moveJobs({ selection: { ids: [skipId] }, to: "shortlisted" });
    await vi.waitFor(
      () => expect(env.resumes.get(skipId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );
    expect(readFor(73)).toContain(reportsConflict);
    expect(readFor(73)).not.toContain(keepsConflict);
    expect(env.resumes.get(skipId)?.postingResult).toEqual({
      category: "place",
      reason: "German work permit required.",
    });
    expect(env.createResumeDraft).toHaveBeenCalledTimes(2);
  });

  it("rechecks a restricted role on request and preserves Fit when a later live read is open", async () => {
    let open = false;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      readsByUrl: {
        "https://replica.test/jobs/18": () =>
          open
            ? {
                description:
                  "Remote TypeScript services role. Location to be arranged.",
              }
            : {
                searchRejection: {
                  category: "place",
                  reason: "Northland residents only.",
                },
              },
      },
    });
    const id = env.store.saveFoundJobs({ searchId: null, jobs: [makeJob(18)] })
      .added[0]!;
    env.store.setFit([
      {
        id,
        score: 90,
        summary: "Strong TypeScript experience.",
        reasons: [],
        gaps: [],
      },
    ]);
    env.store.setStage([id], "shortlisted");
    env.resumeService.start();
    env.resumeService.rewrite(id);
    await vi.waitFor(() =>
      expect(env.resumes.get(id)?.postingResult?.category).toBe("place"),
    );
    const revision = env.resumes.get(id)!.updatedAt;
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(
      env.resumeService.list({ stage: "shortlisted" }).resumeRetryCounts,
    ).toEqual({ failures: 0, postings: 1 });
    expect(
      env.applications.applyJobs({ selection: { ids: [id] } }).skipped[0]
        ?.postingResult,
    ).toEqual({ category: "place", reason: "Northland residents only." });
    open = true;
    env.resumeService.rewrite(id, revision);
    expect(env.resumes.get(id)?.postingResult).toBeUndefined();
    await vi.waitFor(() => expect(env.resumes.get(id)?.state).toBe("ready"));
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.store.getJob(id)?.fit?.score).toBe(90);
    expect(env.resumes.statuses([id]).get(id)?.postingResult).toBeUndefined();
    expect(
      env.resumeService.list({ stage: "shortlisted" }).resumeRetryCounts,
    ).toEqual({ failures: 0, postings: 0 });
    expect(() => env.resumeService.rewrite(id, revision)).toThrow("changed");
    expect(env.resumes.get(id)?.state).toBe("ready");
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

    env.applications.applyJobs({ selection: { ids } }, "confirm_before_submit");
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        const rows = env.applications.forJobs(ids);
        expect(rows).toHaveLength(3);
        const byJob = new Map(rows.map((row) => [row.jobId, row.state]));
        expect(byJob.get(ids[0]!)).toBe("skipped");
        // Under default ask_once, an explicit selection with a hard place
        // conflict asks once in Needs you before writing any resume.
        expect(byJob.get(ids[1]!)).toBe("needs_you");
        expect(byJob.get(ids[2]!)).toBe("skipped");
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
      tailoringMode: "balanced",
      onDiscovery: (discoveryOptions) => {
        if (
          switchToOriginalDuringDiscoveryJobId !== null &&
          discoveryOptions.requestedListing?.url ===
            "https://replica.test/jobs/43"
        ) {
          triggerSetLevelOriginal?.(switchToOriginalDuringDiscoveryJobId);
        }
      },
      createResumeDraft: async (input, base) => {
        if (
          input.job.canonicalUrl === "https://replica.test/jobs/41" &&
          input.searchPreferences.tailoringMode === "balanced"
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

    // Case A: User calls setLevel(levelRaceId, "light") while Apply is mid-writeResume for "tailored".
    env.applications.applyJobs({ selection: { ids: [levelRaceId] } });
    await applyWriteEntered;
    expect(env.resumes.get(levelRaceId)).toMatchObject({
      level: "tailored",
      state: "writing",
    });

    // Starting resumeService mid-write MUST NOT requeue/clobber Apply's active writing lease.
    env.resumeService.start();
    expect(env.resumes.get(levelRaceId)).toMatchObject({
      level: "tailored",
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

    // Now Apply's stale "tailored" write resolves: lease MUST prevent overwriting "light", and Apply reuses the ready "light" resume!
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
    expect(savedLightJson).not.toContain("balanced");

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
      expect(env.applications.forJobs([originalRaceId])[0]?.state).toBe(
        "ready",
      );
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

  it("does not short-circuit stored fit.limit.kind === 'eligibility' on on-demand Apply live verification, passing fit facts to the live reader so eligible live pages succeed and ineligible live pages reject with 0 writer calls", async () => {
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
            reason:
              "Confirmed US-only physical residence on live employer page.",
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
        // Under default ask_once, an explicitly selected job with a confirmed
        // live 'place' conflict asks once in Needs you with 0 writer calls.
        expect(byJob.get(liveIneligibleId)?.state).toBe("needs_you");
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
    expect(read51?.siteInstructions.join("\n")).toContain(
      '"kind":"eligibility"',
    );
    expect(read51?.siteInstructions.join("\n")).toContain(
      "extract_jobs rejected",
    );
    expect(read52?.siteInstructions.join("\n")).toContain(
      '"kind":"eligibility"',
    );
    // The verifier gets the actual setting. Even if it reports the conflict
    // directly, Apply still turns that verdict into the one question.
    expect(read52?.siteInstructions.join("\n")).toContain(
      "chose to be asked once, during Apply",
    );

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
    env.store.moveJobs({
      selection: { ids: [retrySyncId] },
      to: "shortlisted",
    });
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

  it("can verify a prior posting read even without an application or tracker record", async () => {
    const url = "https://replica.test/jobs/74";
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        [url]: {
          description: "This employer has closed this vacancy.",
          searchRejection: { category: "closed", reason: "Intake has ended." },
        },
      },
    });
    const [prior, target] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(73, { company: "Peak Studio", title: "Design Engineer" }),
        makeJob(74, { company: "Peak Studio", title: "Platform Lead", url }),
      ],
    }).added;
    env.store
      .sql(
        `INSERT INTO resumes (job_id, state, level, updated_at, posting_result_json)
         VALUES (?, 'failed', 'tailored', ?, ?)`,
      )
      .run(
        prior!,
        Date.now(),
        JSON.stringify({
          category: "place",
          reason: "London residence required.",
        }),
      );
    env.store.moveJobs({ selection: { ids: [target!] }, to: "shortlisted" });
    env.applications.applyJobs({ selection: { ids: [target!] } });
    await env.applicationService.start();
    await vi.waitFor(() => {
      const read = env.discoveryCalls.find((call) => call.url === url);
      const instructions = read?.siteInstructions.join("\n");
      expect(instructions).toContain("priorPostingReads");
      expect(instructions).toContain("Design Engineer");
      expect(instructions).toContain("London residence required.");
      expect(instructions).toContain(
        "A different role can have different requirements",
      );
    });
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
            reason:
              "Recorded prior employer rejection within 6-month cooldown.",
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

  it("shortlist auto-queue (write_resumes_on_shortlist = 1) with full saved text verifies live and makes 0 resume_writer calls for closed/ineligible jobs while writing the eligible aggressive control", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "aggressive",
      readsByUrl: {
        "https://replica.test/jobs/91": {
          description:
            "This job listing was taken down and is no longer available.",
          searchRejection: {
            category: "closed",
            reason: "Listing archived on board and employer ATS.",
          },
        },
        "https://replica.test/jobs/92": {
          description:
            "Join our general engineering waitlist for future openings.",
          searchRejection: {
            category: "not_a_listing",
            reason: "Waitlist only — no active vacancy accepting applications.",
          },
        },
        "https://replica.test/jobs/93": {
          description: "Must be physically residing in the United States.",
          searchRejection: {
            category: "place",
            reason: "US physical residence required; excludes Kosovo.",
          },
        },
        "https://replica.test/jobs/94": {
          description: "Applicants may reapply after 6 months.",
          searchRejection: {
            category: "person_exclusion",
            reason: "Active 6-month employer cooldown applies.",
          },
        },
        "https://replica.test/jobs/95": {
          description:
            "Open remote Europe Senior Full-Stack Engineer building TypeScript and React systems.",
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [91, 92, 93, 94, 95].map((n) =>
        makeJob(n, {
          description: `Full saved multi-paragraph description for job ${n}: build distributed TypeScript services, lead reviews, and ship reliable APIs.`,
          facts: { fullListingRead: true },
        }),
      ),
    }).added;
    const [closedId, waitlistId, regionId, cooldownId, controlId] = ids as [
      number,
      number,
      number,
      number,
      number,
    ];

    env.resumeService.start();
    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });

    await vi.waitFor(
      () => {
        expect(env.resumes.get(closedId)?.state).toBe("failed");
        expect(env.resumes.get(waitlistId)?.state).toBe("failed");
        expect(env.resumes.get(regionId)?.state).toBe("failed");
        expect(env.resumes.get(cooldownId)?.state).toBe("failed");
        expect(env.resumes.get(controlId)?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    // Every job verified live despite full saved text and no prior closure/eligibility history.
    expect(env.discoveryCalls.map((call) => call.url).sort()).toEqual([
      "https://replica.test/jobs/91",
      "https://replica.test/jobs/92",
      "https://replica.test/jobs/93",
      "https://replica.test/jobs/94",
      "https://replica.test/jobs/95",
    ]);
    // Exactly 1 resume_writer call (the eligible aggressive control only).
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft.mock.calls[0]?.[0].job.canonicalUrl).toBe(
      "https://replica.test/jobs/95",
    );
    expect(
      env.createResumeDraft.mock.calls[0]?.[0].searchPreferences.tailoringMode,
    ).toBe("aggressive");
    expect(env.resumes.get(controlId)).toMatchObject({
      level: "aggressive",
      state: "ready",
    });
    expect(env.resumes.get(controlId)?.draft?.writerVersion).toBe(
      RESUME_WRITER_VERSION,
    );
    expect(env.resumes.get(closedId)?.error).toContain(
      "The posting is closed:",
    );
    expect(env.store.getJob(closedId)?.stage).toBe("hidden");
    expect(env.store.getJob(closedId)?.stageNote).toContain("Closed:");
    expect(env.resumes.get(waitlistId)?.error).toContain(
      "not accepting active applications",
    );
    expect(env.resumes.get(regionId)?.error).toContain("region-ineligible");
    expect(env.resumes.get(cooldownId)?.error).toContain("cooldown");

    // applyJobs rejects all 4 failed/closed jobs as notReady.
    const applyAttempt = env.applications.applyJobs({
      selection: { ids: [closedId, waitlistId, regionId, cooldownId] },
    });
    expect(applyAttempt.queued).toBe(0);
    expect(applyAttempt.notReady).toBe(4);
  });

  it("manual rewrite and setLevel re-verify live and make 0 resume_writer calls when a previously open job closes", async () => {
    let closedNow = false;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "aggressive",
      readsByUrl: {
        "https://replica.test/jobs/96": () =>
          closedNow
            ? {
                description: "This posting is now closed.",
                searchRejection: {
                  category: "closed",
                  reason: "Vacancy was closed after initial shortlist.",
                },
              }
            : {
                description:
                  "Open remote role building distributed TypeScript backends.",
              },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(96)],
    }).added as [number];

    env.resumeService.start();
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);

    // Job closes on live site -> manual rewrite and manual setLevel both make 0 additional writer calls,
    // and confirmed shortlist closure moves the job to hidden with a Closed: note.
    closedNow = true;
    env.resumeService.rewrite(jobId);
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.resumes.get(jobId)?.error).toContain("The posting is closed:");
    expect(env.store.getJob(jobId)?.stage).toBe("hidden");
    expect(env.store.getJob(jobId)?.stageNote).toContain("Closed:");

    // If the user explicitly restores the job to shortlisted and retries setLevel, live verification
    // still runs and makes 0 writer calls.
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.resumeService.setLevel(jobId, "tailored");
    await vi.waitFor(
      () => {
        expect(env.discoveryCalls).toHaveLength(3);
        expect(env.resumes.get(jobId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
  });

  it("treats unreadable bot walls and transient read errors as recoverable on shortlist (0 writer calls, preserves undo/Original, keeps appliable) and lets Apply fall back to saved text on transient failure", async () => {
    const aiAccess = createScriptedAiAccess();
    let job98Attempts = 0;
    let job97Mode: "unreadable" | "transient" | "open" = "unreadable";
    let job100Mode: "open" | "transient" = "open";
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      aiAccess: aiAccess.watch,
      readsByUrl: {
        "https://replica.test/jobs/97": () =>
          job97Mode === "unreadable"
            ? {
                description: "Access denied error page.",
                searchRejection: {
                  category: "unreadable",
                  reason: "Employer ATS returned a bot-wall challenge.",
                },
              }
            : job97Mode === "transient"
              ? new Error("Navigation timed out on employer ATS.")
              : {
                  description:
                    "Open posting requirements for distributed TypeScript services.",
                },
        "https://replica.test/jobs/98": () => {
          job98Attempts += 1;
          if (job98Attempts === 1) {
            throw new ModelRequestHttpError("Billing required", 402, null);
          }
          return {
            description:
              "Recovered open posting: TypeScript full-stack engineering.",
          };
        },
        "https://replica.test/jobs/100": () =>
          job100Mode === "open"
            ? {
                description:
                  "Initial open vacancy: TypeScript backend engineering.",
              }
            : new Error("Temporary network hiccup during verification."),
      },
    });

    const [unreadableId, refusedId, undoableId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(97), makeJob(98), makeJob(100)],
    }).added as [number, number, number];

    env.resumeService.start();
    env.store.moveJobs({
      selection: { ids: [unreadableId, refusedId, undoableId] },
      to: "shortlisted",
    });

    await vi.waitFor(
      () => {
        expect(env.resumes.get(unreadableId)?.state).toBe("failed");
        expect(env.resumes.get(refusedId)?.state).toBe("failed");
        expect(env.resumes.get(undoableId)?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    // 1. Bot-walled job (unreadable): 0 writer calls, marked recoverableRead, stays in shortlisted & APPLIABLE.
    expect(env.resumes.get(unreadableId)?.error).toBe(
      "The posting could not be verified: Employer ATS returned a bot-wall challenge.",
    );
    expect(env.resumes.get(unreadableId)?.recoverableRead).toBe(true);
    expect(env.store.getJob(unreadableId)?.stage).toBe("shortlisted");
    // AI provider 402 refusal is NOT recoverableRead (stays notReady until AI access recovers).
    expect(env.resumes.get(refusedId)?.error).toBe(AI_ACCESS_MESSAGES.funding);
    expect(env.resumes.get(refusedId)?.recoverableRead).toBeUndefined();
    expect(
      env.applications.applyJobs({ selection: { ids: [refusedId] } }),
    ).toMatchObject({ queued: 0, notReady: 1 });
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1); // undoableId only

    // 2. Prior resume Undo & Original stay intact across a transient read error and Write again retry!
    job100Mode = "transient";
    const changed = env.resumeService.setLevel(undoableId, "aggressive");
    await vi.waitFor(
      () => expect(env.resumes.get(undoableId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );
    expect(env.resumes.get(undoableId)?.recoverableRead).toBe(true);
    expect(env.resumes.get(undoableId)?.previousLevel).toBe("tailored");
    // Write again retries without clobbering previousLevel Undo!
    env.resumeService.rewrite(undoableId);
    await vi.waitFor(
      () => {
        expect(
          env.discoveryCalls.filter(
            (c) => c.url === "https://replica.test/jobs/100",
          ).length,
        ).toBeGreaterThanOrEqual(3);
        expect(env.resumes.get(undoableId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );
    expect(env.resumes.get(undoableId)?.previousLevel).toBe("tailored");
    const restored = env.resumeService.undoLevel(
      undoableId,
      changed.levelChangeId!,
    );
    expect(restored.state).toBe("ready");
    expect(restored.level).toBe("tailored");
    // Switching to Original still works immediately with 0 writer calls.
    const original = env.resumeService.setLevel(undoableId, "original");
    expect(original.state).toBe("ready");
    expect(original.level).toBe("original");

    // 3. Apply can claim the bot-walled job even under write_resumes_on_shortlist = 1!
    // When Apply's own live read still hits a transient error, Apply falls back to saved text
    // so the Apply agent can judge/interact on the live employer page.
    job97Mode = "transient";
    const queued = env.applications.applyJobs({
      selection: { ids: [unreadableId] },
    });
    expect(queued).toMatchObject({ queued: 1, notReady: 0 });
    await env.applicationService.start();
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([unreadableId])[0]?.state).toBe(
          "ready",
        );
      },
      { timeout: 10_000 },
    );
    expect(env.resumes.get(unreadableId)).toMatchObject({
      state: "ready",
      error: null,
    });
    expect(env.resumes.get(unreadableId)?.recoverableRead).toBeUndefined();
    expect(env.executeApplicationFlow).toHaveBeenCalledTimes(1);

    // 4. When AI access recovers, the 402-refused job retries live verification and succeeds.
    aiAccess.set("available");
    await vi.waitFor(
      () => expect(env.resumes.get(refusedId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
  });

  it("propagates distinct applyUrl hostname/facts, excludes current running app from readPriorApplication, and respects waitForBrowserReady", async () => {
    let releaseBrowser!: () => void;
    const browserReady = new Promise<void>((resolve) => {
      releaseBrowser = resolve;
    });
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      waitForBrowserReady: () => browserReady,
      readsByUrl: {
        "https://board.replica.test/jobs/99": {
          description: "Open role on employer ATS.",
        },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(99, {
          url: "https://board.replica.test/jobs/99",
          applyUrl: "https://ats.employer.test/apply/99",
        }),
      ],
    }).added as [number];

    // Seed a prior closed application row so Apply's readPriorApplication must see it (not the new running row).
    env.store.setStage([jobId], "shortlisted");
    env.resumes.startWriting(jobId, "original");
    env.resumes.finishWriting(jobId, null);
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    const priorRow = env.applications.claimNext()!;
    env.applications.finishPreparation({
      id: priorRow.id,
      attempt: priorRow.attempt,
      state: "closed",
      error: "Previously observed archived on employer ATS.",
    });

    // Restore to shortlisted without a ready resume so on-demand Apply runs live verification.
    env.store.setStage([jobId], "shortlisted");
    env.store.sql("DELETE FROM resumes WHERE job_id = ?").run(jobId);

    // 1. Check waitForBrowserReady blocks ResumeService live read until released,
    // and passes distinct applyUrl hostname/facts + prior closed application snapshot.
    env.resumeService.start();
    env.resumeService.setLevel(jobId, "tailored");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(env.discoveryCalls).toHaveLength(0);
    releaseBrowser();
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(env.discoveryCalls).toHaveLength(1);
    expect(env.discoveryCalls[0]?.navigationHostnames).toEqual([
      "board.replica.test",
      "ats.employer.test",
    ]);
    expect(env.discoveryCalls[0]?.siteInstructions.join("\n")).toContain(
      "https://ats.employer.test/apply/99",
    );
    expect(env.discoveryCalls[0]?.siteInstructions.join("\n")).toContain(
      "Previously observed archived on employer ATS.",
    );
    expect(env.discoveryCalls[0]?.siteInstructions.join("\n")).toContain(
      '"postingClosed":true',
    );

    // 2. ApplicationService on-demand read excludes the current running app row
    // while still surfacing retained prior application_details (from attempt 1
    // when applyJobs reused the row), applyUrl hostname/facts, and any stageNote.
    env.store
      .sql(
        `INSERT OR REPLACE INTO application_details
         (application_id, attempt, resume_artifact_json, execution_json, profile_digest)
         VALUES (?, ?, '{}', ?, 'digest')`,
      )
      .run(
        priorRow.id,
        priorRow.attempt,
        JSON.stringify({
          state: "closed",
          outcome: "closed",
          detail: "Retained prior attempt: employer portal returned 404.",
        }),
      );
    env.store.sql("DELETE FROM resumes WHERE job_id = ?").run(jobId);
    env.store
      .sql("UPDATE jobs SET stage_note = ? WHERE id = ?")
      .run("Previously closed on employer ATS.", jobId);
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await env.applicationService.start();
    await vi.waitFor(
      () => expect(env.discoveryCalls.length).toBeGreaterThanOrEqual(2),
      { timeout: 10_000 },
    );
    const applyRead = env.discoveryCalls[1]!;
    expect(applyRead.siteInstructions.join("\n")).not.toContain(
      '"state":"running"',
    );
    expect(applyRead.siteInstructions.join("\n")).toContain(
      "Previously observed archived on employer ATS.",
    );
    expect(applyRead.siteInstructions.join("\n")).toContain(
      "Previously closed on employer ATS.",
    );
    expect(applyRead.navigationHostnames).toEqual([
      "board.replica.test",
      "ats.employer.test",
    ]);
  });

  it("never drops explicit requestedListingMatch.same === false verdicts when detailQuality is card_only and searchRejection is omitted", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/111": {
          fullPostingText: false,
          title: "Unrelated Careers Landing Role",
          description: "Different role returned on redirect.",
          requestedListingMatch: {
            same: false,
            reason: "The job URL redirected to a different unrelated opening.",
          },
        },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(111)],
    }).added as [number];
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    expect(env.applications.forJobs([jobId])[0]?.error).toContain(
      "redirected to a different unrelated opening",
    );
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.executeApplicationFlow).not.toHaveBeenCalled();
  });

  it("treats waitForBrowserReady failure as recoverableRead and keeps recoverableRead resumes eligible for retryPreparation", async () => {
    let failBrowserReady = true;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      waitForBrowserReady: () => {
        if (failBrowserReady) {
          failBrowserReady = false;
          return Promise.reject(new Error("Browser runtime restarting"));
        }
        return Promise.resolve();
      },
      readsByUrl: {
        "https://replica.test/jobs/112": {
          description: "Open role after browser recovers.",
        },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(112)],
    }).added as [number];
    env.resumeService.start();
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });

    // Temporary waitForBrowserReady failure settles as recoverableRead (not permanent failure).
    await vi.waitFor(
      () => {
        expect(env.resumes.get(jobId)).toMatchObject({
          state: "failed",
          recoverableRead: true,
        });
      },
      { timeout: 10_000 },
    );
    expect(env.createResumeDraft).not.toHaveBeenCalled();

    // Even under write_resumes_on_shortlist = 1, Apply can queue and retryPreparation accepts recoverableRead === true.
    let failFirstApply = true;
    env.executeApplicationFlow.mockImplementationOnce(() => {
      if (failFirstApply) {
        failFirstApply = false;
        return Promise.reject(new Error("Transient tab crash"));
      }
      return Promise.resolve(
        ApplyExecutionResultSchema.parse({
          outcome: "prepared",
          detail: "Prepared after retry.",
        }),
      );
    });

    const queued = env.applications.applyJobs({ selection: { ids: [jobId] } });
    expect(queued).toMatchObject({ queued: 1, notReady: 0 });
    await env.applicationService.start();
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    // Put the resume back into recoverableRead failed state and verify retryPreparation accepts it!
    env.resumes.startWriting(jobId, "tailored");
    env.resumes.failWriting(jobId, "Bot wall on shortlist check", undefined, {
      recoverableRead: true,
    });
    const failedApp = env.applications.forJobs([jobId])[0]!;
    expect(env.applicationService.retryPreparation(failedApp.id)).toBe(true);
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );
  });

  it("preserves prior pre-writer skipped verdict across row reuse without application_details and reads real execution_json outcome/blocker fields", async () => {
    let readCount = 0;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/113": () => {
          readCount++;
          if (readCount === 1) {
            return {
              description: "US physical residence required.",
              searchRejection: {
                category: "place",
                reason: "Pre-writer skip: US physical residence required.",
              },
            };
          }
          return {
            description: "Now open globally.",
          };
        },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(113)],
    }).added as [number];
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });

    // Attempt 1: under explicit skip policy, skipped before executeApplicationFlow -> NO application_details row exists.
    env.preferences.settings.patch({
      fields: {
        "aiBehavior.applying.eligibilityConflictBehavior": "skip",
      },
    });
    env.seed.settings = env.preferences.settings.read();
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await env.applicationService.start();
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("skipped");
      },
      { timeout: 10_000 },
    );
    expect(
      env.store.sql("SELECT COUNT(*) AS n FROM application_details").get(),
    ).toEqual({ n: 0 });

    // Attempt 2: applyJobs reuses the single applications row, snapshotting prior_verdict_json!
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    const secondRead = env.discoveryCalls[1]!;
    expect(secondRead.siteInstructions.join("\n")).toContain(
      '"state":"skipped"',
    );
    expect(secondRead.siteInstructions.join("\n")).toContain(
      "Pre-writer skip: US physical residence required.",
    );

    // Also verify schema-valid ApplyExecutionResultSchema fallback when prior_verdict_json is null
    // (e.g., rows migrated from before prior_verdict_json existed), covering BOTH blocker.code === "application_closed"
    // and skipReason.
    const appRow = env.applications.forJobs([jobId])[0]!;
    env.applicationService.stop();
    const closedExecution = ApplyExecutionResultSchema.parse({
      state: "failed",
      summary: "Posting closed",
      detail: "Fallback execution_json: employer closed applications.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: null,
      blocker: {
        code: "application_closed",
        summary: "Application closed",
        detail: "Fallback execution_json: posting closed on employer site.",
      },
    });
    env.store
      .sql(
        `UPDATE application_details SET execution_json = ? WHERE application_id = ?`,
      )
      .run(JSON.stringify(closedExecution), appRow.id);
    env.store.sql("DELETE FROM resumes WHERE job_id = ?").run(jobId);
    expect(env.applications.retryPreparation(appRow.id, appRow.attempt)).toBe(
      true,
    );
    // Clear prior_verdict_json to force the execution_json fallback path.
    env.store
      .sql("UPDATE applications SET prior_verdict_json = NULL WHERE id = ?")
      .run(appRow.id);
    await env.applicationService.start();
    await vi.waitFor(
      () => {
        expect(env.discoveryCalls.length).toBeGreaterThanOrEqual(3);
      },
      { timeout: 2_000 },
    );
    const thirdRead = env.discoveryCalls[2]!;
    expect(thirdRead.siteInstructions.join("\n")).toContain('"state":"closed"');
    expect(thirdRead.siteInstructions.join("\n")).toContain(
      '"postingClosed":true',
    );
    expect(thirdRead.siteInstructions.join("\n")).toContain(
      "Fallback execution_json: posting closed on employer site.",
    );

    // Also verify skipReason in schema-valid execution_json fallback.
    await vi.waitFor(
      () => expect(env.applications.forJobs([jobId])[0]?.state).toBe("ready"),
      { timeout: 2_000 },
    );
    const appRowAfterThird = env.applications.forJobs([jobId])[0]!;
    env.applicationService.stop();
    const skippedExecution = ApplyExecutionResultSchema.parse({
      state: "cancelled",
      summary: "Skipped",
      detail: "Stopped before applying.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: null,
      skipReason: "Fallback execution_json: cooldown active for 90 days.",
    });
    env.store
      .sql(
        `UPDATE application_details SET execution_json = ? WHERE application_id = ?`,
      )
      .run(JSON.stringify(skippedExecution), appRowAfterThird.id);
    env.store.sql("DELETE FROM resumes WHERE job_id = ?").run(jobId);
    expect(
      env.applications.retryPreparation(
        appRowAfterThird.id,
        appRowAfterThird.attempt,
      ),
    ).toBe(true);
    env.store
      .sql("UPDATE applications SET prior_verdict_json = NULL WHERE id = ?")
      .run(appRowAfterThird.id);
    await env.applicationService.start();
    await vi.waitFor(
      () => {
        expect(env.discoveryCalls.length).toBeGreaterThanOrEqual(4);
      },
      { timeout: 2_000 },
    );
    const fourthRead = env.discoveryCalls[3]!;
    expect(fourthRead.siteInstructions.join("\n")).toContain(
      '"state":"skipped"',
    );
    expect(fourthRead.siteInstructions.join("\n")).toContain(
      '"disposition":"skipped"',
    );
    expect(fourthRead.siteInstructions.join("\n")).toContain(
      "Fallback execution_json: cooldown active for 90 days.",
    );
  });

  it("sanitizes raw mailbox headers and URLs from tracker_events fallback in readPriorApplication", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/114": {
          description: "Open role on employer ATS.",
        },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(114)],
    }).added as [number];
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });

    // Attempt 1 completes normally, then we prepare Attempt 2 with only a
    // tracker_events note containing raw mailbox headers and a Gmail URL.
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await env.applicationService.start();
    await vi.waitFor(
      () => expect(env.applications.forJobs([jobId])[0]?.state).toBe("ready"),
      { timeout: 10_000 },
    );

    const appRow = env.applications.forJobs([jobId])[0]!;
    env.applicationService.stop();
    env.store
      .sql("DELETE FROM application_details WHERE application_id = ?")
      .run(appRow.id);
    env.store.sql("DELETE FROM resumes WHERE job_id = ?").run(jobId);
    env.store
      .sql(
        `INSERT INTO tracker_events (job_id, kind, title, body, at)
         VALUES (?, 'note', ?, ?, ?)`,
      )
      .run(
        jobId,
        "Mailbox check",
        "From: recruiting@employer.test\nSubject: Your Application #99123\nSee https://mail.google.com/mail/u/0/#inbox/FMfcgzGtwzSecretMsg",
        Date.now(),
      );
    expect(env.applications.retryPreparation(appRow.id, appRow.attempt)).toBe(
      true,
    );
    env.store
      .sql("UPDATE applications SET prior_verdict_json = NULL WHERE id = ?")
      .run(appRow.id);

    await env.applicationService.start();
    await vi.waitFor(
      () => expect(env.discoveryCalls.length).toBeGreaterThanOrEqual(2),
      { timeout: 10_000 },
    );

    const instructions = env.discoveryCalls[1]!.siteInstructions.join("\n");
    expect(instructions).toContain("Mailbox check");
    expect(instructions).not.toContain("recruiting@employer.test");
    expect(instructions).not.toContain("FMfcgzGtwzSecretMsg");
    expect(instructions).not.toContain("https://mail.google.com/mail/u/0/");
  });

  it("clears stale closed_listing state on the same posting when live verification confirms it is open", async () => {
    let closedNow = true;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/115": () =>
          closedNow
            ? {
                description: "This posting is temporarily closed.",
                searchRejection: {
                  category: "closed",
                  reason: "Vacancy temporarily closed.",
                },
              }
            : {
                description:
                  "Reopened remote TypeScript engineer role building reliable services.",
              },
      },
    });

    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(115)],
    }).added as [number];
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await env.applicationService.start();

    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("closed");
      },
      { timeout: 10_000 },
    );
    expect(env.store.getJob(jobId)?.stage).toBe("hidden");
    expect(env.store.getJob(jobId)?.stageNote).toContain("Closed:");
    expect(
      env.store.sql("SELECT hide_owner FROM jobs WHERE id = ?").get(jobId),
    ).toEqual({ hide_owner: "closed_listing" });

    // Direct live verification via createResumeListingReader on a hidden/closed_listing
    // job clears the stale closed_listing state and restores it to shortlisted.
    const changes: Array<{ cause: string; stages: string[] }> = [];
    const off = env.store.onChange((change) =>
      changes.push({ cause: change.cause, stages: change.stages }),
    );
    try {
      const withListing = createResumeListingReader({
        store: env.store,
        resumes: env.resumes,
        readPosting: (job) =>
          Promise.resolve({
            ...env.seed.savedJobs[0]!,
            canonicalUrl: job.url,
            title: job.title,
            company: job.company,
            location: job.location,
            description:
              "Reopened remote TypeScript engineer role building reliable services.",
            requestedListingMatch: {
              same: true,
              reason: "Same vacancy confirmed open.",
            },
          }),
      });
      const updated = await withListing(
        env.store.getJob(jobId)!,
        new AbortController().signal,
      );
      expect(updated.stage).toBe("shortlisted");
      expect(updated.stageNote).toBeNull();
      expect(env.store.getJob(jobId)?.stage).toBe("shortlisted");
      expect(env.store.getJob(jobId)?.stageNote).toBeNull();
      expect(
        env.store.sql("SELECT hide_owner FROM jobs WHERE id = ?").get(jobId),
      ).toEqual({ hide_owner: null });
      expect(changes).toContainEqual({
        cause: "stage",
        stages: ["hidden", "shortlisted"],
      });
    } finally {
      off();
    }

    // Re-applying on the reopened same posting passes prior closed verdict as facts,
    // confirms live open status, writes the resume, and reaches ready.
    closedNow = false;
    env.applications.applyJobs({ selection: { ids: [jobId] } });
    await vi.waitFor(
      () => {
        expect(env.applications.forJobs([jobId])[0]?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );
    const secondRead = env.discoveryCalls[1]!;
    expect(secondRead.siteInstructions.join("\n")).toContain(
      '"state":"closed"',
    );
    expect(secondRead.siteInstructions.join("\n")).toContain(
      '"postingClosed":true',
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.resumes.get(jobId)?.state).toBe("ready");
  });

  it("restores a closed Found job back to found (never shortlisted) and refuses to clear closure on an unverified redirect", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
    });
    const [foundId, redirectedId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(116), makeJob(117)],
    }).added as [number, number];

    // Both jobs were auto-closed from Found (never shortlisted).
    env.store.closeFoundUrls([
      env.store.getJob(foundId)!.url,
      env.store.getJob(redirectedId)!.url,
    ]);
    expect(env.store.getJob(foundId)?.stage).toBe("hidden");
    expect(env.store.getJob(redirectedId)?.stage).toBe("hidden");

    // 1. Live read confirming the same Found posting is open restores stage='found' (NOT 'shortlisted').
    const sameReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: job.url,
          title: job.title,
          company: job.company,
          location: job.location,
          description:
            "Open remote TypeScript engineer role with full requirements.",
        }),
    });
    const reopenedFound = await sameReader(
      env.store.getJob(foundId)!,
      new AbortController().signal,
    );
    expect(reopenedFound.stage).toBe("found");
    expect(reopenedFound.stageNote).toBeNull();
    expect(env.store.getJob(foundId)?.stage).toBe("found");

    // 2. Live read that redirected to a different URL (or different hash route)
    // WITHOUT requestedListingMatch.same === true must throw PostingMismatchError
    // and leave description and closed_listing untouched.
    const originalDescription = env.store.getJob(redirectedId)!.description;
    const redirectedReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: "https://replica.test/jobs/different-role-999",
          applicationUrl: "https://replica.test/apply/different-role-999",
          title: job.title,
          company: job.company,
          location: job.location,
          description:
            "Different vacancy text at a redirected destination without identity confirmation.",
        }),
    });
    await expect(
      redirectedReader(
        env.store.getJob(redirectedId)!,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/different URL/u);
    expect(env.store.getJob(redirectedId)?.stage).toBe("hidden");
    expect(env.store.getJob(redirectedId)?.stageNote).toContain("Closed:");
    expect(env.store.getJob(redirectedId)?.description).toBe(
      originalDescription,
    );
    expect(
      env.store
        .sql("SELECT hide_owner FROM jobs WHERE id = ?")
        .get(redirectedId),
    ).toEqual({ hide_owner: "closed_listing" });

    // 3. SPA hash route mismatch (/jobs#/two vs closed /jobs#/one) must NOT reopen or overwrite.
    const [hashJobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Hash Route Engineer",
          company: "Hash Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://spa.example.test/jobs#/one",
          applyUrl: null,
          sourceId: "spa",
          sourceLabel: "SPA",
          sourceJobId: "hash-1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Original hash one description.",
        },
      ],
    }).added as [number];
    env.store.closeFoundUrls(["https://spa.example.test/jobs#/one"]);
    const hashReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: "https://spa.example.test/jobs#/two",
          applicationUrl: null,
          title: job.title,
          company: job.company,
          location: job.location,
          description: "Different vacancy at hash two.",
        }),
    });
    await expect(
      hashReader(env.store.getJob(hashJobId)!, new AbortController().signal),
    ).rejects.toThrow(/different URL/u);
    expect(env.store.getJob(hashJobId)?.stage).toBe("hidden");
    expect(env.store.getJob(hashJobId)?.description).toBe(
      "Original hash one description.",
    );

    // 4. Verified reopening clears stale closed-posting state on applications/resumes
    // so reopening the store (RECONCILE_CLOSED_JOBS_SQL) never hides it again.
    const [reconcileId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Reconcile Reopen Role",
          company: "Reconcile Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://replica.test/jobs/reconcile-reopen",
          applyUrl: null,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: "reconcile-reopen",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Original role.",
        },
      ],
    }).added as [number];
    env.store.moveJobs({
      selection: { ids: [reconcileId] },
      to: "shortlisted",
    });
    env.store
      .sql(
        `INSERT INTO resumes (job_id, level, state, error, updated_at)
         VALUES (?, 'tailored', 'failed', 'The posting is closed: archived.', ?)`,
      )
      .run(reconcileId, Date.now());
    env.store.setFit([
      {
        id: reconcileId,
        score: 75,
        summary: "Cached score before closure",
        reasons: [],
        gaps: [],
      },
    ]);
    env.store
      .sql(
        `UPDATE jobs
         SET closed_from_stage = 'shortlisted',
             stage = 'hidden',
             hide_owner = 'closed_listing',
             stage_note = 'Closed: archived.'
         WHERE id = ?`,
      )
      .run(reconcileId);
    const reopenReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: job.url,
          applicationUrl: null,
          title: job.title,
          company: job.company,
          location: job.location,
          description:
            "Reopened live role description with full qualifications.",
          requestedListingMatch: { same: true, reason: "Verified open." },
        }),
    });
    const reopenedRow = await reopenReader(
      env.store.getJob(reconcileId)!,
      new AbortController().signal,
    );
    expect(reopenedRow.stage).toBe("shortlisted");
    // Reopening a shortlisted job clears hide_owner and refreshes the live
    // description while keeping its fit score locked at fit_stale = 0.
    expect(
      env.store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(reconcileId),
    ).toEqual({ fit_stale: 0 });
    expect(env.store.requestDeferredFits([reconcileId])).toEqual([]);
    expect(
      env.store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(reconcileId),
    ).toEqual({ fit_stale: 0 });
    // Reopening records verified_open_at strictly past the old closed resume timestamp
    // so startup RECONCILE_CLOSED_JOBS_SQL keeps it shortlisted while preserving history.
    const rowTimestamps = env.store
      .sql(
        `SELECT j.verified_open_at AS verifiedOpenAt, r.updated_at AS resumeAt
         FROM jobs j JOIN resumes r ON r.job_id = j.id
         WHERE j.id = ?`,
      )
      .get(reconcileId) as { verifiedOpenAt: number | null; resumeAt: number };
    expect(rowTimestamps.verifiedOpenAt).toBeGreaterThan(
      rowTimestamps.resumeAt,
    );

    // 5. Manual moveJobs restore followed by a verified live open read stamps
    // verified_open_at unconditionally so next-boot RECONCILE_CLOSED_JOBS_SQL keeps it open.
    const [manualRestoreId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Manual Restore Role",
          company: "Restore Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://replica.test/jobs/manual-restore",
          applyUrl: null,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: "manual-restore",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Original role.",
        },
      ],
    }).added as [number];
    env.store
      .sql(
        `INSERT INTO resumes (job_id, level, state, error, updated_at)
         VALUES (?, 'tailored', 'failed', 'The posting is closed: old.', ?)`,
      )
      .run(manualRestoreId, Date.now());
    // Person manually restores via moveJobs (clears hide_owner & stage_note before live read).
    env.store.moveJobs({
      selection: { ids: [manualRestoreId] },
      to: "shortlisted",
    });
    await reopenReader(
      env.store.getJob(manualRestoreId)!,
      new AbortController().signal,
    );
    const manualTs = env.store
      .sql(
        `SELECT j.verified_open_at AS verifiedOpenAt, r.updated_at AS resumeAt
         FROM jobs j JOIN resumes r ON r.job_id = j.id
         WHERE j.id = ?`,
      )
      .get(manualRestoreId) as {
      verifiedOpenAt: number | null;
      resumeAt: number;
    };
    expect(manualTs.verifiedOpenAt).toBeGreaterThan(manualTs.resumeAt);

    // 6. A shared generic portal applicationUrl alone does NOT count as vacancy-specific
    // identity proof to reopen a closed job.
    const [portalId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Portal Role One",
          company: "Acme Corp",
          location: "Remote",
          workModes: ["remote"],
          url: "https://board.example.test/jobs/portal-1",
          applyUrl: "https://boards.greenhouse.io/acme",
          sourceId: "board",
          sourceLabel: "Board",
          sourceJobId: "portal-1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Original closed portal role one.",
        },
      ],
    }).added as [number];
    env.store.closeFoundUrls(["https://board.example.test/jobs/portal-1"]);
    const genericPortalReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: "https://board.example.test/jobs/portal-other",
          applicationUrl: "https://boards.greenhouse.io/acme",
          title: job.title,
          company: job.company,
          location: job.location,
          description: "Other role sharing generic company portal applyUrl.",
        }),
    });
    await expect(
      genericPortalReader(
        env.store.getJob(portalId)!,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/different URL/u);
    expect(env.store.getJob(portalId)?.stage).toBe("hidden");
    expect(env.store.getJob(portalId)?.description).toBe(
      "Original closed portal role one.",
    );

    // 7. Duplicate-retired rows stay hidden and are NOT reopened by closure logic.
    const [dupId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Duplicate Retired Role",
          company: "Dup Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://replica.test/jobs/dup-retired",
          applyUrl: null,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: "dup-retired",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Duplicate posting.",
        },
      ],
    }).added as [number];
    env.store
      .sql(
        `UPDATE jobs
         SET stage = 'hidden',
             hide_owner = 'closed_listing',
             stage_note = 'Duplicate of an existing applied posting.'
         WHERE id = ?`,
      )
      .run(dupId);
    await reopenReader(env.store.getJob(dupId)!, new AbortController().signal);
    expect(env.store.getJob(dupId)?.stage).toBe("hidden");
    expect(env.store.getJob(dupId)?.stageNote).toBe(
      "Duplicate of an existing applied posting.",
    );
  });

  it("picks a later live-page place rejection over an earlier board/redirected read, skips resume_writer, and keeps the job shortlisted (not closed/hidden)", async () => {
    const capturedOptions: AgentDiscoveryOptions[] = [];
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      onDiscovery: (opts) => {
        capturedOptions.push(opts);
      },
    });
    // "skip" reports the restriction; "ask_once" keeps it for Apply.
    env.preferences.settings.patch({
      fields: { "aiBehavior.applying.eligibilityConflictBehavior": "skip" },
    });
    env.seed.settings = env.preferences.settings.read();
    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(201, {
          url: "https://board.example.test/remote-jobs/harbor-engineer",
          applyUrl: null,
          location: "Anywhere in the World",
          description:
            "Build distributed platform services remotely with an engineering team across time zones.",
          facts: {
            fullListingRead: true,
            listingLocation: "Anywhere in the World",
          },
        }),
      ],
    }).added as [number];
    env.store.setFit([
      {
        id: jobId,
        score: 34,
        summary: "Prior fit flagged an eligibility restriction.",
        reasons: [],
        gaps: ["Northland physical residence"],
        limit: {
          kind: "eligibility",
          countries: ["NL"],
        },
      },
    ]);
    env.applications.needsYou.remember({
      key: "work_auth_northland",
      prompt: "Are you legally authorized to work in Northland?",
      answer: "No — require work permit sponsorship.",
      scope: { country: "NL", siteOrigin: "" },
      input: "text",
      options: [],
    });

    // Override runAgentDiscovery so Turn 1 returns an enriched board read
    // (same: true, no rejection) and Turn 2 returns a live employer-page
    // place rejection on a newly followed employer URL without
    // requestedListingMatch.
    const baseImpl = env.runAgentDiscovery.getMockImplementation()!;
    env.runAgentDiscovery.mockImplementation(
      async (source, discoveryOptions) => {
        capturedOptions.push(discoveryOptions);
        if (
          discoveryOptions.requestedListing?.url ===
          "https://board.example.test/remote-jobs/harbor-engineer"
        ) {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-06T10:00:00.000Z",
            completedAt: "2026-12-06T10:00:08.000Z",
            querySummary: "Pre-writer verification",
            warning: null,
            jobs: [
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl:
                  "https://board.example.test/remote-jobs/harbor-engineer",
                applicationUrl: "https://ats.example.test/harbor/jobs/201",
                title: "Senior TypeScript Engineer 201",
                location: "Anywhere in the World",
                description:
                  "Board listing copy claiming Anywhere in the World.",
                requestedListingMatch: {
                  same: true,
                  reason: "Initial board page read.",
                },
                listingDetailFetch: {
                  attemptedAt: "2026-12-06T10:00:03.000Z",
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read this listing page in full.",
                },
              },
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://ats.example.test/harbor/jobs/201",
                title: "Senior TypeScript Engineer 201",
                location: "Northland / Westland - Remote",
                producingPageUrl: "https://ats.example.test/harbor/jobs/201",
                employerPageLocation: {
                  pageUrl: "https://ats.example.test/harbor/jobs/201",
                  quote: "Northland / Westland - Remote",
                },
                description:
                  "Live employer careers page: open to residents of Northland and Westland only.",
                searchRejection: {
                  category: "place",
                  reason:
                    "Live employer page restricts hiring to Northland and Westland residents.",
                },
              },
            ],
          });
        }
        return baseImpl(source, discoveryOptions);
      },
    );

    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(jobId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.resumes.get(jobId)?.error).toBe(
      "The posting is region-ineligible: Live employer page restricts hiring to Northland and Westland residents.",
    );
    expect(env.resumes.get(jobId)?.error).not.toContain(
      "The posting is closed",
    );
    expect(env.store.getJob(jobId)?.stage).toBe("shortlisted");
    expect(env.store.getJob(jobId)?.stageNote).toBeNull();

    expect(env.store.getJob(jobId)?.facts).toMatchObject({
      listingLocation: "Anywhere in the World",
      employerPageLocation: {
        pageUrl: "https://ats.example.test/harbor/jobs/201",
        quote: "Northland / Westland - Remote",
      },
    });
    const verifyCall = capturedOptions.find(
      (opts) =>
        opts.requestedListing?.url ===
        "https://board.example.test/remote-jobs/harbor-engineer",
    );
    expect(verifyCall?.requestedListing?.verifyEligibility).toBe(true);
    expect(verifyCall?.savedAnswers).toEqual([
      expect.objectContaining({
        question: "Are you legally authorized to work in Northland?",
        answer: "No — require work permit sponsorship.",
      }),
    ]);
    const joinedInstructions = (verifyCall?.siteInstructions ?? []).join("\n");
    expect(joinedInstructions).not.toContain(
      "retain this vacancy regardless of its expected fit",
    );
    expect(joinedInstructions).not.toContain("closedReason/");
    expect(joinedInstructions).toContain("Stored location facts");
    expect(joinedInstructions).toContain("flagged an eligibility restriction");
    expect(joinedInstructions).toContain("never 'closed'");
  });

  it("ignores unrelated closed vacancies and shared generic careers URLs, and lets a later employer-page mismatch supersede an earlier board read", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
    });
    const [unrelatedClosedId, sharedCareersId, redirectMismatchId] =
      env.store.saveFoundJobs({
        searchId: null,
        jobs: [
          makeJob(202, {
            url: "https://board.example.test/jobs/role-202",
            applyUrl: null,
          }),
          makeJob(203, {
            url: "https://board.example.test/jobs/role-203",
            applyUrl: "https://boards.greenhouse.io/harbor",
          }),
          makeJob(204, {
            url: "https://board.example.test/jobs/role-204",
            applyUrl: null,
          }),
        ],
      }).added as [number, number, number];

    // Mark 204 previously closed to also verify a later employer-page mismatch
    // never reopens it via the earlier board read.
    env.store
      .sql(
        `UPDATE jobs
         SET stage = 'shortlisted',
             hide_owner = 'closed_listing',
             stage_note = 'Closed: prior check.'
         WHERE id = ?`,
      )
      .run(redirectMismatchId);

    const baseImpl = env.runAgentDiscovery.getMockImplementation()!;
    env.runAgentDiscovery.mockImplementation(
      async (source, discoveryOptions) => {
        const url = discoveryOptions.requestedListing?.url;
        if (url === "https://board.example.test/jobs/role-202") {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-06T10:00:00.000Z",
            completedAt: "2026-12-06T10:00:05.000Z",
            querySummary: "Pre-writer verification",
            warning: null,
            jobs: [
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://board.example.test/jobs/role-202",
                applicationUrl: null,
                title: "Senior TypeScript Engineer 202",
                description:
                  "Open live engineering vacancy accepting remote applicants.",
                requestedListingMatch: { same: true, reason: "Same role 202." },
                listingDetailFetch: {
                  attemptedAt: "2026-12-06T10:00:03.000Z",
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read in full.",
                },
              },
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://other.example.test/jobs/unrelated-999",
                applicationUrl: null,
                title: "Unrelated Closed Vacancy",
                description: "Different closed role.",
                searchRejection: {
                  category: "closed",
                  reason: "Unrelated vacancy is closed.",
                },
              },
            ],
          });
        }
        if (url === "https://board.example.test/jobs/role-203") {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-06T10:00:00.000Z",
            completedAt: "2026-12-06T10:00:05.000Z",
            querySummary: "Pre-writer verification",
            warning: null,
            jobs: [
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://board.example.test/jobs/role-203",
                applicationUrl: "https://boards.greenhouse.io/harbor",
                title: "Senior TypeScript Engineer 203",
                description: "Live Northland-only role.",
                searchRejection: {
                  category: "place",
                  reason: "Northland residents only.",
                },
              },
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl:
                  "https://boards.greenhouse.io/harbor/jobs/other-role",
                applicationUrl: "https://boards.greenhouse.io/harbor",
                title: "Other Harbor Opening",
                description:
                  "Different open vacancy sharing the generic company careers URL.",
                listingDetailFetch: {
                  attemptedAt: "2026-12-06T10:00:04.000Z",
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read in full.",
                },
              },
            ],
          });
        }
        if (url === "https://board.example.test/jobs/role-204") {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-06T10:00:00.000Z",
            completedAt: "2026-12-06T10:00:05.000Z",
            querySummary: "Pre-writer verification",
            warning: null,
            jobs: [
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://board.example.test/jobs/role-204",
                applicationUrl: null,
                producingPageUrl: "https://board.example.test/jobs/role-204",
                title: "Senior TypeScript Engineer 204",
                description: "Cached board text for role 204.",
                requestedListingMatch: {
                  same: true,
                  reason: "Initial board page read.",
                },
                listingDetailFetch: {
                  attemptedAt: "2026-12-06T10:00:02.000Z",
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read board page.",
                },
              },
              {
                ...env.seed.savedJobs[0]!,
                canonicalUrl: "https://employer.example.test/jobs/finance-lead",
                applicationUrl: null,
                producingPageUrl:
                  "https://employer.example.test/jobs/finance-lead",
                title: "Finance Lead",
                description: "Employer Apply link redirected to Finance Lead.",
                employerPageLocation: {
                  pageUrl: "https://employer.example.test/jobs/finance-lead",
                  quote: "Eastland only",
                },
                requestedListingMatch: {
                  same: false,
                  reason:
                    "Employer link opened Finance Lead instead of Senior TypeScript Engineer 204.",
                },
              },
            ],
          });
        }
        return baseImpl(source, discoveryOptions);
      },
    );

    env.store.moveJobs({
      selection: { ids: [unrelatedClosedId, sharedCareersId] },
      to: "shortlisted",
    });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(unrelatedClosedId)?.state).toBe("ready");
        expect(env.resumes.get(sharedCareersId)?.state).toBe("failed");
        expect(env.resumes.get(redirectMismatchId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    // 202 stayed open & wrote resume (unrelated closed B did not close A).
    expect(env.store.getJob(unrelatedClosedId)?.stage).toBe("shortlisted");
    // 203 kept its place rejection (shared generic careers URL on B did not override A).
    expect(env.resumes.get(sharedCareersId)?.error).toBe(
      "The posting is region-ineligible: Northland residents only.",
    );
    expect(env.store.getJob(sharedCareersId)?.stage).toBe("shortlisted");
    // 204 failed with mismatch (never saved cached board text, never reopened closure, 0 writer calls).
    expect(env.resumes.get(redirectMismatchId)?.error).toContain(
      "opened a different role",
    );
    expect(
      env.store.getJob(redirectMismatchId)?.facts.employerPageLocation,
    ).toBeUndefined();
    expect(env.store.getJob(redirectMismatchId)?.stageNote).toBe(
      "Closed: prior check.",
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft.mock.calls[0]?.[0].job.title).toContain("202");
  });

  it("replaces an unreadable shortlist check with Apply's closed outcome without writing a resume", async () => {
    let blocked = true;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      readsByUrl: {
        "https://replica.test/jobs/206": () => ({
          searchRejection: blocked
            ? { category: "unreadable", reason: "Site requires sign-in." }
            : { category: "closed", reason: "The role was filled." },
        }),
      },
    });
    const id = env.store.saveFoundJobs({ searchId: null, jobs: [makeJob(206)] })
      .added[0]!;
    env.resumeService.start();
    env.store.setStage([id], "shortlisted");
    await vi.waitFor(
      () => expect(env.resumes.get(id)?.recoverableRead).toBe(true),
      { timeout: 10_000 },
    );
    expect(env.resumes.get(id)?.error).toBe(
      "The posting could not be verified: Site requires sign-in.",
    );

    blocked = false;
    expect(
      env.applications.applyJobs({ selection: { ids: [id] } }).queued,
    ).toBe(1);
    await env.applicationService.start();
    await vi.waitFor(
      () => expect(env.applications.forJobs([id])[0]?.state).toBe("closed"),
      { timeout: 10_000 },
    );
    expect(env.store.getJob(id)?.stage).toBe("hidden");
    expect(env.resumeService.list({ stage: "shortlisted" })).toMatchObject({
      rows: [],
      resumeRetryCounts: { failures: 0, postings: 0 },
    });
    expect(env.createResumeDraft).not.toHaveBeenCalled();
  });

  it("uses clean single-posting verification copy when pre-resume hits a Cloudflare Turnstile block without search-stage fallback text", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
    });
    const blockedUrl = "https://board.example.test/jobs/turnstile-blocked-205";
    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(205, {
          url: blockedUrl,
          applyUrl: null,
        }),
      ],
    }).added as [number];

    env.runAgentDiscovery.mockImplementationOnce(() =>
      Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: "2026-12-07T10:00:00.000Z",
          completedAt: "2026-12-07T10:00:05.000Z",
          querySummary: "Pre-writer verification",
          warning: null,
          inventoryCompleteness: "partial",
          jobs: [],
          agentMetadata: {
            steps: 3,
            incomplete: true,
            transcriptMessageCount: 0,
            reviewTranscript: [],
            compactionState: null,
            compactionUsedFallbackTrigger: false,
            phaseCompletionMode: "blocked_site_protection",
            phaseCompletionReason: "Cloudflare Turnstile kept resetting.",
            accessBlockerReason: "site_protection",
            parkedTab: {
              tabId: null,
              url: blockedUrl,
              title: null,
            },
          },
        }),
      ),
    );

    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(jobId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    const resume = env.resumes.get(jobId);
    expect(resume?.recoverableRead).toBe(true);
    expect(resume?.error).toBe(
      "Could not verify this posting because a site security check blocked access.",
    );
    expect(resume?.error).not.toContain("Stopped early after reading");
    expect(resume?.error).not.toContain("How many were kept");
    expect(env.store.getJob(jobId)?.stage).toBe("shortlisted");
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    const failed = env.resumeService.list({ stage: "shortlisted" });
    expect(failed.resumeRetryCounts).toEqual({ failures: 0, postings: 1 });
    expect(failed.rows[0]).toMatchObject({
      canApply: true,
      canApplyInBulk: true,
      resume: { recoverableRead: true, error: resume?.error },
    });
    expect(failed.rows[0]?.resume?.postingResult).toBeUndefined();

    env.resumeService.rewrite(jobId, resume!.updatedAt);
    await vi.waitFor(() => expect(env.resumes.get(jobId)?.state).toBe("ready"));
    expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
    const recovered = env.resumeService.list({ stage: "shortlisted" });
    expect(recovered.resumeRetryCounts).toEqual({ failures: 0, postings: 0 });
    expect(recovered.rows[0]?.resume?.error).toBeNull();
    expect(recovered.rows[0]?.resume?.recoverableRead).toBeUndefined();
  });

  it("starts pre-writer verification directly on a specific external employer applyUrl and keeps same-host or generic portals on job.url", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://aggregator.example.test/jobs/210": {
          canonicalUrl: "https://jobs.ats-employer.example.test/acme/req-210",
          description: "Verified directly on employer ATS.",
          requestedListingMatch: {
            same: true,
            reason: "Same role on employer ATS.",
          },
        },
        "https://aggregator.example.test/jobs/211": {
          description: "Verified via board page for same-host apply link.",
        },
        "https://aggregator.example.test/jobs/212": {
          description: "Verified via board page for generic portal apply link.",
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(210, {
          url: "https://aggregator.example.test/jobs/210",
          applyUrl: "https://jobs.ats-employer.example.test/acme/req-210",
        }),
        makeJob(211, {
          url: "https://aggregator.example.test/jobs/211",
          applyUrl: "https://aggregator.example.test/apply/211",
        }),
        makeJob(212, {
          url: "https://aggregator.example.test/jobs/212",
          applyUrl: "https://boards.greenhouse.io/acme",
        }),
      ],
    }).added as [number, number, number];

    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(ids.every((id) => env.resumes.get(id)?.state === "ready")).toBe(
          true,
        );
      },
      { timeout: 10_000 },
    );

    const directCall = env.discoveryCalls.find(
      (call) => call.url === "https://aggregator.example.test/jobs/210",
    );
    expect(directCall?.startingUrls).toEqual([
      "https://jobs.ats-employer.example.test/acme/req-210",
    ]);
    expect(directCall?.navigationHostnames).toEqual([
      "aggregator.example.test",
      "jobs.ats-employer.example.test",
    ]);
    expect(directCall?.siteInstructions.join("\n")).toContain(
      "Opened the direct employer application URL on record",
    );

    const sameHostCall = env.discoveryCalls.find(
      (call) => call.url === "https://aggregator.example.test/jobs/211",
    );
    expect(sameHostCall?.startingUrls).toEqual([
      "https://aggregator.example.test/jobs/211",
    ]);

    const genericPortalCall = env.discoveryCalls.find(
      (call) => call.url === "https://aggregator.example.test/jobs/212",
    );
    expect(genericPortalCall?.startingUrls).toEqual([
      "https://aggregator.example.test/jobs/212",
    ]);
  });

  it("supplies spokenLanguages and cross-board send-ledger facts to pre-writer vetting so required-language and already-submitted postings stop with ZERO resume_writer calls", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "aggressive",
      readsByUrl: {
        "https://board-a.example.test/jobs/220": {
          description:
            "German C1 required (Ausgezeichnete Deutschkenntnisse in Wort und Schrift).",
          searchRejection: {
            category: "person_exclusion",
            reason:
              "Posting requires fluent German (C1), but candidate spokenLanguages lists only English (C2) and Albanian (native).",
          },
        },
        "https://board-b.example.test/jobs/221": {
          description: "Duplicate posting already submitted via ATS.",
          searchRejection: {
            category: "person_exclusion",
            reason:
              "Already submitted to this posting in send ledger (prior confirmed submission).",
          },
        },
      },
      readInputsWrapper: async (base) => {
        const inputs = await base();
        return {
          ...inputs,
          profile: {
            ...inputs.profile,
            spokenLanguages: [
              {
                id: "lang_en",
                language: "English",
                proficiency: "C2",
                interviewPreference: true,
                notes: null,
              },
              {
                id: "lang_sq",
                language: "Albanian",
                proficiency: "native",
                interviewPreference: false,
                notes: null,
              },
            ],
          },
        };
      },
    });

    // "skip" reports a required-language conflict; "ask_once" keeps it for Apply.
    env.preferences.settings.patch({
      fields: { "aiBehavior.applying.eligibilityConflictBehavior": "skip" },
    });
    env.seed.settings = env.preferences.settings.read();

    // Seed a confirmed prior submission on a distinct board/job row that shares the
    // same employer ATS URL under a slightly different employer display name.
    const [priorSubmittedJobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(219, {
          company: "Orbit Systems Inc.",
          title: "Senior Platform Engineer",
          url: "https://ats.orbit.example.test/jobs/req-221",
          applyUrl: "https://ats.orbit.example.test/jobs/req-221/apply",
        }),
      ],
    }).added as [number];
    env.store.setStage([priorSubmittedJobId], "shortlisted");
    env.resumes.startWriting(priorSubmittedJobId, "original");
    env.resumes.finishWriting(priorSubmittedJobId, null);
    env.applications.applyJobs({ selection: { ids: [priorSubmittedJobId] } });
    const priorApp = env.applications.claimNext()!;
    const submittedAt = Date.parse("2026-11-26T10:00:00.000Z");
    env.store
      .sql(
        `UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(submittedAt, submittedAt, priorApp.id);

    const [germanJobId, duplicateJobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(220, {
          company: "DACH Support GmbH",
          title: "Kundenberater Deutsch C1",
          url: "https://board-a.example.test/jobs/220",
          applyUrl: "https://board-a.example.test/apply/220",
        }),
        makeJob(221, {
          company: "Orbit Platform Division",
          title: "Senior Platform Engineer",
          url: "https://board-b.example.test/jobs/221",
          applyUrl: null,
        }),
      ],
    }).added as [number, number];

    // An older database can still have two jobs when the second board only
    // exposed its ATS destination after discovery. Current ingestion would
    // have merged them had that destination been present on the card.
    const destination = "https://ats.orbit.example.test/jobs/req-221/apply";
    env.store.sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
      .run(destination, duplicateJobId);
    env.store.sql("UPDATE job_sightings SET apply_url = ? WHERE job_id = ?")
      .run(destination, duplicateJobId);

    env.store.moveJobs({
      selection: { ids: [germanJobId, duplicateJobId] },
      to: "shortlisted",
    });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(germanJobId)?.state).toBe("failed");
        expect(env.resumes.get(duplicateJobId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    expect(env.createResumeDraft).not.toHaveBeenCalled();

    const germanCall = env.discoveryCalls.find(
      (call) => call.url === "https://board-a.example.test/jobs/220",
    );
    expect(germanCall?.userProfile.spokenLanguages).toEqual([
      {
        id: "lang_en",
        language: "English",
        proficiency: "C2",
        interviewPreference: true,
        notes: null,
      },
      {
        id: "lang_sq",
        language: "Albanian",
        proficiency: "native",
        interviewPreference: false,
        notes: null,
      },
    ]);
    expect(germanCall?.siteInstructions.join("\n")).toContain(
      "Candidate recorded spoken languages from Profile",
    );
    expect(env.resumes.get(germanJobId)?.error).toContain(
      "The posting is excluded for this candidate:",
    );
    expect(env.resumes.get(germanJobId)?.error).toContain("German (C1)");

    const duplicateCall = env.discoveryCalls.find(
      (call) => call.url === "https://board-b.example.test/jobs/221",
    );
    expect(duplicateCall?.siteInstructions.join("\n")).toContain(
      "Send-ledger matches for this posting's URLs",
    );
    expect(duplicateCall?.siteInstructions.join("\n")).toContain(
      `"applicationId":${priorApp.id}`,
    );
    expect(env.resumes.get(duplicateJobId)?.error).toContain(
      "Already submitted",
    );
  });

  it("falls back to the original board listing when opening a stale direct external applyUrl fails before the browser agent runs", async () => {
    const staleDirectUrl =
      "https://stale-employer.example.test/careers/req-230";
    const thrownDirectUrl = "https://dead-dns.example.test/careers/req-231";
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      onDiscovery: (discoveryOptions) => {
        const opened = discoveryOptions.startingUrls[0];
        if (opened === staleDirectUrl) {
          return DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-12-08T08:00:00.000Z",
            completedAt: "2026-12-08T08:00:01.000Z",
            querySummary: "Requested listing",
            warning: `Agent discovery failed: The dedicated browser could not open ${staleDirectUrl}: net::ERR_NAME_NOT_RESOLVED`,
            inventoryCompleteness: "unknown",
            jobs: [],
            agentMetadata: null,
          });
        }
        if (opened === thrownDirectUrl) {
          throw new Error(
            `The dedicated browser could not open ${thrownDirectUrl}: net::ERR_CONNECTION_REFUSED`,
          );
        }
        return undefined;
      },
      readsByUrl: {
        "https://aggregator.example.test/jobs/230": {
          description:
            "Updated open vacancy read via board fallback with fresh employer link.",
          applicationUrl: "https://fresh-ats.example.test/apply/req-230",
        },
        "https://aggregator.example.test/jobs/231": {
          description:
            "Updated open vacancy read via board fallback after thrown navigation error.",
          applicationUrl: "https://fresh-ats.example.test/apply/req-231",
        },
      },
    });

    const [warningFallbackId, thrownFallbackId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(230, {
          url: "https://aggregator.example.test/jobs/230",
          applyUrl: staleDirectUrl,
        }),
        makeJob(231, {
          url: "https://aggregator.example.test/jobs/231",
          applyUrl: thrownDirectUrl,
        }),
      ],
    }).added as [number, number];

    env.store.moveJobs({
      selection: { ids: [warningFallbackId, thrownFallbackId] },
      to: "shortlisted",
    });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(warningFallbackId)?.state).toBe("ready");
        expect(env.resumes.get(thrownFallbackId)?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );

    const calls230 = env.discoveryCalls.filter(
      (call) => call.url === "https://aggregator.example.test/jobs/230",
    );
    expect(calls230).toHaveLength(2);
    expect(calls230[0]?.startingUrls).toEqual([staleDirectUrl]);
    expect(calls230[1]?.startingUrls).toEqual([
      "https://aggregator.example.test/jobs/230",
    ]);
    expect(calls230[1]?.siteInstructions.join("\n")).toContain(
      `Opening the direct employer application URL on record (${staleDirectUrl}) failed before the page loaded`,
    );

    const calls231 = env.discoveryCalls.filter(
      (call) => call.url === "https://aggregator.example.test/jobs/231",
    );
    expect(calls231).toHaveLength(2);
    expect(calls231[0]?.startingUrls).toEqual([thrownDirectUrl]);
    expect(calls231[1]?.startingUrls).toEqual([
      "https://aggregator.example.test/jobs/231",
    ]);
    expect(calls231[1]?.siteInstructions.join("\n")).toContain(
      "ERR_CONNECTION_REFUSED",
    );
  });

  it("discards late positive and restricted reads after another writer replaces their leases", async () => {
    const jobs = [makeJob(801), makeJob(802)];
    const ids = new Map<string, number>();
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      onDiscovery(options) {
        const url = options.requestedListing!.url;
        const id = ids.get(url);
        if (!id) return;
        ids.delete(url);
        // Another writer takes the row without aborting this reader's signal.
        env.resumes.setLevel(id, "light");
        return makePostingDiscovery(
          env.seed.savedJobs[0]!,
          url,
          options.requestedListing!.title,
          {
            description: "Late response from the previous lease.",
            producingPageUrl: url,
            employerPageLocation: { quote: "Northland only", pageUrl: url },
            ...(url === jobs[0]!.url
              ? {
                  searchRejection: {
                    category: "place",
                    reason: "Not eligible.",
                  },
                }
              : {}),
          },
        );
      },
    });
    const added = env.store.saveFoundJobs({ searchId: null, jobs }).added;
    for (const id of added) ids.set(env.store.getJob(id)!.url, id);
    env.store.moveJobs({ selection: { ids: added }, to: "shortlisted" });
    env.resumeService.start();
    await vi.waitFor(
      () => {
        for (const id of added) {
          expect(env.resumes.get(id)).toMatchObject({
            state: "ready",
            level: "light",
          });
        }
      },
      { timeout: 10_000 },
    );
    expect(env.createResumeDraft).toHaveBeenCalledTimes(2);
    for (const id of added) {
      expect(env.store.getJob(id)?.facts.employerPageLocation).toBeUndefined();
    }
  }, 15_000);

  it("keeps a newer employer observation when an older listing read finishes last", async () => {
    const env = await setupApplyEnv({ writeResumesOnShortlist: false });
    const [id] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(803)],
    }).added as [number];
    const pageUrl = "https://employer.example.test/803";
    const newer = { pageUrl, quote: "New scope", location: "Westland" };
    const read = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) => {
        env.store.recordEmployerPageLocation(id, newer);
        return Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: job.url,
          producingPageUrl: pageUrl,
          description: "Build distributed TypeScript services.",
          employerPageLocation: {
            pageUrl,
            quote: "Old scope",
            location: "Northland",
          },
        });
      },
    });
    const refreshed = await read(
      env.store.getJob(id)!,
      new AbortController().signal,
    );
    expect(refreshed.facts.employerPageLocation).toEqual(newer);
    expect(env.store.getJob(id)?.facts.employerPageLocation).toEqual(newer);
  });

  it("keeps board and live employer evidence across a restriction, SQLite reopen and changed eligible read", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-listing-location-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "jobs.sqlite");
    const employer = "https://employer.example.test/live/42";
    const restricted = {
      quote: "Philippines",
      pageUrl: employer,
      eligibilityNote: "You live outside the Philippines, where this employer hires.",
    };
    const original = makeJob(42, {
      location: "Anywhere",
      facts: { listingCardText: "Senior TypeScript Engineer — Anywhere" },
    });
    const observed = employer + "?tracking=1#application";
    const env = await setupApplyEnv({
      databasePath,
      writeResumesOnShortlist: true,
      readsByUrl: {
        [original.url]: {
          fullPostingText: false,
          producingPageUrl: observed,
          employerPageLocation: { ...restricted, pageUrl: observed },
          searchRejection: {
            category: "place",
            reason: "The hiring country excludes this candidate.",
          },
        },
      },
    });
    const [id] = env.store.saveFoundJobs({ searchId: null, jobs: [original] })
      .added as [number];
    env.store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    env.resumeService.start();
    await vi.waitFor(() => expect(env.resumes.get(id)?.state).toBe("failed"), {
      timeout: 10_000,
    });
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.resumes.get(id)?.postingResult?.category).toBe("place");
    env.resumeService.stop();
    env.store.close();

    const reopened = openJobStore(databasePath);
    try {
      const board = {
        listingLocation: "Anywhere",
        listingCardText: original.facts?.listingCardText,
      };
      expect(reopened.getJob(id)).toMatchObject({
        stage: "shortlisted",
        description: original.description,
        facts: { ...board, employerPageLocation: restricted },
      });
      reopened.setStage([id], "found");
      expect(reopened.getJobForFit(id)?.facts.employerPageLocation).toEqual(
        restricted,
      );
      const revised = {
        pageUrl: employer,
        quote: "We now hire worldwide.",
        location: "Worldwide",
      };
      const read = createResumeListingReader({
        store: reopened,
        resumes: createResumeStore(reopened),
        readPosting: (job) =>
          Promise.resolve({
            ...env.seed.savedJobs[0]!,
            canonicalUrl: job.url,
            description: "Build distributed systems across regions.",
            producingPageUrl: employer,
            employerPageLocation: revised,
          }),
      });
      const refreshed = await read(
        reopened.getJob(id)!,
        new AbortController().signal,
      );
      const expected = {
        location: "Worldwide",
        facts: { ...board, employerPageLocation: revised },
      };
      expect(refreshed).toMatchObject(expected);
      expect(reopened.getJobForFit(id)).toMatchObject(expected);
    } finally {
      reopened.close();
    }
  });

  it("vets Greenhouse, Ashby, and Lever postings directly over HTTP JSON with zero browser reads, surfaces location/office/secondaryLocations verbatim, and skips resume_writer on region-ineligible roles", async () => {
    const httpCalls: string[] = [];
    const vettingPrompts: string[] = [];
    const waitForBrowserReady = vi.fn(() => Promise.resolve());

    const readHttpPage: ReadDiscoveryPostingPage = vi.fn((url: string) => {
      httpCalls.push(url);
      if (url.includes("boards-api.greenhouse.io/v1/boards/acme/jobs/1001")) {
        return Promise.resolve({
          finalUrl: "https://live.example.test/postings/1001?via=api",
          html: JSON.stringify({
            id: 1001,
            title: "Senior TypeScript Engineer",
            company_name: "Acme Cloud",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1001",
            location: { name: "Remote - Global" },
            offices: [{ name: "Global Remote", location: "Worldwide" }],
            metadata: [{ name: "Hiring Scope", value: "Worldwide" }],
            content:
              "&lt;p&gt;Build distributed TypeScript services globally with zero country restriction.&lt;/p&gt;",
            updated_at: "2026-12-07T09:00:00Z",
          }),
        });
      }
      if (url.includes("api.ashbyhq.com/posting-api/job-board/acme")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            jobs: [
              {
                id: "ashby-us-1",
                title: "Platform Engineer",
                jobUrl: "https://jobs.ashbyhq.com/acme/ashby-us-1",
                applyUrl:
                  "https://jobs.ashbyhq.com/acme/ashby-us-1/application",
                location: "Remote",
                address: {
                  postalAddress: {
                    addressLocality: "San Francisco",
                    addressRegion: "CA",
                    addressCountry: "United States",
                  },
                },
                secondaryLocations: [
                  {
                    location: "New York, United States",
                    address: {
                      postalAddress: {
                        addressLocality: "New York",
                        addressRegion: "NY",
                        addressCountry: "United States",
                      },
                    },
                  },
                ],
                isRemote: true,
                isListed: true,
                descriptionPlain:
                  "Build internal platforms. Candidates must reside and be authorized to work in the United States.",
              },
            ],
          }),
        });
      }
      if (url.includes("api.eu.lever.co/v0/postings/acme/lever-eu-1")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            id: "lever-eu-1",
            text: "Staff Backend Engineer",
            hostedUrl: "https://jobs.eu.lever.co/acme/lever-eu-1",
            applyUrl: "https://jobs.eu.lever.co/acme/lever-eu-1/apply",
            workplaceType: "remote",
            categories: {
              location: "Remote - Anywhere",
              allLocations: ["Remote - Anywhere"],
              commitment: "Full-time",
            },
            descriptionPlain:
              "Own distributed Node.js APIs. Open to global remote engineers.",
            createdAt: Date.parse("2026-12-07T08:00:00.000Z"),
          }),
        });
      }
      return Promise.reject(new DiscoveryPageReadError(404, url));
    });

    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const userText = String(messages[1]?.content ?? "");
      vettingPrompts.push(userText);
      if (userText.includes("ashby-us-1")) {
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Exact Ashby posting ID match.",
            needsBrowserVerification: false,
            location: "Remote - United States",
            employerPageLocation: {
              quote:
                "Candidates must reside and be authorized to work in the United States.",
              location: "United States",
            },
            rejection: {
              category: "place",
              reason:
                "Posting restricts hiring to United States residents only.",
            },
          }),
        });
      }
      if (userText.includes("lever-eu-1")) {
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Exact Lever posting match via direct applyUrl.",
            needsBrowserVerification: false,
            location: "Remote - Anywhere",
            rejection: null,
          }),
        });
      }
      return Promise.resolve({
        content: JSON.stringify({
          same: true,
          sameReason: "Exact Greenhouse posting ID match.",
          needsBrowserVerification: false,
          location: "Remote - Global",
          employerPageLocation: { quote: "Remote - Global" },
          rejection: null,
        }),
      });
    });

    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readHttpPage,
      chatWithTools,
      waitForBrowserReady,
    });

    const [ghId, ashbyId, leverId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(301, {
          title: "Senior TypeScript Engineer",
          company: "Acme Cloud",
          url: "https://job-boards.greenhouse.io/acme/jobs/1001",
          applyUrl: "https://job-boards.greenhouse.io/acme/jobs/1001",
        }),
        makeJob(302, {
          title: "Platform Engineer",
          company: "Acme Cloud",
          url: "https://jobs.ashbyhq.com/acme/ashby-us-1",
          applyUrl: "https://jobs.ashbyhq.com/acme/ashby-us-1/application",
        }),
        makeJob(303, {
          title: "Staff Backend Engineer",
          company: "Acme EU",
          url: "https://aggregator.example.test/jobs/lever-eu-1",
          applyUrl: "https://jobs.eu.lever.co/acme/lever-eu-1/apply",
        }),
      ],
    }).added as [number, number, number];

    env.store.moveJobs({
      selection: { ids: [ghId, ashbyId, leverId] },
      to: "shortlisted",
    });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        expect(env.resumes.get(ghId)?.state).toBe("ready");
        expect(env.resumes.get(leverId)?.state).toBe("ready");
        expect(env.resumes.get(ashbyId)?.state).toBe("failed");
      },
      { timeout: 10_000 },
    );

    // Zero browser reads and zero browser-ready waits for all 3 structured ATS jobs!
    expect(env.runAgentDiscovery).not.toHaveBeenCalled();
    expect(waitForBrowserReady).not.toHaveBeenCalled();
    expect(httpCalls).toHaveLength(3);

    expect(env.store.getJob(ghId)?.facts.employerPageLocation).toEqual({
      pageUrl: "https://live.example.test/postings/1001",
      quote: "Remote - Global",
    });
    expect(env.store.getJob(ashbyId)?.facts.employerPageLocation).toEqual({
      pageUrl: "https://api.ashbyhq.com/posting-api/job-board/acme",
      quote:
        "Candidates must reside and be authorized to work in the United States.",
      location: "United States",
    });
    expect(
      env.store.getJob(leverId)?.facts.employerPageLocation,
    ).toBeUndefined();

    // Ashby's structured postalAddress + secondaryLocations reached the model verbatim.
    const ashbyPrompt = vettingPrompts.find((text) =>
      text.includes("ashby-us-1"),
    );
    expect(ashbyPrompt).toContain("San Francisco, CA, United States");
    expect(ashbyPrompt).toContain("New York, United States");

    // Region-ineligible Ashby role was settled without calling resume_writer.
    expect(env.resumes.get(ashbyId)?.error).toContain(
      "The posting is region-ineligible:",
    );
    expect(env.resumes.get(ashbyId)?.error).toContain(
      "United States residents only",
    );
    expect(env.store.getJob(ashbyId)?.stage).toBe("shortlisted");
    expect(
      env.createResumeDraft.mock.calls.some(
        (call) => call[0].job.title === "Platform Engineer",
      ),
    ).toBe(false);
    expect(env.createResumeDraft).toHaveBeenCalledTimes(2);

    // On-demand Apply vetting (writeResumesOnShortlist: false) also uses direct ATS JSON with zero browser reads.
    const onDemandEnv = await setupApplyEnv({
      writeResumesOnShortlist: false,
      tailoringMode: "balanced",
      readHttpPage,
      chatWithTools,
    });
    const [onDemandGhId] = onDemandEnv.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(304, {
          title: "Senior TypeScript Engineer",
          company: "Acme Cloud",
          url: "https://job-boards.greenhouse.io/acme/jobs/1001",
          applyUrl: "https://job-boards.greenhouse.io/acme/jobs/1001",
        }),
      ],
    }).added as [number];
    onDemandEnv.store.moveJobs({
      selection: { ids: [onDemandGhId] },
      to: "shortlisted",
    });
    const queued = onDemandEnv.applications.applyJobs(
      { selection: { ids: [onDemandGhId] } },
      "confirm_before_submit",
    );
    expect(queued).toMatchObject({ queued: 1, notReady: 0, skipped: [] });
    await onDemandEnv.applicationService.start();
    await vi.waitFor(
      () => {
        expect(onDemandEnv.applications.forJobs([onDemandGhId])[0]?.state).toBe(
          "ready",
        );
      },
      { timeout: 10_000 },
    );
    expect(onDemandEnv.runAgentDiscovery).not.toHaveBeenCalled();
    expect(onDemandEnv.executeApplicationFlow).toHaveBeenCalledTimes(1);
    expect(
      onDemandEnv.store.getJob(onDemandGhId)?.facts.employerPageLocation,
    ).toEqual(env.store.getJob(ghId)?.facts.employerPageLocation);
  });

  it.each([
    { removed: 404, transient: 503, provider: "smartrecruiters" },
    { removed: 410, transient: 500, provider: "rippling" },
  ])(
    "writes only the open job in a mixed shortlist with $provider HTTP $removed and HTTP $transient",
    async ({ removed, transient, provider }) => {
      const smart = "https://jobs.smartrecruiters.com/Replica";
      const rippling = "https://ats.rippling.com/replica/jobs";
      const openUrl = smart + "/701-engineer";
      const closedUrl =
        provider === "smartrecruiters"
          ? smart + "/702-engineer"
          : rippling + "/r702";
      const retryUrl =
        provider === "smartrecruiters"
          ? rippling + "/r703"
          : smart + "/703-engineer";
      const smartApi = "/api.smartrecruiters.com/v1/companies/Replica/postings";
      const ripplingApi =
        "/api.rippling.com/platform/api/ats/v1/board/replica/jobs";
      const closedPath =
        provider === "smartrecruiters"
          ? smartApi + "/702"
          : ripplingApi + "/r702";
      const retryPath =
        provider === "smartrecruiters"
          ? ripplingApi + "/r703"
          : smartApi + "/703";
      const requests: string[] = [];
      const server = createServer((request, response) => {
        const path = request.url!;
        requests.push(path);
        if (path === smartApi + "/701") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              id: "701",
              name: "Senior TypeScript Engineer 701",
              company: { name: "Employer 701" },
              postingUrl: openUrl,
              active: true,
              location: { fullLocation: "Remote" },
              jobAd: {
                sections: {
                  jobDescription: {
                    text: "Build a live TypeScript event pipeline.",
                  },
                },
              },
            }),
          );
          return;
        }
        response.writeHead(
          path === closedPath ? removed : path === retryPath ? transient : 501,
        );
        response.end();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanups.push(async () => {
        const closed = once(server, "close");
        server.close();
        await closed;
      });
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing port");
      const readHttpPage = createHttpPageReader({
        fetch: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          return fetch(
            `http://127.0.0.1:${address.port}/${url.host}${url.pathname}${url.search}`,
            init,
          );
        },
      });
      const chatWithTools = vi.fn<
        NonNullable<JobFinderAiClient["chatWithTools"]>
      >(() =>
        Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Same active posting.",
            needsBrowserVerification: false,
            rejection: null,
          }),
        }),
      );
      // A missing API record is evidence for the browser agent. Only its
      // confirmation on the employer page should close a shortlisted job.
      const env = await setupApplyEnv({
        writeResumesOnShortlist: true,
        readHttpPage,
        chatWithTools,
        readsByUrl: {
          [closedUrl]: {
            fullPostingText: false,
            searchRejection: {
              category: "closed",
              reason: "The employer confirms the posting has been removed.",
            },
          },
          [retryUrl]: new Error(
            `Employer page also returned HTTP ${transient}.`,
          ),
        },
      });
      const ids = env.store.saveFoundJobs({
        searchId: null,
        jobs: [
          makeJob(702, { url: closedUrl, applyUrl: closedUrl }),
          makeJob(703, { url: retryUrl, applyUrl: retryUrl }),
          makeJob(701, { url: openUrl, applyUrl: openUrl }),
        ],
      }).added;
      expect(ids).toHaveLength(3);
      const [closedId, retryId, openId] = ids as [number, number, number];
      env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
      env.resumeService.start();
      await vi.waitFor(
        () => {
          expect(env.resumes.get(openId)?.state).toBe("ready");
          expect(env.resumes.get(closedId)?.state).toBe("failed");
          expect(env.resumes.get(retryId)?.state).toBe("failed");
        },
        { timeout: 10_000 },
      );

      expect(requests.sort()).toEqual(
        [smartApi + "/701", closedPath, retryPath].sort(),
      );
      expect(chatWithTools).toHaveBeenCalledTimes(1);
      expect(env.discoveryCalls.map((call) => call.url).sort()).toEqual(
        [closedUrl, retryUrl].sort(),
      );
      const instructions = (url: string) =>
        env.discoveryCalls
          .find((call) => call.url === url)
          ?.siteInstructions.join("\n");
      expect(instructions(closedUrl)).toContain(
        `Employer ATS (${provider}) returned HTTP ${removed}`,
      );
      expect(instructions(retryUrl)).not.toContain(
        "Live structured ATS check:",
      );
      expect(env.resumes.get(closedId)?.postingResult?.category).toBe("closed");
      expect(env.store.getJob(closedId)?.stage).toBe("hidden");
      expect(env.store.getJob(closedId)?.stageNote).toContain("Closed:");
      expect(env.resumes.get(retryId)?.recoverableRead).toBe(true);
      expect(env.resumes.get(retryId)?.postingResult).toBeFalsy();
      expect(env.store.getJob(retryId)?.stage).toBe("shortlisted");
      expect(env.store.getJob(openId)?.stage).toBe("shortlisted");
      expect(env.createResumeDraft).toHaveBeenCalledTimes(1);
      const writtenJob = env.createResumeDraft.mock.calls[0]?.[0].job;
      expect(writtenJob?.title).toBe("Senior TypeScript Engineer 701");
      expect(writtenJob?.description).toContain(
        "Build a live TypeScript event pipeline.",
      );
    },
  );

  it("falls back cleanly to browser verification and awaits waitForBrowserReady on 404, HTML response, unsupported host, and needsBrowserVerification", async () => {
    const waitForBrowserReady = vi.fn(() => Promise.resolve());
    const readHttpPage: ReadDiscoveryPostingPage = vi.fn((url: string) => {
      if (url.includes("boards-api.greenhouse.io/v1/boards/acme/jobs/404")) {
        return Promise.reject(new DiscoveryPageReadError(404, url));
      }
      if (url.includes("api.lever.co/v0/postings/acme/html-role")) {
        return Promise.resolve({
          finalUrl: url,
          html: "<!doctype html><html><body>Cloudflare challenge</body></html>",
        });
      }
      if (url.includes("api.ashbyhq.com/posting-api/job-board/acme")) {
        return Promise.resolve({
          finalUrl: url,
          html: JSON.stringify({
            jobs: [
              {
                id: "needs-browser-1",
                title: "Security Engineer",
                jobUrl: "https://jobs.ashbyhq.com/acme/needs-browser-1",
                location: "Remote",
                isListed: true,
                descriptionPlain:
                  "Apply on form to see regional office options.",
              },
            ],
          }),
        });
      }
      return Promise.reject(new DiscoveryPageReadError(500, url));
    });

    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >(() =>
      Promise.resolve({
        content: JSON.stringify({
          same: true,
          sameReason: "Needs form dropdown inspection.",
          needsBrowserVerification: true,
          rejection: null,
        }),
      }),
    );

    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readHttpPage,
      chatWithTools,
      waitForBrowserReady,
      readsByUrl: {
        "https://job-boards.greenhouse.io/acme/jobs/404": {
          description: "Verified via browser fallback after 404 JSON.",
        },
        "https://jobs.lever.co/acme/html-role": {
          description: "Verified via browser fallback after HTML response.",
        },
        "https://careers.unsupported.test/jobs/42": {
          description: "Verified directly in browser for unsupported host.",
        },
        "https://jobs.ashbyhq.com/acme/needs-browser-1": {
          description:
            "Verified via browser fallback after needsBrowserVerification=true.",
        },
      },
    });

    const ids = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(401, {
          url: "https://job-boards.greenhouse.io/acme/jobs/404",
          applyUrl: "https://job-boards.greenhouse.io/acme/jobs/404",
        }),
        makeJob(402, {
          url: "https://jobs.lever.co/acme/html-role",
          applyUrl: "https://jobs.lever.co/acme/html-role",
        }),
        makeJob(403, {
          url: "https://careers.unsupported.test/jobs/42",
          applyUrl: "https://careers.unsupported.test/jobs/42",
        }),
        makeJob(404, {
          url: "https://jobs.ashbyhq.com/acme/needs-browser-1",
          applyUrl: "https://jobs.ashbyhq.com/acme/needs-browser-1",
        }),
      ],
    }).added;

    env.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    env.resumeService.start();

    await vi.waitFor(
      () => {
        for (const id of ids) {
          expect(env.resumes.get(id)?.state).toBe("ready");
        }
      },
      { timeout: 10_000 },
    );

    expect(waitForBrowserReady).toHaveBeenCalled();
    expect(env.discoveryCalls.map((call) => call.url).sort()).toEqual([
      "https://careers.unsupported.test/jobs/42",
      "https://job-boards.greenhouse.io/acme/jobs/404",
      "https://jobs.ashbyhq.com/acme/needs-browser-1",
      "https://jobs.lever.co/acme/html-role",
    ]);
  });

  it("never falls back to saved text to write a resume for a known-closed posting", async () => {
    const env = await setupApplyEnv({ writeResumesOnShortlist: false });
    const [closedId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(501, {
          url: "https://jobs.example.test/roles/closed-role-501",
          description:
            "Detailed role description with responsibilities and qualifications.",
        }),
      ],
    }).added as [number];
    env.store
      .sql(
        `UPDATE jobs
         SET closed_from_stage = 'shortlisted',
             stage = 'hidden',
             hide_owner = 'closed_listing',
             stage_note = 'Closed: vacancy is no longer accepting applications.'
         WHERE id = ?`,
      )
      .run(closedId);

    const closedJob = env.store.getJob(closedId)!;
    // 1. Without a live browser reader, a known-closed posting throws PostingClosedError.
    const noBrowserReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
    });
    await expect(
      noBrowserReader(closedJob, new AbortController().signal),
    ).rejects.toThrow(PostingClosedError);

    // 2. On the Apply path (fallbackToSavedOnReadError: true), a transient/unreadable
    // error must NEVER fall back to saved text and trigger resume_writer on a known-closed job.
    const failingLiveReader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: () => Promise.reject(new Error("Transient HTTP 503")),
    });
    await expect(
      failingLiveReader(closedJob, new AbortController().signal, {
        fallbackToSavedOnReadError: true,
      }),
    ).rejects.toThrow(PostingClosedError);

    // 3. When the DB row has been reopened while an in-flight JobDetail snapshot
    // still carries stale "Closed:" stageNote, a transient 503 uses the current DB row
    // as closure authority and must NOT throw PostingClosedError / re-close the posting.
    env.store
      .sql(
        `UPDATE jobs
         SET closed_from_stage = NULL,
             stage = 'shortlisted',
             hide_owner = NULL,
             stage_note = NULL
         WHERE id = ?`,
      )
      .run(closedId);

    const reopenedFallback = await failingLiveReader(
      closedJob,
      new AbortController().signal,
      { fallbackToSavedOnReadError: true },
    );
    expect(reopenedFallback.id).toBe(closedId);
  });

  it("invalidates same-company Found siblings on pre-writer place failure and honors explicit user Rewrite under always_apply", async () => {
    let conflictCalls = 0;
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      tailoringMode: "balanced",
      readsByUrl: {
        "https://replica.test/jobs/901": () => {
          conflictCalls += 1;
          // First call is Daily Run (forced to "skip" -> returns place rejection);
          // second call is explicit user Rewrite under always_apply (retains posting).
          return conflictCalls === 1
            ? {
                fullPostingText: false,
                searchRejection: {
                  category: "place",
                  reason: "Requires US residence.",
                },
              }
            : {
                description:
                  "Build distributed TypeScript platforms. US residence preferred.",
                employerPageLocation: {
                  pageUrl: "https://replica.test/jobs/901",
                  quote: "US residents",
                  eligibilityNote: "US residence requirement.",
                },
              };
        },
      },
    });
    env.preferences.settings.patch({
      fields: {
        "aiBehavior.applying.eligibilityConflictBehavior": "always_apply",
      },
    });
    env.seed.settings = env.preferences.settings.read();

    const [dailyJobId, siblingFoundId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(901, { company: "StrictGeo Corp" }),
        makeJob(902, { company: "StrictGeo Corp" }),
      ],
    }).added as [number, number];

    env.store.setFit([
      {
        id: dailyJobId,
        score: 88,
        summary: "Strong fit.",
        reasons: [],
        gaps: [],
      },
      {
        id: siblingFoundId,
        score: 87,
        summary: "Strong fit.",
        reasons: [],
        gaps: [],
      },
    ]);

    const daily = createDailyRunStore(env.store);
    const cycle = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now(),
    });
    daily.shortlistWave(cycle.id, [dailyJobId]);
    env.resumeService.start();

    await vi.waitFor(
      () => expect(env.resumes.get(dailyJobId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );
    expect(env.resumes.get(dailyJobId)?.postingResult).toEqual({
      category: "place",
      reason: "Requires US residence.",
    });

    // Same-company Found sibling is immediately view-deferred (fit_stale = 4)
    // so Daily Run refreshes it with priorPostingReads before shortlisting it.
    expect(
      env.store
        .sql("SELECT fit_stale FROM jobs WHERE id = ?")
        .get(siblingFoundId),
    ).toEqual({ fit_stale: 4 });
    // Failed job itself has location_fit_pending = 1 so returning it to Found refreshes Fit.
    expect(
      env.store
        .sql("SELECT location_fit_pending FROM jobs WHERE id = ?")
        .get(dailyJobId),
    ).toEqual({ location_fit_pending: 1 });

    // Explicit user Rewrite releases Daily Run ownership and honors always_apply.
    env.resumeService.rewrite(dailyJobId);
    await vi.waitFor(
      () => expect(env.resumes.get(dailyJobId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );
    expect(
      env.store
        .sql("SELECT 1 FROM daily_run_shortlist WHERE job_id = ?")
        .get(dailyJobId),
    ).toBeUndefined();
    const retryPrompt =
      env.discoveryCalls
        .filter((call) => call.url === "https://replica.test/jobs/901")
        .at(-1)
        ?.siteInstructions.join("\n") ?? "";
    expect(retryPrompt).toContain(
      "authorized applying with their real, accurate details",
    );
  });

  it("clears stale atsAvailabilityEvidence and applyLinkRedirectEvidence when pre-writer verifies the live posting open", async () => {
    const env = await setupApplyEnv({ writeResumesOnShortlist: false });
    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(905, {
          facts: {
            atsAvailabilityEvidence: {
              provider: "employer_page",
              requestedUrl: "https://replica.test/jobs/905",
              observedUrl: "https://replica.test/jobs/905",
              observedAt: "2026-12-09T10:00:00.000Z",
              reason: "http_not_found",
              status: 404,
              detail: "HTTP 404",
            },
            applyLinkRedirectEvidence: {
              requestedUrl: "https://replica.test/jobs/905",
              landedUrl: "https://replica.test/careers",
              observedAt: "2026-12-09T10:00:00.000Z",
              differentHost: false,
              genericOrNonPosting: true,
            },
          },
        }),
      ],
    }).added as [number];

    const reader = createResumeListingReader({
      store: env.store,
      resumes: env.resumes,
      readPosting: (job) =>
        Promise.resolve({
          ...env.seed.savedJobs[0]!,
          canonicalUrl: job.url,
          producingPageUrl: job.url,
          description: "Live verified TypeScript engineering role.",
        }),
    });

    const refreshed = await reader(
      env.store.getJob(jobId)!,
      new AbortController().signal,
    );
    expect(refreshed.facts).not.toHaveProperty("atsAvailabilityEvidence");
    expect(refreshed.facts).not.toHaveProperty("applyLinkRedirectEvidence");
    expect(env.store.getJob(jobId)?.facts.atsAvailabilityEvidence).toBeUndefined();
    expect(env.store.getJob(jobId)?.facts.applyLinkRedirectEvidence).toBeUndefined();
  });

  it("propagates fit.eligibility, fit.closed, dates, and availability/redirect/active-feed facts into pre-writer verification and clears stale activeFeedEvidence on live open read", async () => {
    const env = await setupApplyEnv({ writeResumesOnShortlist: true });
    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(906, {
          postedAt: "2026-10-01T00:00:00.000Z",
          facts: {
            fullListingRead: true,
            sourcePostingDates: [
              {
                sourceKind: "employer_ats",
                sourceId: "src-1",
                sourceLabel: "Employer ATS",
                url: "https://replica.test/jobs/906",
                postedAt: "2026-10-01T00:00:00.000Z",
              },
            ],
            atsAvailabilityEvidence: {
              provider: "greenhouse",
              requestedUrl: "https://boards.greenhouse.io/acme/jobs/906",
              observedUrl: "https://boards.greenhouse.io/acme/jobs/906",
              observedAt: "2026-12-15T00:00:00.000Z",
              reason: "http_not_found",
              status: 404,
              detail: "Greenhouse returned 404",
            },
            applyLinkRedirectEvidence: {
              requestedUrl: "https://replica.test/apply/906",
              landedUrl: "https://replica.test/careers",
              observedAt: "2026-12-15T00:00:00.000Z",
              differentHost: false,
              genericOrNonPosting: true,
            },
            activeFeedEvidence: {
              sourceId: "replica",
              sourceLabel: "Replica Board",
              lastSeenAt: "2026-12-10T00:00:00.000Z",
              lastCompleteReadAt: "2026-12-15T00:00:00.000Z",
              absentFromLatestCompleteRead: true,
            },
          },
        }),
      ],
    }).added as [number];

    env.store.setFit([
      {
        id: jobId,
        score: 20,
        closed: true,
        summary: "US residents only and appears closed.",
        reasons: [],
        gaps: [],
        eligibility: {
          assessment: "blocked",
          explanation: "US residents only.",
          quote: "Must reside in US",
          kind: "country_remote",
          countries: ["US"],
        },
      },
    ]);
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    env.resumeService.start();

    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("ready"),
      { timeout: 10_000 },
    );

    const prompt =
      env.discoveryCalls
        .find((call) => call.url === "https://replica.test/jobs/906")
        ?.siteInstructions.join("\n") ?? "";
    expect(prompt).toContain("fitClosed=true");
    expect(prompt).toContain("fitEligibility=");
    expect(prompt).toContain("flagged an eligibility restriction");
    expect(prompt).toContain('"postedAt":"2026-10-01T00:00:00.000Z"');
    expect(prompt).toContain('"atsAvailabilityEvidence"');
    expect(prompt).toContain('"applyLinkRedirectEvidence"');
    expect(prompt).toContain('"activeFeedEvidence"');

    // Verified live open read clears stale activeFeedEvidence.absentFromLatestCompleteRead.
    expect(
      env.store.getJob(jobId)?.facts.activeFeedEvidence,
    ).toBeUndefined();
  });

  it("re-verifies a previously verified shortlisted job before invoking resume_writer when active-feed absence arrives", async () => {
    const env = await setupApplyEnv({
      writeResumesOnShortlist: true,
      readsByUrl: {
        "https://replica.test/jobs/907": {
          fullPostingText: false,
          description: "This posting is closed.",
          searchRejection: {
            category: "closed",
            reason: "Vacancy is no longer accepting applications.",
          },
        },
      },
    });
    const [jobId] = env.store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeJob(907, {
          sourceId: "src-active-feed",
          description:
            "Senior TypeScript Engineer building distributed services with Node, React, and SQLite across remote teams.",
          facts: { fullListingRead: true },
        }),
      ],
    }).added as [number];
    env.store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });

    // Mark as previously verified from an earlier run, then report absent from active feed.
    const lease = env.resumes.startWritingLease(jobId, "tailored")!;
    env.resumes.markListingVerified(jobId, lease);
    env.resumes.releaseWriteLease(jobId, lease);
    env.store
      .sql("UPDATE resumes SET state = 'queued' WHERE job_id = ?")
      .run(jobId);
    env.store.recordActiveFeedRead({
      sourceId: "src-active-feed",
      liveUrls: [],
      observedAt: Date.parse("2026-12-16T00:00:00.000Z"),
    });

    env.resumeService.start();
    env.resumeService.setLevel(jobId, "tailored");
    await vi.waitFor(
      () => expect(env.resumes.get(jobId)?.state).toBe("failed"),
      { timeout: 10_000 },
    );

    expect(env.runAgentDiscovery).toHaveBeenCalledTimes(1);
    expect(env.createResumeDraft).not.toHaveBeenCalled();
    expect(env.resumes.get(jobId)?.postingResult).toEqual({
      category: "closed",
      reason: "Vacancy is no longer accepting applications.",
    });
  });
});
