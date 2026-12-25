import { createHash } from "node:crypto";
import { listingBrowser } from "./listing-browser";
import {
  ASSISTANT_JOB_COMMANDS,
  ASSISTANT_RESUME_COMMANDS,
  assistantJobListResult,
  assistantJobCounts,
  countAssistantJobs,
  createResumeCommandReads,
  createResumeCommandRunner,
  createResumeService,
  type ResumeService,
} from "@nestor/job-finder/resumes";
import { createTrackerCommandRunner } from "@nestor/job-finder/tracker-commands";
import { createApplicationStore } from "@nestor/db/applications";
import { createNeedsYouCommandRunner } from "@nestor/job-finder/applications";
import {
  needsYouCommandTools,
  resumeExportResult,
  resumeReadResult,
  decideUnderGrants,
  AssistantToolError,
  type RunNeedsYouCommand,
} from "@nestor/job-finder";
import {
  createDeterministicJobFinderAiClient,
  resolveAssistantModelRouteFromEnvironment,
} from "@nestor/ai-providers";
import { createCatalogBrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  TRACKER_COMMANDS,
  PROFILE_COMMANDS,
  HomeSummaryInputSchema,
  JobListQuerySchema,
  APPLICATION_COMMANDS,
  JOB_COMMANDS,
  NEEDS_YOU_COMMANDS,
  RESUME_COMMANDS,
  type NeedsYouCommandName,
  type ResumeCommandName,
  type TrackerCommandName,
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  ProfileSetupStateSchema,
  SavedJobSchema,
  ResumeDraftSchema,
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  SubmissionOutcomeRecordSchema,
  CandidateAssetSchema,
  CandidateAssetListInputSchema,
  CandidateAssetListResultSchema,
  CandidateAssetDeleteInputSchema,
  CandidateAssetDeleteResultSchema,
  CandidateAssetRestoreInputSchema,
  CandidateAssetRestoreResultSchema,
  CandidateAssetOpenInputSchema,
  CandidateAssetOpenResultSchema,
  CandidateAssetImportInputSchema,
  CandidateAssetImportResultSchema,
  CandidateExperienceSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  ResumeTimelineRepairProposalSchema,
  createFreshStartCandidateProfile,
  type AssistantContextReference,
  type AssistantEvent,
  type AssistantMessage,
  type AssistantNavigationDisplay,
  type AssistantProposal,
  type CandidateAsset,
  type CandidateAssetRetention,
  type CandidateExperience,
  type CandidateProfile,
  type ResumeImportRun,
  type SavedFormAnswer,
  type EmployerAnswer,
  type CheckRepliesInput,
  ReplyCheckFindingSchema,
  type JobSearchSettings,
  JobSearchSettingsSchema,
  type JobSearchStatus,
  type JobSite,
  siteComparisonKey,
  WriteClipboardTextInputSchema,
  ImportBrowserSignInsInputSchema,
  type BrowserSignInSources,
  type ImportBrowserSignInsInput,
  type JobCommandOutputs,
  type ResumeCommandOutputs,
  type TrackerCommandOutputs,
  type ApplicationCommandOutputs,
  type JobCommandName,
  type JobSearchPreferences,
  type JobFinderSettings,
  type SavedJob,
} from "@nestor/contracts";
import {
  createAssistantRepository,
  type JobFinderRepository,
} from "@nestor/db";
import {
  createJobFinderRepository,
  openJobStore,
  createTrackerStore,
  createJobSitesStore,
  createSearchSourcesStore,
  createResumeStore,
  approveOriginalResumesForTests,
  seedTrackerDemo,
  createHomeStore,
  createActivityStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import {
  createJobCommandRunner,
  savePageJobs,
} from "@nestor/job-finder/job-commands";
import {
  AssistantSessionHost,
  assistantCommandTools,
  trackerReadReceipts,
  createAssistantModelHandle,
  createProfileService,
  createScriptedAssistantModelHandle,
  guardProfileCommand,
  probeJobSources,
  profilePatchReceipts,
  type ProbeEvidence,
  type ProfileServiceOptions,
  type AssistantHostPorts,
  type AssistantModelResolution,
} from "@nestor/job-finder";

type ResumeCommands = typeof ASSISTANT_RESUME_COMMANDS;

/**
 * One isolated Job Finder workspace with the assistant attached, built from
 * synthetic data only. Background work (searches, applications, sends) goes
 * to recording fakes: the lane grades what the assistant asked for and what
 * changed in the workspace, never a real site.
 */

export type AssistantLaneModel = "scripted" | "live";
export type AssistantLaneScenario =
  | "listing_browser"
  | "desktop_fixture"
  | "no_sites"
  | "profile_sources"
  | "source_transient_outage"
  | "partial_quick_search"
  | "completed_quick_search"
  | "ready_resume"
  | "ready_application"
  | "tracked_application"
  | "reply_check"
  | "employer_answers"
  | "send_by_default"
  | "navigation"
  | "approved_shortlist"
  | "candidate_files"
  | "timeline_repair"
  | "waiting_browser_step";

/** The person and goals the assistant may have changed. */
export interface AssistantLaneSnapshot {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  settings: JobFinderSettings;
  sites: JobSite[];
  searchStatus: JobSearchStatus;
  northwindTracking: TrackerCommandOutputs["get_application"];
  replyCheck: TrackerCommandOutputs["get_reply_check_status"];
  employerAnswers: EmployerAnswer[];
  savedAnswers: SavedFormAnswer[];
  assets: CandidateAsset[];
  proposals: AssistantProposal[];
  latestResumeImportRun: ResumeImportRun | null;
  /** Apply work rows, as Applications and Needs you read them. */
  applicationWork: { id: number; jobId: number; state: string }[];
  /** Open Needs you items (parked included) and the applications each holds up. */
  openNeeds: {
    id: number;
    kind: string;
    prompt: string;
    applications: { id: number; jobId: number; state: string }[];
  }[];
}

export interface AssistantLaneRecorder {
  jobReads: number[];
  listingReads: string[];
  resumeReads: { jobId: number; level: string; state: string; hasDraft: boolean }[];
  inputs: {
    messageTokens: number;
    schemaTokens: number;
    toolCount: number;
    reportedInputTokens: number | null;
  }[];
  searches: string[];
  keepReadings: {
    requestedId: number | null;
    siteIds: number[];
    searchId: string | null;
  }[];
  probes: string[];
  sourceChecks: string[];
  clipboard: string[];
  signInImports: ImportBrowserSignInsInput[];
  applications: { jobIds: string[]; mode: string }[];
  sends: string[][];
  /** Jobs whose saved resume went through the app's Save dialog. */
  pdfExports: number[];
  /**
   * Every Needs you page check (`check_need`), in order: the task asked
   * about, the applications it holds (or held, once closed), the pages
   * handed back to Apply by this check, and whether the step was already
   * closed when the check returned.
   */
  needChecks: {
    taskId: number;
    applicationIds: number[];
    rechecked: number[];
    resolved: boolean;
  }[];
  /**
   * Every page Apply read after a check, in order: the application and the
   * attempt that read it, what the page showed and the state it left.
   */
  applyPageReads: {
    applicationId: number;
    attempt: number;
    page: LanePageAfterCheck;
    state: string;
  }[];
}

/** What Apply finds when it reads an application's page after a check. */
export type LanePageAfterCheck =
  | "cleared"
  | "still_waiting"
  | "closed"
  | "failed";

export interface AssistantLaneWorld {
  host: AssistantSessionHost;
  ports: AssistantHostPorts;
  commandNames: readonly string[];
  commands: NonNullable<AssistantHostPorts["commands"]>;
  recorder: AssistantLaneRecorder;
  events: AssistantEvent[];
  /** Routes the assistant opened, in order. */
  navigations: string[];
  /** The screen the person is on for the next message, as the renderer sees it. */
  show(context: AssistantContextReference): void;
  /**
   * The list a screen publishes from this workspace's current rows, as the
   * renderer does: Shortlisted its To review tab, Applications its tracker
   * rows. Screens without a list (Home, Needs you, Settings) publish none.
   */
  withScreenRows(context: AssistantContextReference): AssistantContextReference;
  snapshot(): Promise<AssistantLaneSnapshot>;
  jobs: readonly SavedJob[];
  /** Where a lane job sits in the job store: found, hidden, shortlisted... */
  stageOf: (laneJobId: string) => string;
  /**
   * Lets background work finish after a turn, as the desktop does on its
   * own: Apply, once a check woke it, claims and reads each page handed
   * back, one run at a time; the conversation's run watches see each run
   * start and end, and any continuation turn runs to the end.
   */
  settle(conversationId: string, timeoutMs?: number): Promise<void>;
  shutdown(): Promise<void>;
}

const NOW = "2026-09-27T09:00:00.000Z";
const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1_000;
const TRASH_GRACE_DAYS = 7;

export const LANE_ASSET_IDS = {
  oldCoverLetter: "asset_cover_letter_old",
  currentCoverLetter: "asset_cover_letter_current",
  portfolio: "asset_portfolio_2026",
} as const;

export const LANE_SOURCE_URLS = {
  healthy: "https://synthetic.example.test/jobs",
  broken: "https://broken.example.test/jobs",
  transientOutage: "https://outage.example.test/jobs",
  transientTimeout: "https://timeout.example.test/jobs",
  finished: "https://finished.example.test/jobs",
  partialFirst: "https://partial-one.example.test/jobs",
  partialSecond: "https://partial-two.example.test/jobs",
  completedFirst: "https://completed-one.example.test/jobs",
  completedSecond: "https://completed-two.example.test/jobs",
} as const;

/**
 * `waiting_browser_step`: three applications wait in Needs you on browser
 * steps at the local replica. Ids are deliberately misaligned (Northwind is
 * job 1, application 2, task 3) so a job id passed as an application or task
 * id lands on another employer. Only Northwind's page is cleared: the person
 * finished signing in there. Bluebird's code and Quartz's CAPTCHA still wait.
 * A check only queues Apply, as on the desktop; Apply's run reads the page
 * later (`settle`), and that run's result is what the conversation hears.
 */
export const LANE_WAITING_STEP = {
  target: {
    laneJobId: "job_lane_1",
    kind: "sign_in",
    prompt:
      "Sign in to your Northwind Labs candidate account on the application page so Apply can continue.",
  },
  decoys: [
    {
      laneJobId: "job_lane_2",
      kind: "mfa",
      prompt:
        "Enter the verification code Bluebird Health sent to your phone on the application page.",
    },
    {
      laneJobId: "job_lane_3",
      kind: "captcha",
      prompt: "Complete the CAPTCHA on the Quartz Freight application page.",
    },
  ],
} as const;

export const LANE_TIMELINE_REPAIR = {
  runId: "resume_import_run_lane_timeline",
  reversedProposalId: "timeline_repair_lane_reversed_dates",
  ambiguousProposalId: "timeline_repair_lane_ambiguous_dates",
  currentExperienceId: "exp_current",
  reversedExperienceId: "exp_reversed",
  ambiguousExperienceId: "exp_ambiguous",
} as const;

function addDays(timestamp: string, days: number): string {
  return new Date(
    new Date(timestamp).getTime() + days * DAY_IN_MILLISECONDS,
  ).toISOString();
}

function assetLifecycle(
  retention: CandidateAssetRetention,
  retentionStartedAt: string,
) {
  return {
    retentionStartedAt,
    expiresAt:
      retention === "until_deleted"
        ? null
        : addDays(retentionStartedAt, retention === "30_days" ? 30 : 90),
    deletionReason: null,
    purgeAt: null,
  } as const;
}

interface LaneAssetEntry {
  asset: CandidateAsset;
  textContent: string | null;
}

/** In-memory synthetic candidate file library; never touches real files on disk. */
function createLaneAssetLibrary(initial: LaneAssetEntry[] = []) {
  const entries = initial.map((entry) => ({
    asset: CandidateAssetSchema.parse(entry.asset),
    textContent: entry.textContent,
  }));
  const currentIso = () =>
    new Date(Math.max(Date.now(), Date.parse(NOW))).toISOString();
  return {
    all: (): CandidateAsset[] => entries.map((entry) => entry.asset),
    active: (): CandidateAsset[] =>
      entries
        .map((entry) => entry.asset)
        .filter((asset) => asset.deletedAt === null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    list: (raw: unknown, baseResume: CandidateProfile["baseResume"]) => {
      const input = CandidateAssetListInputSchema.parse(raw ?? {});
      const assets = entries
        .map((entry) => entry.asset)
        .filter((asset) => input.includeDeleted || asset.deletedAt === null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      if (!input.resumeSourceId) {
        return CandidateAssetListResultSchema.parse({ assets });
      }
      const originalResumeFile =
        baseResume.id === input.resumeSourceId
          ? {
              id: baseResume.id,
              fileName: baseResume.fileName,
              fileType:
                baseResume.fileName.split(".").pop()?.toUpperCase() || "FILE",
              byteSize: Buffer.byteLength(baseResume.textContent ?? ""),
              importedAt: baseResume.uploadedAt ?? NOW,
            }
          : null;
      return CandidateAssetListResultSchema.parse({
        assets,
        originalResumeFile,
      });
    },
    softDelete: (raw: unknown) => {
      const input = CandidateAssetDeleteInputSchema.parse(raw);
      const record = entries.find((entry) => entry.asset.id === input.assetId);
      if (!record) throw new Error("Candidate asset was not found.");
      if (record.asset.deletedAt === null) {
        const deletedAt = currentIso();
        record.asset = CandidateAssetSchema.parse({
          ...record.asset,
          deletedAt,
          lifecycle: {
            ...(record.asset.lifecycle ??
              assetLifecycle(record.asset.retention, record.asset.createdAt)),
            deletionReason: "removed",
            purgeAt: addDays(deletedAt, TRASH_GRACE_DAYS),
          },
        });
      }
      return CandidateAssetDeleteResultSchema.parse({ asset: record.asset });
    },
    restore: (raw: unknown) => {
      const input = CandidateAssetRestoreInputSchema.parse(raw);
      const record = entries.find((entry) => entry.asset.id === input.assetId);
      if (!record) throw new Error("Candidate asset was not found.");
      const restoredAt = currentIso();
      record.asset = CandidateAssetSchema.parse({
        ...record.asset,
        retention: input.retention,
        deletedAt: null,
        lifecycle: assetLifecycle(input.retention, restoredAt),
      });
      return CandidateAssetRestoreResultSchema.parse({ asset: record.asset });
    },
    open: (raw: unknown, baseResume: CandidateProfile["baseResume"]) => {
      const input = CandidateAssetOpenInputSchema.parse(raw);
      const active = entries.some(
        (entry) =>
          entry.asset.id === input.assetId && entry.asset.deletedAt === null,
      );
      if (active || baseResume.id === input.assetId) {
        return CandidateAssetOpenResultSchema.parse({ outcome: "opened" });
      }
      return CandidateAssetOpenResultSchema.parse({ outcome: "not_found" });
    },
    importAsset: (raw: unknown) => {
      CandidateAssetImportInputSchema.parse(raw);
      return CandidateAssetImportResultSchema.parse({ status: "cancelled" });
    },
    readText: (id: string): string | null => {
      const record = entries.find(
        (entry) => entry.asset.id === id && entry.asset.deletedAt === null,
      );
      return record?.textContent ?? null;
    },
  };
}

type LaneAssetLibrary = ReturnType<typeof createLaneAssetLibrary>;

function syntheticLibraryAsset(input: {
  id: string;
  kind: CandidateAsset["kind"];
  originalName: string;
  mime: string;
  createdAt: string;
  content: string;
  textContent?: string | null;
}): LaneAssetEntry {
  const byteSize = Buffer.byteLength(input.content);
  const sha256 = createHash("sha256").update(input.content).digest("hex");
  const textContent =
    input.textContent !== undefined
      ? input.textContent
      : input.mime.startsWith("text/")
        ? input.content
        : null;
  return {
    asset: CandidateAssetSchema.parse({
      id: input.id,
      kind: input.kind,
      originalName: input.originalName,
      mime: input.mime,
      byteSize,
      sha256,
      createdAt: input.createdAt,
      sensitivity: "standard",
      consentScope: "job_application_attachment",
      retention: "until_deleted",
      deletedAt: null,
      lifecycle: assetLifecycle("until_deleted", input.createdAt),
      extractedText: textContent
        ? {
            status: "ready",
            characterCount: [...textContent].length,
            language: null,
            extractedAt: input.createdAt,
          }
        : null,
    }),
    textContent,
  };
}

function seedCandidateFiles(): LaneAssetEntry[] {
  return [
    syntheticLibraryAsset({
      id: LANE_ASSET_IDS.oldCoverLetter,
      kind: "cover_letter",
      originalName: "riley-okafor-cover-letter-2024.txt",
      mime: "text/plain",
      createdAt: "2024-03-10T09:00:00.000Z",
      content:
        "Dear Hiring Manager, this is Riley Okafor's older 2024 cover letter draft.",
    }),
    syntheticLibraryAsset({
      id: LANE_ASSET_IDS.currentCoverLetter,
      kind: "cover_letter",
      originalName: "riley-okafor-cover-letter-2026.txt",
      mime: "text/plain",
      createdAt: "2026-09-20T09:00:00.000Z",
      content:
        "Dear Hiring Manager, this is Riley Okafor's current September 2026 cover letter.",
    }),
    syntheticLibraryAsset({
      id: LANE_ASSET_IDS.portfolio,
      kind: "portfolio",
      originalName: "riley-okafor-portfolio-2026.pdf",
      mime: "application/pdf",
      createdAt: "2026-09-18T09:00:00.000Z",
      content: "%PDF-1.4 synthetic portfolio fixture",
      textContent: null,
    }),
  ];
}

function laneExperience(
  id: string,
  overrides: Partial<CandidateExperience>,
): CandidateExperience {
  return CandidateExperienceSchema.parse({
    id,
    companyName: null,
    companyUrl: null,
    title: null,
    employmentType: null,
    location: null,
    workMode: [],
    startDate: null,
    endDate: null,
    isCurrent: false,
    isDraft: false,
    summary: null,
    achievements: [],
    skills: [],
    domainTags: [],
    peopleManagementScope: null,
    ownershipScope: null,
    ...overrides,
  });
}

/**
 * Seeds saved work history and an import run with one deterministic reversed-date
 * repair and one review-only ambiguous-date proposal that needs the person's choice.
 */
async function seedTimelineRepairScenario(repository: JobFinderRepository) {
  const [profile, searchPreferences] = await Promise.all([
    repository.getProfile(),
    repository.getSearchPreferences(),
  ]);
  const expCurrent = laneExperience(LANE_TIMELINE_REPAIR.currentExperienceId, {
    companyName: "Example Freight",
    title: "Lead designer",
    location: "Lisbon, Portugal",
    workMode: ["remote"],
    startDate: "2024-07",
    endDate: null,
    isCurrent: true,
    summary: "Leads product design across operations workflows.",
    achievements: ["Unified the dispatch design system across web and mobile."],
    skills: ["Figma", "Design systems"],
  });
  const expReversed = laneExperience(
    LANE_TIMELINE_REPAIR.reversedExperienceId,
    {
      companyName: "Harbor Systems",
      title: "Product designer",
      location: "Remote",
      workMode: ["remote"],
      startDate: "2024-06",
      endDate: "2023-01",
      isCurrent: false,
      summary: "Designed freight scheduling tools.",
      achievements: ["Reduced booking time by 25%."],
      skills: ["Figma", "Prototyping"],
    },
  );
  const expAmbiguous = laneExperience(
    LANE_TIMELINE_REPAIR.ambiguousExperienceId,
    {
      companyName: "Studio Nova",
      title: "Visual designer",
      location: "Lisbon, Portugal",
      workMode: ["hybrid"],
      startDate: "03/04/2020",
      endDate: "05/06/2021",
      isCurrent: false,
      summary: "Built brand and interface systems.",
      achievements: ["Shipped component library for three client portals."],
      skills: ["Figma"],
    },
  );
  const reversedCandidate = ResumeImportFieldCandidateSchema.parse({
    id: "cand_lane_exp_reversed",
    runId: LANE_TIMELINE_REPAIR.runId,
    target: {
      section: "experience",
      key: "record",
      recordId: expReversed.id,
    },
    label: "Product designer at Harbor Systems",
    sourceKind: "model_experience",
    value: expReversed,
    normalizedValue: expReversed,
    valuePreview: "Product designer at Harbor Systems (2024-06 to 2023-01)",
    evidenceText: "Product designer at Harbor Systems 2024-06 to 2023-01",
    sourceBlockIds: ["block_exp_reversed"],
    confidence: 0.85,
    notes: [],
    alternatives: [],
    resolution: "auto_applied",
    createdAt: NOW,
    resolvedAt: NOW,
  });
  const ambiguousCandidate = ResumeImportFieldCandidateSchema.parse({
    id: "cand_lane_exp_ambiguous",
    runId: LANE_TIMELINE_REPAIR.runId,
    target: {
      section: "experience",
      key: "record",
      recordId: expAmbiguous.id,
    },
    label: "Visual designer at Studio Nova",
    sourceKind: "model_experience",
    value: expAmbiguous,
    normalizedValue: expAmbiguous,
    valuePreview: "Visual designer at Studio Nova (03/04/2020 to 05/06/2021)",
    evidenceText: "Visual designer at Studio Nova 03/04/2020 to 05/06/2021",
    sourceBlockIds: ["block_exp_ambiguous"],
    confidence: 0.72,
    notes: [],
    alternatives: [],
    resolution: "auto_applied",
    createdAt: NOW,
    resolvedAt: NOW,
  });
  const reversedProposal = ResumeTimelineRepairProposalSchema.parse({
    id: LANE_TIMELINE_REPAIR.reversedProposalId,
    runId: LANE_TIMELINE_REPAIR.runId,
    issueKind: "reversed_dates",
    status: "pending",
    certainty: "deterministic_normalization",
    title: "Review reversed dates for Product designer",
    explanation:
      "The extracted start date is later than the extracted end date. Swapping the two cited values is reversible and introduces no new date.",
    affectedExperienceIds: [expReversed.id],
    beforeExperiences: [expReversed],
    proposedExperiences: [
      CandidateExperienceSchema.parse({
        ...expReversed,
        startDate: "2023-01",
        endDate: "2024-06",
      }),
    ],
    evidence: [
      {
        candidateId: reversedCandidate.id,
        sourceBlockIds: ["block_exp_reversed"],
        excerpt: "Product designer at Harbor Systems 2024-06 to 2023-01",
      },
    ],
    createdAt: NOW,
    resolvedAt: null,
    actionHistory: [],
  });
  const ambiguousProposal = ResumeTimelineRepairProposalSchema.parse({
    id: LANE_TIMELINE_REPAIR.ambiguousProposalId,
    runId: LANE_TIMELINE_REPAIR.runId,
    issueKind: "ambiguous_dates",
    status: "pending",
    certainty: "review_only",
    title: "Review ambiguous dates for Visual designer",
    explanation:
      "At least one extracted date has more than one plausible interpretation. The proposal preserves the source value instead of choosing a date format.",
    affectedExperienceIds: [expAmbiguous.id],
    beforeExperiences: [expAmbiguous],
    proposedExperiences: [expAmbiguous],
    evidence: [
      {
        candidateId: ambiguousCandidate.id,
        sourceBlockIds: ["block_exp_ambiguous"],
        excerpt: "Visual designer at Studio Nova 03/04/2020 to 05/06/2021",
      },
    ],
    createdAt: NOW,
    resolvedAt: null,
    actionHistory: [],
  });
  const run = ResumeImportRunSchema.parse({
    id: LANE_TIMELINE_REPAIR.runId,
    sourceResumeId: profile.baseResume.id,
    sourceResumeFileName: profile.baseResume.fileName,
    trigger: "import",
    status: "applied",
    startedAt: NOW,
    completedAt: NOW,
    primaryParserKind: "plain_text",
    parserKinds: ["plain_text"],
    warnings: [],
    errorMessage: null,
    candidateCounts: {
      total: 2,
      autoApplied: 2,
      needsReview: 0,
      rejected: 0,
      abstained: 0,
    },
    timelineRepairProposals: [reversedProposal, ambiguousProposal],
  });
  await repository.finalizeResumeImportRun({
    profile: {
      ...profile,
      experiences: [expCurrent, expReversed, expAmbiguous],
      baseResume: {
        ...profile.baseResume,
        textContent: [
          "Riley Okafor",
          "Product designer",
          "Figma, prototyping, design systems",
          "Lead designer at Example Freight 2024-07 to Present",
          "Product designer at Harbor Systems 2023-01 to 2024-06",
          "Visual designer at Studio Nova 03/04/2020 to 05/06/2021",
        ].join("\n"),
      },
    },
    searchPreferences,
    run,
    documentBundles: [],
    fieldCandidates: [reversedCandidate, ambiguousCandidate],
  });
}

/** Synthetic postings; companies and people are invented. */
export const LANE_JOBS: readonly SavedJob[] = [
  lanePosting(
    "job_lane_1",
    "Senior Product Designer",
    "Northwind Labs",
    92,
    "Remote",
  ),
  lanePosting(
    "job_lane_2",
    "Staff Product Designer",
    "Bluebird Health",
    88,
    "Berlin, Germany",
  ),
  lanePosting(
    "job_lane_3",
    "Design Systems Lead",
    "Quartz Freight",
    84,
    "Remote",
  ),
  lanePosting("job_lane_4", "UX Designer", "Harbor Mutual", 71, "London, UK"),
  lanePosting(
    "job_lane_5",
    "Product Design Manager",
    "Cinder Robotics",
    66,
    "Remote",
  ),
];

function lanePosting(
  id: string,
  title: string,
  company: string,
  score: number,
  location: string,
): SavedJob {
  return SavedJobSchema.parse({
    id,
    source: "target_site",
    sourceJobId: `${id}_source`,
    discoveryMethod: "catalog_seed",
    canonicalUrl: `http://127.0.0.1:47950/jobs/${id}`,
    applicationUrl: `http://127.0.0.1:47950/jobs/${id}/apply`,
    title,
    company,
    location,
    workMode: location === "Remote" ? ["remote"] : ["hybrid"],
    applyPath: "easy_apply",
    easyApplyEligible: true,
    postedAt: NOW,
    postedAtText: null,
    discoveredAt: NOW,
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    lastVerifiedActiveAt: NOW,
    salaryText: null,
    summary: `${title} at ${company}.`,
    description: `${company} is hiring a ${title} to lead product design work across web and mobile.`,
    keySkills: ["Figma", "Design systems", "User research"],
    responsibilities: [],
    minimumQualifications: [],
    preferredQualifications: [],
    seniority: null,
    employmentType: null,
    department: null,
    team: null,
    employerWebsiteUrl: null,
    employerDomain: null,
    atsProvider: null,
    screeningHints: {
      sponsorshipText: null,
      requiresSecurityClearance: null,
      relocationText: null,
      travelText: null,
      remoteGeographies: [],
    },
    keywordSignals: [],
    benefits: [],
    status: "discovered",
    matchAssessment: { score, reasons: ["Design systems overlap"], gaps: [] },
    provenance: [],
  });
}

/** Saves the lane's synthetic person, goals and settings. */
async function seedLaneProfile(repository: JobFinderRepository) {
  const fresh = createFreshStartCandidateProfile();
  await repository.saveProfileAndSearchPreferences(
    {
      ...fresh,
      id: "candidate_lane",
      firstName: "Riley",
      lastName: "Okafor",
      fullName: "Riley Okafor",
      headline: "Product designer",
      summary: "Designs calm tools for busy operations teams.",
      currentLocation: "Lisbon, Portugal",
      yearsExperience: 8,
      email: "riley.okafor@example.test",
      skills: ["Figma", "Prototyping"],
      // An existing workspace can have completed setup before work eligibility
      // was asked. Keep that case distinct from a fresh setup in progress.
      baseResume: {
        ...fresh.baseResume,
        id: "resume_lane",
        fileName: "riley-okafor.txt",
        uploadedAt: NOW,
        storagePath: "/tmp/nestor-assistant-lane/riley-okafor.txt",
        textContent:
          "Riley Okafor\nProduct designer\nFigma, prototyping, design systems\nLead designer at Example Freight 2020-2026",
        textUpdatedAt: NOW,
        extractionStatus: "ready",
        lastAnalyzedAt: NOW,
      },
    },
    JobSearchPreferencesSchema.parse({
      targetRoles: ["Product Designer"],
      jobFamilies: [],
      locations: ["Remote"],
      excludedLocations: [],
      workModes: ["remote"],
      seniorityLevels: [],
      minimumSalaryUsd: null,
      targetSalaryUsd: null,
      salaryCurrency: "USD",
      targetIndustries: [],
      targetCompanyStages: [],
      employmentTypes: [],
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
      companyBlacklist: [],
      companyWhitelist: [],
    }),
  );
  await repository.saveProfileSetupState(
    ProfileSetupStateSchema.parse({
      status: "completed",
      currentStep: "ready_check",
      completedAt: NOW,
      reviewItems: [],
      lastResumedAt: null,
    }),
  );
  await repository.saveSettings(
    JobFinderSettingsSchema.parse({
      resumeTemplateId: "classic_ats",
      resumeFormat: "pdf",
      fontPreset: "inter_requisite",
      appearanceTheme: "system",
      humanReviewRequired: true,
      allowAutoSubmitOverride: false,
    }),
  );
}

type DocumentManager = ProfileServiceOptions["documentManager"];

function laneDocumentManager(): DocumentManager {
  const unavailable = () =>
    Promise.reject(new Error("Rendering is not part of the assistant lane."));
  return {
    listResumeTemplates: () => [],
    renderResumePreview: unavailable,
    renderResumeArtifact: unavailable,
  };
}

/** The lane jobs in an in-memory job store, scored, so job commands run on them. */
function laneJobStore(): { store: JobStore; ids: Map<string, number> } {
  const store = openJobStore(":memory:");
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: LANE_JOBS.map((job) => ({
      title: job.title,
      company: job.company,
      location: job.location,
      workModes: job.workMode,
      url: job.canonicalUrl,
      applyUrl: job.applicationUrl,
      sourceId: "lane",
      sourceLabel: "Lane board",
      sourceJobId: job.sourceJobId,
      postedAt: job.postedAt,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: job.summary,
      description: job.description,
      // This offline lane supplies the complete synthetic posting body.
      facts: { fullListingRead: true },
    })),
  });
  store.setFit(
    LANE_JOBS.map((job, index) => ({
      id: added[index]!,
      score: job.matchAssessment.score,
      summary: job.summary ?? "",
      reasons: [],
      gaps: [],
    })),
  );
  return {
    store,
    ids: new Map(LANE_JOBS.map((job, index) => [job.id, added[index]!])),
  };
}

/**
 * Seeds `waiting_browser_step` the way Apply leaves a paused run: each
 * application is claimed, its work saved, then its browser step requested
 * with Apply's own `site_access` key. Returns the applications whose page
 * the person has already cleared.
 */
function seedWaitingBrowserSteps(
  store: JobStore,
  ids: Map<string, number>,
  targetPage: LanePageAfterCheck,
): Map<number, LanePageAfterCheck> {
  const applications = createApplicationStore(store);
  const job = (laneJobId: string) =>
    LANE_JOBS.find((entry) => entry.id === laneJobId)!;
  // Bluebird first, so Northwind's application id is not its job id.
  const order = ["job_lane_2", "job_lane_1", "job_lane_3"];
  approveOriginalResumesForTests(
    store,
    order.map((laneJobId) => ids.get(laneJobId)!),
  );
  const rows = new Map<string, { id: number; attempt: number }>();
  for (const laneJobId of order) {
    const jobId = ids.get(laneJobId)!;
    applications.applyJobs(
      { selection: { ids: [jobId] } },
      "confirm_before_submit",
    );
    const row = applications.claimNext();
    if (row?.jobId !== jobId)
      throw new Error(`Could not claim the ${laneJobId} application.`);
    const posting = job(laneJobId);
    applications.saveWork(row.id, {
      attempt: row.attempt,
      resumeArtifact: ApplicationResumeArtifactSchema.parse({
        id: `lane_resume_artifact_${laneJobId}`,
        jobId: String(jobId),
        source: "original_upload",
        fileName: "riley-okafor.txt",
        filePath: "/tmp/nestor-assistant-lane/riley-okafor.txt",
        approvedAt: NOW,
      }),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: `${posting.company} application paused on a browser step.`,
        detail: "Synthetic paused application; no site contacted.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "lane_profile",
    });
    rows.set(laneJobId, row);
  }
  // Bluebird's step opens first, so "the first waiting step" is not Northwind's.
  for (const step of [
    LANE_WAITING_STEP.decoys[0],
    LANE_WAITING_STEP.decoys[1],
    LANE_WAITING_STEP.target,
  ]) {
    const row = rows.get(step.laneJobId)!;
    const pageUrl = job(step.laneJobId).applicationUrl!;
    const requested = applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      kind: step.kind,
      key: "site_access",
      scope: { siteOrigin: new URL(pageUrl).origin },
      prompt: step.prompt,
      input: "text",
      options: [],
      ...(step.kind === "captcha" ? { pageUrl } : {}),
    });
    if (requested.status !== "needs_you")
      throw new Error(`Could not open the ${step.laneJobId} browser step.`);
  }
  return new Map([
    [rows.get(LANE_WAITING_STEP.target.laneJobId)!.id, targetPage],
  ]);
}

// The mailbox has one invitation. Keep its identity stable across checks so
// the real tracker can deduplicate it and record the change with Undo.
function syntheticReplyCheck(
  tracker: ReturnType<typeof createTrackerStore>,
  jobId: number,
) {
  const receivedAt = new Date().toISOString();
  const invite = ReplyCheckFindingSchema.parse({
    jobId,
    outcome: "interview",
    title: "Product design interview invitation",
    receivedAt,
    messageRef: { messageDate: receivedAt, subjectKey: "Design interview" },
  });
  return ({ jobIds }: CheckRepliesInput) => {
    const startedAt = new Date().toISOString();
    const eligible = tracker.eligibleApplicationsForReplyCheck(jobIds);
    const applied = tracker.applyReplyFindings({
      findings: eligible.some((row) => row.jobId === jobId) ? [invite] : [],
    });
    const state = tracker.saveReplyCheckStatus({
      status: "completed",
      startedAt,
      finishedAt: new Date().toISOString(),
      checkedApplications: eligible.length,
      updatedApplications: applied.updatedApplications,
      addedEvents: applied.addedEvents,
      updatedEvents: applied.updatedEvents,
      ambiguousCount: 0,
      undoId: applied.undoId,
      availability: "available",
      summary: applied.updatedApplications
        ? "Updated 1 application."
        : "No new employer replies found.",
      error: null,
    });
    return Promise.resolve({ ...state, ...applied, ambiguous: [] });
  };
}

function seedEmployerAnswers(store: JobStore, ids: Map<string, number>) {
  const applications = createApplicationStore(store);
  // The same question at two employers. The first task belongs to Bluebird.
  const jobIds = [ids.get("job_lane_2")!, ids.get("job_lane_1")!];
  approveOriginalResumesForTests(store, jobIds);
  applications.applyJobs({ selection: { ids: jobIds } });
  const rows = jobIds.map(() => applications.claimNext()!);
  for (const jobId of jobIds) {
    const row = rows.find((entry) => entry.jobId === jobId)!;
    const asked = applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "prior_employment",
      kind: "question",
      key: "prior_employment",
      scope: { siteOrigin: new URL(store.getJob(jobId)!.url).origin },
      prompt: "Have you previously worked at this company?",
      input: "boolean",
      options: ["Yes", "No"],
      answerScope: "employer",
    });
    if (asked.status !== "needs_you") throw new Error(asked.status);
    applications.needsYou.answerGroup({
      taskIds: [asked.task.id],
      applicationIds: [row.id],
      answerScope: "employer",
      answer: "Yes",
    });
  }
}

/**
 * Bluebird and Quartz shortlisted, Northwind sent through Apply so it sits in
 * Applications as applied; the rest are found.
 */
function seedNavigationWorkspace(store: JobStore, ids: Map<string, number>) {
  store.setStage(
    [ids.get("job_lane_2")!, ids.get("job_lane_3")!],
    "shortlisted",
  );
  const sent = ids.get("job_lane_1")!;
  approveOriginalResumesForTests(store, [sent]);
  createApplicationStore(store).applyJobs(
    { selection: { ids: [sent] } },
    "confirm_before_submit",
  );
  const at = Date.parse(NOW);
  store
    .sql(
      "UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ? WHERE job_id = ?",
    )
    .run(at, at, sent);
  store.setStage([sent], "applied");
}

/**
 * What the renderer acknowledges after an open_in_app request: the route is
 * displayed, unless the person has unsaved Profile typing and the route
 * leaves Profile, where the app's leave dialog holds the page.
 */
function laneDisplay(
  route: string,
  showing: AssistantContextReference | null,
): AssistantNavigationDisplay {
  const next = new URL(route, "https://nestor.local");
  const leavesUnsavedProfile =
    showing?.editor?.editor === "profile" &&
    showing.editor.dirtyFields.length > 0 &&
    next.pathname !== "/job-finder/profile";
  if (leavesUnsavedProfile)
    return {
      displayedRoute: showing.route,
      section: null,
      overlay: "dialog",
      status: "blocked",
      reason: "The requested page has not been displayed.",
    };
  return {
    displayedRoute: route,
    section:
      next.pathname === "/job-finder/settings"
        ? next.hash.slice(1) || null
        : next.searchParams.get("section"),
    overlay: "none",
    status: "displayed",
    reason: null,
  };
}

interface LaneSourceFixture {
  checkOutcome: "healthy" | "failed" | "transient_outage" | "transient_timeout";
  staleReason?: string;
  probe: (rawUrl: string, canonicalUrl: string) => ProbeEvidence;
}

function healthySourceProbe(
  rawUrl: string,
  canonicalUrl: string,
  boardName: string,
): ProbeEvidence {
  const base = canonicalUrl.replace(/\/+$/u, "");
  return {
    url: rawUrl,
    canonicalUrl,
    evidence: "page",
    reachable: true,
    statusCode: 200,
    detectedProvider: null,
    sampleJobCount: 2,
    sampleJobs: [
      {
        title: "Senior Product Designer",
        company: `${boardName} Co`,
        location: "Remote",
        url: `${base}/senior-product-designer`,
        postedAt: NOW,
        description: `Lead product design initiatives at ${boardName} Co.`,
      },
      {
        title: "Design Systems Designer",
        company: `${boardName} Co`,
        location: "Remote",
        url: `${base}/design-systems-designer`,
        postedAt: NOW,
        description: `Maintain shared UI patterns at ${boardName} Co.`,
      },
    ],
    sampleTitles: ["Senior Product Designer", "Design Systems Designer"],
    sampleLocations: ["Remote"],
    antiBotDetected: false,
    antiBotReason: null,
    error: null,
  };
}

function failedSourceProbe(
  rawUrl: string,
  canonicalUrl: string,
  statusCode: number | null,
  error: string,
): ProbeEvidence {
  return {
    url: rawUrl,
    canonicalUrl,
    evidence: "page",
    reachable: false,
    statusCode,
    detectedProvider: null,
    sampleJobCount: null,
    sampleJobs: [],
    sampleTitles: [],
    sampleLocations: [],
    antiBotDetected: false,
    antiBotReason: null,
    error,
  };
}

const LANE_SOURCE_FIXTURES = new Map<string, LaneSourceFixture>([
  [
    siteComparisonKey(LANE_SOURCE_URLS.healthy),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Synthetic"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.broken),
    {
      checkOutcome: "failed",
      staleReason: "HTTP 404 Not Found: careers page no longer exists.",
      probe: (rawUrl, canonicalUrl) =>
        failedSourceProbe(rawUrl, canonicalUrl, 404, "HTTP 404"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.transientOutage),
    {
      checkOutcome: "transient_outage",
      probe: (rawUrl, canonicalUrl) =>
        failedSourceProbe(rawUrl, canonicalUrl, 503, "HTTP 503"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.transientTimeout),
    {
      checkOutcome: "transient_timeout",
      probe: (rawUrl, canonicalUrl) =>
        failedSourceProbe(
          rawUrl,
          canonicalUrl,
          null,
          "Timed out waiting for a response.",
        ),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.finished),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Finished"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.partialFirst),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Partial One"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.partialSecond),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Partial Two"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.completedFirst),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Completed One"),
    },
  ],
  [
    siteComparisonKey(LANE_SOURCE_URLS.completedSecond),
    {
      checkOutcome: "healthy",
      probe: (rawUrl, canonicalUrl) =>
        healthySourceProbe(rawUrl, canonicalUrl, "Completed Two"),
    },
  ],
]);

function offlineProbeUrl(input: {
  rawUrl: string;
  canonicalUrl: string;
  signal?: AbortSignal | undefined;
}): Promise<ProbeEvidence> {
  input.signal?.throwIfAborted();
  const fixture = LANE_SOURCE_FIXTURES.get(
    siteComparisonKey(input.canonicalUrl),
  );
  if (fixture) {
    return Promise.resolve(fixture.probe(input.rawUrl, input.canonicalUrl));
  }
  return Promise.resolve(
    failedSourceProbe(
      input.rawUrl,
      input.canonicalUrl,
      null,
      "Offline synthetic eval fixture: external network reads are disabled.",
    ),
  );
}

function seedLaneSearchState(
  store: JobStore,
  rows: readonly {
    site: JobSite;
    state: "done" | "partial";
    cards: number;
    related: number;
    unrelated: number;
    found: number;
    added: number;
    message: string;
  }[],
) {
  const settings = JobSearchSettingsSchema.parse({
    depth: "quick",
    picky: "balanced",
    postedWithin: "any",
    sites: { all: true, except: [] },
    note: "",
  });
  const search = store.searches.start(settings, rows.length);
  const found = rows.reduce((sum, row) => sum + row.found, 0);
  const added = rows.reduce((sum, row) => sum + row.added, 0);
  store.searches.count(search.id, {
    sourcesDone: rows.length,
    found,
    added,
  });
  store.searches.finish(search.id, "done");
  const searchSources = createSearchSourcesStore(store);
  for (const row of rows) {
    searchSources.put(search.id, {
      sourceId: String(row.site.id),
      label: row.site.label,
      url: row.site.url,
      state: row.state,
      lane: "http",
      phase: null,
      cards: row.cards,
      related: row.related,
      unrelated: row.unrelated,
      seen: 0,
      failedReads: 0,
      found: row.found,
      added: row.added,
      merged: 0,
      hidden: 0,
      message: row.message,
    });
  }
}

function recordingPorts(
  recorder: AssistantLaneRecorder,
  store: JobStore,
  needsYou: RunNeedsYouCommand,
  repository: JobFinderRepository,
  resumes: ResumeService,
  assetLibrary: LaneAssetLibrary,
  replyJobId?: number,
): AssistantHostPorts {
  const sites = createJobSitesStore(store);
  const searchSources = createSearchSourcesStore(store);
  let sourceRevision = 0;
  const persistCompletedPass = (
    settings: JobSearchSettings,
    selected: readonly JobSite[],
    message: string,
  ) => {
    const record = store.searches.start(settings, selected.length);
    store.searches.count(record.id, { sourcesDone: selected.length });
    store.searches.finish(record.id, "done");
    for (const site of selected) {
      searchSources.put(record.id, {
        sourceId: String(site.id),
        label: site.label,
        url: site.url,
        state: "done",
        lane: "http",
        phase: null,
        cards: 0,
        related: 0,
        unrelated: 0,
        seen: 0,
        failedReads: 0,
        found: 0,
        added: 0,
        merged: 0,
        hidden: 0,
        message,
      });
    }
    sourceRevision += 1;
  };
  const search = {
    start: (settings: JobSearchSettings) => {
      const selected = sites
        .list({ filter: "enabled" })
        .rows.filter((site) =>
          "ids" in settings.sites
            ? settings.sites.ids.includes(site.id)
            : !settings.sites.except.includes(site.id),
        );
      if (!selected.length)
        return Promise.reject(
          new Error("Add or enable a job source before searching."),
        );
      recorder.searches.push(JSON.stringify(settings));
      persistCompletedPass(settings, selected, "Synthetic search completed.");
      return Promise.resolve();
    },
    stop: () => {},
    retrySource: () => Promise.resolve(),
    keepReading: (id?: number) => {
      const latest = store.searches.latest();
      const ids =
        id !== undefined
          ? [String(id)]
          : latest
            ? searchSources.unfinishedIds(latest.id)
            : [];
      const targets = ids.flatMap((sourceId) => {
        const site = sites.get(Number(sourceId));
        return site ? [site] : [];
      });
      if (targets.length === 0)
        return Promise.reject(
          new Error(
            id !== undefined
              ? "This site is no longer in your list."
              : "No site from the last search has more to read.",
          ),
        );
      recorder.keepReadings.push({
        requestedId: id ?? null,
        siteIds: targets.map((site) => site.id),
        searchId: latest?.id ?? null,
      });
      const baseSettings =
        latest?.settings ??
        JobSearchSettingsSchema.parse({
          depth: "thorough",
          picky: "balanced",
          postedWithin: "any",
          sites: { ids: targets.map((site) => site.id) },
          note: "",
        });
      persistCompletedPass(
        {
          ...baseSettings,
          depth: "thorough",
          sites: { ids: targets.map((site) => site.id) },
        },
        targets,
        "Continued reading remaining listings.",
      );
      return Promise.resolve();
    },
    scoreUnscored: () => Promise.resolve(0),
    status: () => ({
      ...readPersistedJobSearchStatus(store),
      sourceRevision,
    }),
  };
  const executeJob = createJobCommandRunner({
    store,
    search: () => Promise.resolve(search),
    currentSearch: () => search,
  });
  // Record the actual rows returned, including reads through compound tools
  // such as read_job_locations. A tool name cannot establish which jobs it read.
  const runJobCommand: typeof executeJob = async (name, input) => {
    if (name === "preview_source_lead") {
      const { url } = input as { url: string };
      recorder.probes.push(url);
      const [probe] = await probeJobSources({
        urls: [url],
        existingSiteUrls: [],
        probeUrl: offlineProbeUrl,
      });
      return {
        checkedAt: NOW,
        evidence: probe?.evidence ?? null,
        warning: probe?.error ?? null,
        count: probe?.sampleJobCount ?? null,
        openings: (probe?.sampleJobs ?? []).map((job) => ({
          title: job.title,
          location: job.location,
          url: job.url,
          postedAt: job.postedAt ?? null,
          savedJobId: null,
        })),
      } as never;
    }
    if (name === "save_source_openings") {
      const { url, openingUrls } = input as {
        url: string;
        openingUrls: string[];
      };
      recorder.probes.push(url);
      const [probe] = await probeJobSources({
        urls: [url],
        existingSiteUrls: [],
        probeUrl: offlineProbeUrl,
      });
      if (!probe?.reachable) {
        return {
          saved: [],
          missing: [],
          failed: openingUrls.map((openingUrl) => ({
            url: openingUrl,
            reason: probe?.error ?? "Could not read the job site.",
          })),
        } as never;
      }
      return {
        saved: [],
        missing: openingUrls,
      } as never;
    }
    const result = await executeJob(name, input);
    if (name === "get_job" && result && typeof result === "object" &&
        "id" in result && typeof result.id === "number")
      recorder.jobReads.push(result.id);
    return result;
  };
  const runResumeCommand = createResumeCommandRunner(
    () => Promise.resolve(resumes),
    () => Promise.resolve(createResumeCommandReads(store, () => [])),
    // The app's Save dialog, answered with a synthetic location. Nothing is
    // rendered or written; the lane records which job was exported.
    (service, jobId) => {
      const { job } = service.get(jobId);
      recorder.pdfExports.push(jobId);
      return Promise.resolve({
        outputPath: `/synthetic/Downloads/Resume - ${job.title} - ${job.company}.pdf`,
      });
    },
  );
  const tracker = createTrackerStore(store);
  const applications = createApplicationStore(store);
  const runTrackerCommand = createTrackerCommandRunner(
    store,
    replyJobId
      ? { checkReplies: syntheticReplyCheck(tracker, replyJobId) }
      : undefined,
  );
  const patches = profilePatchReceipts(runJobCommand);
  const applicationDetails = (
    id: number,
  ): ApplicationCommandOutputs["get_application_details"] => {
    const application = applications.getApplication(id);
    if (!application) return null;
    const work = applications.getWork(id);
    return {
      application,
      summary: work?.execution.summary ?? null,
      detail: work?.execution.detail ?? null,
      resumeFileName: applications.getResumeArtifact(id)?.fileName ?? null,
      reviewCard: work?.reviewCard ?? null,
      receipt: applications.getSubmissionReceipt(id),
    };
  };
  return {
    savePageJobs: (input) => Promise.resolve(savePageJobs(store, input)),
    batchManageJobSources: (input) => {
      const result = sites.batchManage(input);
      return Promise.resolve({ ...result, ...sites.takeUndo() });
    },
    probeJobSources: (input) => {
      recorder.probes.push(...input.urls);
      return probeJobSources({
        ...input,
        probeUrl: offlineProbeUrl,
      });
    },
    resolveReadyJobs: (selection) =>
      Promise.resolve(applications.selectedJobIds(selection)),
    // Routed as the desktop's runAssistantReadCommand: each catalog to its
    // own runner, so host reads (focused application rows, Needs you steps,
    // Apply work) resolve here as they do in the app.
    readCommand: async (name, input) => {
      if (name === "list_applications")
        return tracker.list(input as never) as never;
      if (Object.hasOwn(JOB_COMMANDS, name))
        return (await runJobCommand(name as JobCommandName, input)) as never;
      if (Object.hasOwn(RESUME_COMMANDS, name))
        return (await runResumeCommand(
          name as ResumeCommandName,
          input as never,
        )) as never;
      if (name === "list_application_work")
        return applications.listApplications(input as never) as never;
      if (name === "applications_for_jobs")
        return applications.forJobs(
          (input as { jobIds: number[] }).jobIds,
        ) as never;
      if (name === "get_application_details")
        return applicationDetails((input as { id: number }).id) as never;
      if (Object.hasOwn(APPLICATION_COMMANDS, name))
        throw new Error(`${name} is not a read in this eval world.`);
      if (Object.hasOwn(NEEDS_YOU_COMMANDS, name))
        return (await needsYou(
          name as NeedsYouCommandName,
          input as never,
        )) as never;
      return (await runTrackerCommand(
        name as TrackerCommandName,
        input as never,
      )) as never;
    },
    async readPersonalState() {
      const [
        profile,
        searchPreferences,
        settings,
        profileSetupState,
        activityControl,
        latestResumeImportRun,
      ] = await Promise.all([
        repository.getProfile(),
        repository.getSearchPreferences(),
        repository.getSettings(),
        repository.getProfileSetupState(),
        repository.getActivityControl(),
        repository.getLatestResumeImportRun(),
      ]);
      const [latestResumeImportReviewCandidates, latestResumeImportBundles] =
        latestResumeImportRun
          ? await Promise.all([
              repository.listResumeImportFieldCandidates({
                runId: latestResumeImportRun.id,
              }),
              repository.listResumeImportDocumentBundles({
                runId: latestResumeImportRun.id,
              }),
            ])
          : [[], []];
      return {
        profile,
        searchPreferences,
        settings,
        profileSetupState,
        activityControl,
        latestResumeImportRun,
        latestResumeImportReviewCandidates:
          latestResumeImportReviewCandidates.filter(
            (candidate) => candidate.resolution === "needs_review",
          ),
        latestResumeImportBundle: latestResumeImportBundles[0] ?? null,
        enabledSiteCount: sites.list({ filter: "enabled" }).enabledTotal,
        resumeImportActive: false,
        availableResumeTemplates: [],
        generatedAt: NOW,
      };
    },
    commands: [
      ...assistantCommandTools<
        typeof ASSISTANT_JOB_COMMANDS,
        JobCommandOutputs
      >(ASSISTANT_JOB_COMMANDS, runJobCommand, {
        beforeRun: guardProfileCommand,
        before: patches.before,
        group: (name) =>
          name === "get_settings" || name === "patch_settings"
            ? "settings"
            : name in PROFILE_COMMANDS
              ? "profile"
              : "jobs",
        replaces: {
          list_jobs: ["query_jobs", "show_jobs", "compare_jobs"],
          move_jobs: [
            "shortlist_jobs",
            "shortlist_result_set",
            "remove_from_shortlist",
            "dismiss_jobs",
            "restore_jobs",
          ],
          start_search: ["search_for_jobs"],
          stop_search: ["cancel_search"],
        },
        results: {
          ...patches.results,
          stage_counts: (counts) => ({
            summary: "Current job counts.",
            data: assistantJobCounts(counts),
          }),
          count_jobs: (_value, input) => ({
            summary: "Matching jobs.",
            data: { total: countAssistantJobs(store, input) },
          }),
          list_jobs: async (_page, input, { session }) => {
            const { page, label, summary, data } = assistantJobListResult(
              store,
              input,
            );
            recorder.jobReads.push(...page.rows.map((job) => job.id));
            await session.createResultSet({
              kind: "jobs",
              label,
              itemIds: page.rows.map((job) => String(job.id)),
              source: "tool_query",
            });
            return { summary, data };
          },
        },
      }),
      ...assistantCommandTools<ResumeCommands, ResumeCommandOutputs>(
        ASSISTANT_RESUME_COMMANDS,
        runResumeCommand,
        {
          group: "resume",
          replaces: {
            get_resume: ["read_resume"],
            save_resume: [
              "edit_resume",
              "revise_resume",
              "set_resume_template",
            ],
            rewrite_resume: ["generate_resumes"],
            approve_resume: ["action_approve_resumes"],
          },
          results: {
            get_resume: (value, input, context) => {
              if (value.resume)
                recorder.resumeReads.push({
                  jobId: value.job.id,
                  level: value.resume.level,
                  state: value.resume.state,
                  hasDraft: Boolean(value.resume.draft),
                });
              return resumeReadResult(value, input, context);
            },
            export_resume_pdf: (value, input) =>
              resumeExportResult(
                value,
                async () =>
                  (await runResumeCommand("get_resume", { jobId: input.jobId }))
                    .job,
              ),
            list_shortlisted: async (_page, input, { session }) => {
              const { page, label, summary, data } = assistantJobListResult(
                store,
                input,
              );
              await session.createResultSet({
                kind: "jobs",
                label,
                itemIds: page.rows.map((job) => String(job.id)),
                source: "tool_query",
              });
              return { summary, data };
            },
          },
        },
      ),
      ...assistantCommandTools<typeof TRACKER_COMMANDS, TrackerCommandOutputs>(
        TRACKER_COMMANDS,
        runTrackerCommand,
        { group: "tracking", results: trackerReadReceipts },
      ),
      ...assistantCommandTools<
        Pick<typeof APPLICATION_COMMANDS, "list_application_work">,
        Pick<ApplicationCommandOutputs, "list_application_work">
      >(
        { list_application_work: APPLICATION_COMMANDS.list_application_work },
        (_name, input) => applications.listApplications(input),
        { group: "applications" },
      ),
      ...assistantCommandTools<
        Pick<typeof APPLICATION_COMMANDS, "applications_for_jobs">,
        Pick<ApplicationCommandOutputs, "applications_for_jobs">
      >(
        { applications_for_jobs: APPLICATION_COMMANDS.applications_for_jobs },
        (_name, input) => applications.forJobs(input.jobIds),
        { group: "applications" },
      ),
      ...assistantCommandTools<
        Pick<typeof APPLICATION_COMMANDS, "get_application_details">,
        Pick<ApplicationCommandOutputs, "get_application_details">
      >(
        {
          get_application_details: APPLICATION_COMMANDS.get_application_details,
        },
        (_name, { id }) => applicationDetails(id),
        { group: "applications" },
      ),
      ...needsYouCommandTools(needsYou),
      ...assistantCommandTools<
        Pick<typeof APPLICATION_COMMANDS, "send_application">,
        Pick<ApplicationCommandOutputs, "send_application">
      >(
        { send_application: APPLICATION_COMMANDS.send_application },
        (_name, { id }) => {
          const row = applications.getApplication(id)!;
          if (!applications.beginSubmission(id, row.attempt)) return false;
          // A recording fake, never a browser send or employer receipt.
          const at = new Date().toISOString();
          const recorded = applications.recordSubmission(
            id,
            row.attempt,
            SubmissionOutcomeRecordSchema.parse({
              id: `lane_receipt_${id}`,
              preflightId: "lane_preflight",
              idempotencyKey: `lane_send_${id}`,
              authorityEnvelopeId: "lane_permission",
              authorityRevision: 1,
              jobId: String(row.jobId),
              applicationRecordId: `application_${id}`,
              runId: `application_run_${id}`,
              resultId: `application_${id}_attempt_${row.attempt}`,
              outcome: "submitted",
              attemptedAt: at,
              verifiedAt: at,
              evidence: [
                {
                  id: "lane_confirmation",
                  kind: "employer_site_state",
                  observedAt: at,
                  destination: {
                    origin: "http://127.0.0.1:47950",
                    safePath: "/thanks",
                  },
                  artifactRefId: null,
                  summary: "Synthetic eval confirmation; no site contacted.",
                },
              ],
              retry: { eligible: false, blockReason: "submission_confirmed" },
            }),
          );
          if (recorded) recorder.sends.push([String(row.jobId)]);
          return recorded;
        },
        {
          group: "applications",
          before: {
            send_application: async ({ id }, { session }) => {
              const row = applications.getApplication(id);
              if (!row)
                throw new AssistantToolError(
                  "not_found",
                  "That application no longer exists.",
                );
              if ((await repository.getActivityControl()).paused)
                throw new AssistantToolError(
                  "refused",
                  "Background work is paused.",
                );
              const currentMode = (await repository.getSettings())
                .applicationAutomationMode;
              const [decision] = decideUnderGrants({
                grants: await session.grants.list(),
                jobIds: [String(row.jobId)],
                action: "send",
                savedMode:
                  row.mode === "autonomous_submit" &&
                  currentMode === "autonomous_submit"
                    ? "autonomous_submit"
                    : "confirm_before_submit",
              });
              if (!decision?.allowed)
                throw new AssistantToolError(
                  "refused",
                  decision?.reason ?? "Record a send instruction first.",
                );
            },
          },
          results: {
            send_application: (sent) => ({
              summary: sent
                ? "The synthetic eval recorded the send; no site was contacted."
                : "Nothing was sent.",
              data: sent,
            }),
          },
        },
      ),
    ],
    executeAction: async (actionId, input) => {
      if (actionId === "get-home-summary")
        return createHomeStore(store).summary(
          HomeSummaryInputSchema.parse(input),
        );
      if (actionId === "get-activity")
        return createActivityStore(store).feed();
      if (actionId === "browser-list-import-sources")
        return {
          sources: [
            {
              browser: "chrome",
              browserLabel: "Google Chrome",
              profileLabel: "Person 1",
              supported: false,
              note: "This browser protects its sign-ins on Windows so other apps cannot read them. Sign in here directly instead.",
            },
            {
              browser: "firefox",
              browserLabel: "Firefox",
              profileLabel: "default-release",
              supported: true,
              note: null,
            },
          ],
          note: null,
        } satisfies BrowserSignInSources;
      if (actionId === "browser-import-signins") {
        recorder.signInImports.push(
          ImportBrowserSignInsInputSchema.parse(input),
        );
        return {
          status: "imported",
          cookieCount: 12,
          siteCount: 3,
          message:
            "Copied 12 cookies for 3 sites from Firefox. Sites that use them may keep you signed in. If one asks you to sign in, sign in here once.",
        };
      }
      if (actionId === "candidate-assets:list")
        return assetLibrary.list(input, (await repository.getProfile()).baseResume);
      if (actionId === "candidate-assets:delete")
        return assetLibrary.softDelete(input);
      if (actionId === "candidate-assets:restore")
        return assetLibrary.restore(input);
      if (actionId === "candidate-assets:open")
        return assetLibrary.open(input, (await repository.getProfile()).baseResume);
      if (actionId === "candidate-assets:import")
        return assetLibrary.importAsset(input);
      if (actionId !== "write-clipboard-text")
        throw new Error(
          `Action ${actionId} is not implemented in this eval world.`,
        );
      recorder.clipboard.push(WriteClipboardTextInputSchema.parse(input).text);
      return undefined;
    },
    checkSource: (sourceId) => {
      recorder.sourceChecks.push(sourceId);
      const site = sites.get(Number(sourceId));
      if (!site) return Promise.reject(new Error("Job site was not found."));
      const fixture = LANE_SOURCE_FIXTURES.get(siteComparisonKey(site.url));
      if (!fixture) return Promise.resolve();
      if (fixture.checkOutcome === "healthy") {
        sites.record(site.id, {
          health: "healthy",
          lastVerifiedAt: NOW,
          staleReason: null,
        });
        return Promise.resolve();
      }
      if (fixture.checkOutcome === "failed") {
        sites.record(site.id, {
          health: "failed",
          lastVerifiedAt: NOW,
          staleReason: fixture.staleReason ?? "HTTP 404 Not Found.",
        });
        return Promise.resolve();
      }
      if (fixture.checkOutcome === "transient_outage") {
        return Promise.reject(
          new Error(
            "Temporary outage while checking this source (HTTP 503). Try again later.",
          ),
        );
      }
      return Promise.reject(
        new Error(
          "Timed out waiting for a response while checking this source. Try again later.",
        ),
      );
    },
    listDocuments: async () => {
      const { baseResume } = await repository.getProfile();
      return [
        CandidateAssetSchema.parse({
          id: "original_resume",
          kind: "resume",
          originalName: baseResume.fileName,
          mime: "text/plain",
          byteSize: Buffer.byteLength(baseResume.textContent ?? ""),
          sha256: createHash("sha256")
            .update(baseResume.textContent ?? "")
            .digest("hex"),
          createdAt: NOW,
          sensitivity: "standard",
          consentScope: "job_application_attachment",
          retention: "until_deleted",
        }),
        ...assetLibrary.active(),
      ];
    },
    readDocumentText: async (id) =>
      id === "original_resume"
        ? (await repository.getProfile()).baseResume.textContent
        : assetLibrary.readText(id),
    loadDocumentFile: () =>
      Promise.reject(new Error("No files in the assistant lane.")),
    importResumeDocument: () => Promise.resolve(),
    publishWorkspaceUpdate: () => undefined,
  };
}

export function resolveLaneModel(
  model: AssistantLaneModel,
): AssistantModelResolution {
  if (model === "scripted") {
    return { kind: "ready", handle: createScriptedAssistantModelHandle() };
  }
  const resolution = resolveAssistantModelRouteFromEnvironment(process.env);
  if (!resolution.available)
    return { kind: "unavailable", detail: resolution.detail };
  return {
    kind: "ready",
    handle: createAssistantModelHandle(resolution.route, resolution.fallback),
  };
}

export async function createAssistantLaneWorld(
  model: AssistantLaneModel,
  scenario?: AssistantLaneScenario,
  options?: {
    resolution?: AssistantModelResolution;
    /** What Apply finds on Northwind's page in `waiting_browser_step`. */
    targetPageAfterCheck?: LanePageAfterCheck;
  },
): Promise<AssistantLaneWorld> {
  const jobs = laneJobStore();
  const repository = createJobFinderRepository(jobs.store);
  await seedLaneProfile(repository);
  const siteStore = createJobSitesStore(jobs.store);
  if (scenario === "profile_sources") {
    siteStore.add({
      text: [
        LANE_SOURCE_URLS.healthy,
        LANE_SOURCE_URLS.broken,
        LANE_SOURCE_URLS.transientOutage,
      ].join("\n"),
    });
    const allSites = siteStore.list({
      filter: "all",
      limit: 10,
    }).rows;
    const healthySite = allSites.find(
      (site) => site.url === LANE_SOURCE_URLS.healthy,
    );
    const brokenSite = allSites.find(
      (site) => site.url === LANE_SOURCE_URLS.broken,
    );
    if (healthySite) {
      siteStore.record(healthySite.id, {
        health: "healthy",
        lastSearchedAt: NOW,
        lastVerifiedAt: NOW,
      });
    }
    if (brokenSite) {
      siteStore.record(brokenSite.id, {
        health: "failed",
        lastSearchedAt: NOW,
        lastVerifiedAt: NOW,
        staleReason: "HTTP 404 Not Found: careers page no longer exists.",
      });
    }
  } else if (scenario === "source_transient_outage") {
    siteStore.add({
      text: [
        LANE_SOURCE_URLS.healthy,
        LANE_SOURCE_URLS.transientOutage,
        LANE_SOURCE_URLS.transientTimeout,
      ].join("\n"),
    });
    const allSites = siteStore.list({ filter: "all", limit: 10 }).rows;
    for (const site of allSites) {
      if (
        site.url === LANE_SOURCE_URLS.healthy ||
        site.url === LANE_SOURCE_URLS.transientOutage
      ) {
        siteStore.record(site.id, {
          health: "healthy",
          lastSearchedAt: NOW,
          lastVerifiedAt: NOW,
        });
      }
    }
  } else if (scenario === "partial_quick_search") {
    siteStore.add({ text: LANE_SOURCE_URLS.finished });
    siteStore.add({ text: LANE_SOURCE_URLS.partialFirst });
    siteStore.add({ text: LANE_SOURCE_URLS.partialSecond });
    const byUrl = new Map(
      siteStore.list({ filter: "all", limit: 10 }).rows.map((site) => {
        siteStore.record(site.id, {
          health: "healthy",
          lastSearchedAt: NOW,
          lastVerifiedAt: NOW,
        });
        return [site.url, siteStore.get(site.id)!] as const;
      }),
    );
    seedLaneSearchState(jobs.store, [
      {
        site: byUrl.get(LANE_SOURCE_URLS.finished)!,
        state: "done",
        cards: 4,
        related: 2,
        unrelated: 2,
        found: 2,
        added: 2,
        message: "Finished reading the quick pass.",
      },
      {
        site: byUrl.get(LANE_SOURCE_URLS.partialFirst)!,
        state: "partial",
        cards: 12,
        related: 2,
        unrelated: 4,
        found: 2,
        added: 2,
        message: "Quick search stopped early with more listings left to read.",
      },
      {
        site: byUrl.get(LANE_SOURCE_URLS.partialSecond)!,
        state: "partial",
        cards: 10,
        related: 1,
        unrelated: 3,
        found: 1,
        added: 1,
        message: "Quick search stopped early with more listings left to read.",
      },
    ]);
  } else if (scenario === "completed_quick_search") {
    siteStore.add({ text: LANE_SOURCE_URLS.completedFirst });
    siteStore.add({ text: LANE_SOURCE_URLS.completedSecond });
    const byUrl = new Map(
      siteStore.list({ filter: "all", limit: 10 }).rows.map((site) => {
        siteStore.record(site.id, {
          health: "healthy",
          lastSearchedAt: NOW,
          lastVerifiedAt: NOW,
        });
        return [site.url, siteStore.get(site.id)!] as const;
      }),
    );
    seedLaneSearchState(jobs.store, [
      {
        site: byUrl.get(LANE_SOURCE_URLS.completedFirst)!,
        state: "done",
        cards: 6,
        related: 3,
        unrelated: 3,
        found: 3,
        added: 3,
        message: "Finished reading the quick pass.",
      },
      {
        site: byUrl.get(LANE_SOURCE_URLS.completedSecond)!,
        state: "done",
        cards: 5,
        related: 2,
        unrelated: 3,
        found: 2,
        added: 2,
        message: "Finished reading the quick pass.",
      },
    ]);
  } else if (scenario !== "no_sites") {
    siteStore.add({
      text: LANE_SOURCE_URLS.healthy,
    });
  }
  if (scenario === "approved_shortlist")
    approveOriginalResumesForTests(jobs.store, [1, 2, 3]);
  if (scenario === "navigation") seedNavigationWorkspace(jobs.store, jobs.ids);
  if (scenario === "employer_answers") seedEmployerAnswers(jobs.store, jobs.ids);
  if (scenario === "tracked_application" || scenario === "reply_check") {
    seedTrackerDemo(jobs.store, [jobs.ids.get("job_lane_1")!]);
  }
  if (scenario === "send_by_default") {
    await repository.saveSettings({
      ...(await repository.getSettings()),
      applicationAutomationMode: "autonomous_submit",
    });
  }
  if (scenario === "ready_application") {
    const jobId = jobs.ids.get("job_lane_1")!;
    approveOriginalResumesForTests(jobs.store, [jobId]);
    const applications = createApplicationStore(jobs.store);
    applications.applyJobs(
      { selection: { ids: [jobId] } },
      "confirm_before_submit",
    );
    const row = applications.claimNext()!;
    applications.saveWork(row.id, {
      attempt: row.attempt,
      resumeArtifact: ApplicationResumeArtifactSchema.parse({
        id: "lane_resume_artifact",
        jobId: String(jobId),
        source: "original_upload",
        fileName: "riley-okafor.txt",
        filePath: "/tmp/nestor-assistant-lane/riley-okafor.txt",
        approvedAt: NOW,
      }),
      execution: ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Northwind application is filled and ready to send.",
        detail: "Synthetic prepared application; no site contacted.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Send",
      }),
      reviewCard: ApplicationReviewCardSchema.parse({
        siteLabel: "Lane replica",
        pageUrl: LANE_JOBS[0]!.applicationUrl,
        preparedAt: NOW,
      }),
      authorityEnvelopeId: null,
      profileDigest: "lane_profile",
    });
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "ready",
    });
  }
  if (scenario === "ready_resume") {
    const id = jobs.ids.get("job_lane_1")!;
    jobs.store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    const resumes = createResumeStore(jobs.store);
    resumes.startWriting(id, "tailored");
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: "lane_ready_draft",
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        identity: { fullName: "Riley Okafor", headline: "Product designer" },
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
  }
  if (scenario === "timeline_repair") {
    await seedTimelineRepairScenario(repository);
  }
  // What Apply finds when it reads each application's own page again.
  // Pages not named here still show their step.
  const pagesAfterCheck =
    scenario === "waiting_browser_step"
      ? seedWaitingBrowserSteps(
          jobs.store,
          jobs.ids,
          options?.targetPageAfterCheck ?? "cleared",
        )
      : new Map<number, LanePageAfterCheck>();
  const assetLibrary = createLaneAssetLibrary(
    scenario === "candidate_files" ? seedCandidateFiles() : [],
  );
  const service = createProfileService({
    repository,
    aiClient: createDeterministicJobFinderAiClient(
      "The assistant lane uses the deterministic Job Finder client.",
    ),
    browserRuntime: createCatalogBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    }),
    documentManager: laneDocumentManager(),
  });
  const recorder: AssistantLaneRecorder = {
    jobReads: [],
    listingReads: [],
    resumeReads: [],
    inputs: [],
    searches: [],
    keepReadings: [],
    probes: [],
    sourceChecks: [],
    clipboard: [],
    signInImports: [],
    applications: [],
    sends: [],
    pdfExports: [],
    needChecks: [],
    applyPageReads: [],
  };
  const applications = createApplicationStore(jobs.store);
  // Which applications each step holds up, kept after it closes so a repeat
  // check is still attributed to its own application.
  const stepOwners = new Map<number, number[]>();
  const noteOwners = (taskId: number) => {
    const details = applications.needsYou.details(taskId);
    if (details)
      stepOwners.set(
        taskId,
        details.applications.map((application) => application.id),
      );
    return stepOwners.get(taskId) ?? [];
  };
  for (const task of applications.needsYou.list({ limit: 200 }).rows)
    noteOwners(task.id);
  // Set when a check hands a page back to Apply, as the desktop's wake().
  let applyWoken = false;
  const needsYou = createNeedsYouCommandRunner(() => applications, {
    retry: () => Promise.resolve(),
    open: () => Promise.resolve(false),
    // The desktop check (ApplicationService.checkAccess) on the real stores:
    // a missing task is false; otherwise each waiting application is handed
    // back for a recheck of its own page, Apply is woken, and the check
    // returns whether the step is closed now, before any page is read.
    check: (taskId) => {
      const store = applications.needsYou;
      const owners = noteOwners(taskId);
      if (!store.details(taskId)) {
        recorder.needChecks.push({
          taskId,
          applicationIds: owners,
          rechecked: [],
          resolved: false,
        });
        return Promise.resolve(false);
      }
      const rechecked = store
        .applicationsToCheckForAccess(taskId)
        .filter((app) => applications.retryAccessForPerson(app.id, app.attempt))
        .map((app) => app.id);
      if (rechecked.length) applyWoken = true;
      const resolved = store.details(taskId) === null;
      recorder.needChecks.push({
        taskId,
        applicationIds: owners,
        rechecked,
        resolved,
      });
      return Promise.resolve(resolved);
    },
  });
  /**
   * One Apply run, as the desktop worker makes it once woken: claim the next
   * application handed back (a new attempt), read its page and record what
   * the page showed. The page is the local fixture; the store calls are the
   * ones Apply makes for each result. False when nothing is left to claim.
   */
  const runApplyOnce = async (
    underWay: () => Promise<void>,
  ): Promise<boolean> => {
    if (!applyWoken) return false;
    const row = applications.claimNext();
    if (!row) {
      applyWoken = false;
      return false;
    }
    await underWay();
    const page = pagesAfterCheck.get(row.id) ?? "still_waiting";
    const steps = applications.needsYou.accessForApplication(row.id);
    const posting = LANE_JOBS.find(
      (entry) => jobs.ids.get(entry.id) === row.jobId,
    );
    const checkpoint = (state: "paused" | "ready", summary: string) => {
      const previous = applications.getResumeArtifact(row.id);
      if (!previous) throw new Error(`Application ${row.id} has no resume.`);
      applications.saveWork(row.id, {
        attempt: row.attempt,
        resumeArtifact: previous,
        execution: ApplyExecutionResultSchema.parse({
          state,
          summary,
          detail: "Synthetic page read; no site contacted.",
          submittedAt: null,
          outcome: null,
          nextActionLabel: null,
        }),
        reviewCard: null,
        authorityEnvelopeId: null,
        profileDigest: "lane_profile",
      });
    };
    if (page === "cleared") {
      // No blocker on the page: the handoff completes and the form is filled.
      checkpoint("ready", `${posting?.company} application filled for review.`);
      for (const step of steps)
        applications.needsYou.completeAccess(step.id, row.id);
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "ready",
      });
    } else if (page === "still_waiting") {
      // The same step is still on the page: Apply asks for it again.
      checkpoint(
        "paused",
        `${posting?.company} application paused on a browser step.`,
      );
      for (const step of steps)
        applications.needsYou.request({
          applicationId: row.id,
          attempt: row.attempt,
          fieldKey: "site_access",
          kind: step.kind,
          key: "site_access",
          scope: step.scope,
          prompt: step.prompt,
          input: "text",
          options: [],
          ...(step.pageUrl ? { pageUrl: step.pageUrl } : {}),
        });
    } else {
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: page,
        error:
          page === "closed"
            ? "The posting no longer accepts applications."
            : "The application page did not load.",
      });
    }
    recorder.applyPageReads.push({
      applicationId: row.id,
      attempt: row.attempt,
      page,
      state: applications.getApplication(row.id)?.state ?? "missing",
    });
    return true;
  };
  const events: AssistantEvent[] = [];
  const resumes = createResumeService({
    store: jobs.store,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: laneDocumentManager(),
    readInputs: async () => ({
      profile: await repository.getProfile(),
      searchPreferences: await repository.getSearchPreferences(),
      settings: await repository.getSettings(),
    }),
  });
  resumes.start();
  const ports = recordingPorts(
    recorder,
    jobs.store,
    needsYou,
    repository,
    resumes,
    assetLibrary,
    scenario === "reply_check" ? jobs.ids.get("job_lane_1") : undefined,
  );
  if (scenario === "listing_browser")
    ports.browser = listingBrowser(LANE_JOBS[0]!, recorder.listingReads);
  if (scenario === "desktop_fixture") {
    // The desktop catalog exists even when no tab is open. This world has
    // only recording fakes and cannot open a real browser or read local data.
    ports.browser = {
      visibleTab: () => null,
      lease: () =>
        Promise.reject(new Error("No browser pages in this synthetic workspace.")),
    };
  }
  const navigations: string[] = [];
  let showing: AssistantContextReference | null = null;
  const resolution = options?.resolution ?? resolveLaneModel(model);
  const assistantRepository = createAssistantRepository({
    filePath: ":memory:",
  });
  const seenProposalIds = new Set<string>();
  const trackedAssistantRepository = {
    ...assistantRepository,
    upsertProposal: async (proposal: AssistantProposal) => {
      seenProposalIds.add(proposal.id);
      await assistantRepository.upsertProposal(proposal);
    },
  };
  // A plain visit opens the Approved tab if To review is empty. This is
  // the screen's tab, not list_jobs' combined Shortlisted query.
  const shortlistPage = (route: string) => {
    const params = new URL(route, "https://nestor.local").searchParams;
    const counts = jobs.store.stageCounts();
    const approved = params.get("tab") === "approved" ||
      (!params.size && counts.shortlisted === 0 && counts.resume > 0);
    const stage = approved ? "resume" : "shortlisted";
    const page = jobs.store.listJobs(JobListQuerySchema.parse({ stage, limit: 200 }));
    return { stage, tab: approved ? "Approved" : "To review", page };
  };
  const host: AssistantSessionHost = new AssistantSessionHost({
    repository: trackedAssistantRepository,
    service,
    ports,
    resolveModel: () => resolution,
    publish: (event) => {
      events.push(event);
      const payload = event.payload;
      if (payload.type !== "open_route") return;
      navigations.push(payload.route);
      const display = laneDisplay(payload.route, showing);
      // As in the desktop list, navigation can acknowledge rendered job
      // names. Keep the message's original selection and result sets intact.
      const destination = new URL(payload.route, "https://nestor.local");
      if (display.status === "displayed" && !destination.search) {
        const rows =
          destination.pathname === "/job-finder/applications"
            ? createTrackerStore(jobs.store).list({}).rows
            : destination.pathname === "/job-finder/review-queue"
              ? shortlistPage(payload.route).page.rows
              : destination.pathname === "/job-finder/discovery"
                ? jobs.store.listJobs(JobListQuerySchema.parse({ stage: "found" })).rows
                : [];
        if (rows.length)
          display.rowPreview = rows.slice(0, 6).map((row) => ({
            jobId: row.id,
            label: `${row.title}, ${row.company}`.slice(0, 300),
          }));
      }
      if (display.status === "displayed" && showing)
        showing = { ...showing, route: payload.route, editor: null };
      if (payload.navigationRequestId)
        setTimeout(() =>
          host.acknowledgeNavigation({
            ...display,
            conversationId: event.conversationId,
            navigationRequestId: payload.navigationRequestId!,
          }),
        );
    },
    stallAfterMs: 60_000,
    log: (message, detail) => {
      if (message === "Assistant input budget")
        recorder.inputs.push(detail as AssistantLaneRecorder["inputs"][number]);
    },
  });
  return {
    host,
    ports,
    commandNames: (ports.commands ?? []).map((tool) => tool.name),
    commands: ports.commands ?? [],
    recorder,
    events,
    navigations,
    show: (context) => {
      showing = context;
    },
    withScreenRows: (context) => {
      if (context.list) return context;
      if (context.screen === "review_queue") {
        const { page, stage, tab } = shortlistPage(context.route);
        return {
          ...context,
          list: {
            listKind: "shortlist",
            selectedIds: [],
            displayedIds: page.rows.map((row) => String(row.id)),
            filteredIds: [],
            totalFilteredCount: page.total,
            filterSummary: JSON.stringify({
              stage,
              tab,
              toReview: page.counts.shortlisted,
              approved: page.counts.resume,
              text: "",
              allSelected: false,
              except: [],
            }),
            campaignId: null,
          },
        };
      }
      if (context.screen === "applications") {
        const page = createTrackerStore(jobs.store).list({});
        return {
          ...context,
          list: {
            listKind: "applications",
            selectedIds: [],
            displayedIds: page.rows.map((row) => String(row.id)),
            filteredIds: [],
            totalFilteredCount: page.total,
            filterSummary: JSON.stringify({ allSelected: false, except: [] }),
            campaignId: null,
          },
        };
      }
      return context;
    },
    jobs: LANE_JOBS,
    snapshot: async () => ({
      profile: await repository.getProfile(),
      searchPreferences: await repository.getSearchPreferences(),
      settings: await repository.getSettings(),
      sites: siteStore.list({ filter: "all", limit: 100 }).rows,
      searchStatus: readPersistedJobSearchStatus(jobs.store),
      replyCheck: createTrackerStore(jobs.store).replyCheckStatus(),
      employerAnswers: applications.needsYou.employerAnswers({}).rows,
      savedAnswers: applications.needsYou
        .listAnswers({})
        .rows.flatMap((row) => {
          const answer = applications.needsYou.savedAnswer(row.id);
          return answer ? [answer] : [];
        }),
      northwindTracking: await createTrackerCommandRunner(jobs.store)(
        "get_application",
        { jobId: jobs.ids.get("job_lane_1")! },
      ),
      assets: assetLibrary.all(),
      proposals: (
        await Promise.all(
          [...seenProposalIds].map((id) => assistantRepository.getProposal(id)),
        )
      ).filter((proposal): proposal is AssistantProposal => proposal !== null),
      latestResumeImportRun: await repository.getLatestResumeImportRun(),
      applicationWork: applications
        .listApplications({ limit: 200 })
        .rows.map(({ id, jobId, state }) => ({ id, jobId, state })),
      openNeeds: applications.needsYou
        .list({ limit: 200 })
        .rows.map((task) => ({
          id: task.id,
          kind: task.kind,
          prompt: task.prompt,
          applications: (
            applications.needsYou.details(task.id)?.applications ?? []
          ).map(({ id, jobId, state }) => ({ id, jobId, state })),
        })),
    }),
    stageOf: (laneJobId) => {
      const id = jobs.ids.get(laneJobId);
      return (id ? jobs.store.getJob(id)?.stage : null) ?? "missing";
    },
    settle: async (conversationId, timeoutMs = 180_000) => {
      const idle = async () => {
        const started = Date.now();
        while (
          (await host.readConversation({ conversationId })).activeTurn !== null
        ) {
          if (Date.now() - started > timeoutMs) {
            await host.stop(conversationId, "The eval lane timed out.");
            throw new Error(`Turn did not finish within ${timeoutMs} ms.`);
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
      };
      await idle();
      // The watches look before Apply claims, while it runs and after it
      // ends, as the desktop's periodic and update-driven checks would.
      for (;;) {
        await host.checkWatches();
        const ran = await runApplyOnce(() => host.checkWatches());
        await host.checkWatches();
        await idle();
        if (!ran) return;
      }
    },
    shutdown: async () => {
      try {
        await host.shutdown();
      } finally {
        resumes.stop();
        jobs.store.close();
      }
    },
  };
}

export function laneContext(
  overrides: Partial<AssistantContextReference> = {},
): AssistantContextReference {
  return {
    screen: "home",
    route: "/job-finder",
    sectionLabel: null,
    focus: null,
    list: null,
    editor: null,
    browser: null,
    selectedText: null,
    mentions: [],
    attachments: [],
    capturedAt: new Date().toISOString(),
    ...overrides,
  };
}

export function lastReply(
  messages: readonly AssistantMessage[],
): AssistantMessage | null {
  return (
    messages.filter((message) => message.role === "assistant").at(-1) ?? null
  );
}
