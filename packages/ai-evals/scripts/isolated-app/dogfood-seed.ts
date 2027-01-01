// Seeds synthetic Job Finder workspaces for `pnpm dogfood` across multiple
// scale & state presets (`quick`, `scale`, `needs-you-storm`, `daily-run`, `fresh-start`).
// Every populated preset preserves the core kitchen-sink scenario rows (all simultaneous
// Shortlisted banners including employerNeedsYou + staleQueued sibling, every
// Applications stage, Needs you uppercase YES/NO choice + uncertain sends, and
// Profile import suggestions) while layering realistic scale or state stress.
// Synthetic names and local/example.test URLs only.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AssistantCardReviewSchema,
  AssistantConversationSchema,
  AssistantMessageSchema,
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  ProfileSetupStateSchema,
  ResumeDraftSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  createFreshStartCandidateProfile,
  normalizeEmployerKey,
  type FoundJob,
  type ResumeDraft,
} from "@nestor/contracts";
import { createAssistantRepository } from "@nestor/db";
import {
  approveOriginalResumesForTests,
  createJobFinderRepository,
  createJobSitesStore,
  openJobStore,
} from "@nestor/db/job-store";

export const DOGFOOD_PRESETS = [
  "quick",
  "scale",
  "needs-you-storm",
  "daily-run",
  "fresh-start",
] as const;

export type DogfoodPreset = (typeof DOGFOOD_PRESETS)[number];

export interface StaleCompanionSeed {
  id: string;
  browserName: string;
  browserFamily: "chrome";
  profileLabel: string;
  extensionVersion: string;
  extensionBuildId: string;
  capabilities: string[];
}

export const DEFAULT_STALE_COMPANION_SEED: StaleCompanionSeed = {
  id: "dogfood-stale-chrome",
  browserName: "Chrome (Dogfood Stale)",
  browserFamily: "chrome",
  profileLabel: "Dogfood",
  extensionVersion: "0.1.0",
  extensionBuildId: "stale-000",
  capabilities: [],
};

interface PresetConfig {
  totalJobs: number;
  totalSites: number;
  unratedTarget: number;
  hiddenCount: number;
  extraShortlisted: number;
  extraApplications: number;
  extraNeedsYou: number;
  extraUncertain: number;
  partialSearchSites: number;
  seedDailyRun: boolean;
  seedSchedule?: boolean;
  freshStart?: boolean;
  deferredFitStaleCount?: number;
}

const PRESET_CONFIGS: Record<DogfoodPreset, PresetConfig> = {
  quick: {
    totalJobs: 240,
    totalSites: 18,
    unratedTarget: 24,
    hiddenCount: 60,
    extraShortlisted: 0,
    extraApplications: 0,
    extraNeedsYou: 0,
    extraUncertain: 0,
    partialSearchSites: 0,
    seedDailyRun: false,
  },
  scale: {
    totalJobs: 2520,
    totalSites: 48,
    unratedTarget: 260,
    hiddenCount: 620,
    extraShortlisted: 255,
    extraApplications: 220,
    extraNeedsYou: 26,
    extraUncertain: 6,
    partialSearchSites: 6,
    seedDailyRun: false,
    seedSchedule: true,
    deferredFitStaleCount: 400,
  },
  "needs-you-storm": {
    totalJobs: 420,
    totalSites: 18,
    unratedTarget: 40,
    hiddenCount: 90,
    extraShortlisted: 36,
    extraApplications: 40,
    extraNeedsYou: 42,
    extraUncertain: 10,
    partialSearchSites: 0,
    seedDailyRun: false,
  },
  "daily-run": {
    totalJobs: 520,
    totalSites: 24,
    unratedTarget: 120,
    hiddenCount: 110,
    extraShortlisted: 38,
    extraApplications: 60,
    extraNeedsYou: 8,
    extraUncertain: 3,
    partialSearchSites: 8,
    seedDailyRun: true,
  },
  "fresh-start": {
    totalJobs: 0,
    totalSites: 0,
    unratedTarget: 0,
    hiddenCount: 0,
    extraShortlisted: 0,
    extraApplications: 0,
    extraNeedsYou: 0,
    extraUncertain: 0,
    partialSearchSites: 0,
    seedDailyRun: false,
    freshStart: true,
  },
};

// Realistic worst-case dynamic job titles (exact 51-, 69-, and 110-char strings)
// and multi-word employer names so `gate_c_primary_title_truncation` exercises
// real-world wrapping, zero double-truncation, and row-width budgets in `quick` & `scale`.
const LONG_STRESS_TITLES = [
  // 51 chars
  "Senior Frontend Engineer — Design Systems & Tooling",
  // 69 chars
  "Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core",
  // 110 chars
  "Staff Principal Distributed Systems & Local-First Desktop Architect (Electron, SQLite, TypeScript — Worldwide)",
] as const;

export const KITCHEN_SINK_JOB_TITLE = LONG_STRESS_TITLES[1];
export const KITCHEN_SINK_EMPLOYER = "Aurora Systems";
export const KITCHEN_SINK_COVER_LETTER_TEXT =
  `Dear ${KITCHEN_SINK_EMPLOYER} hiring team,\n\n` +
  `I have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your ${KITCHEN_SINK_JOB_TITLE} role.\n\n` +
  `Best,\nRiley Okafor`;

const MULTI_WORD_EMPLOYERS = [
  "Tether Operations Limited",
  "Northwind Cloud Infrastructure Holdings",
  "Meridian Financial Technologies Group",
  "Solstice Enterprise Systems Corporation",
] as const;

const TITLES = [
  "Senior Frontend Engineer",
  "Platform Engineer",
  "Staff Systems Engineer",
  "Product Engineer",
  "Backend Engineer",
  "Design Systems Engineer",
  "Full-Stack Engineer",
  "Site Reliability Engineer",
  "Staff Frontend Architect",
  "Principal UI Engineer",
  "Desktop Application Engineer",
  "Developer Experience Engineer",
  "Distributed Systems Engineer",
  "TypeScript Infrastructure Engineer",
  "Lead Web Performance Engineer",
  "Data Visualization Engineer",
  "Security Platform Engineer",
  "Mobile & Cross-Platform Engineer",
  "Engineering Manager, Core UI",
  "Applied AI Product Engineer",
  ...LONG_STRESS_TITLES,
];

const COMPANY_PREFIXES = [
  "Northwind",
  "Nimbus",
  "Helios",
  "Quarry",
  "Stratos",
  "Cascade",
  "Foundry",
  "Alder",
  "Bramble",
  "Cinder",
  "Driftwood",
  "Evergreen",
  "Fjord",
  "Glacier",
  "Harbor",
  "Juniper",
  "Kepler",
  "Larkspur",
  "Marigold",
  "Nautilus",
  "Osprey",
  "Pebble",
  "Quartz",
  "Riviera",
  "Saffron",
  "Timberline",
  "Umber",
  "Verdant",
  "Waypoint",
  "Zephyr",
];

const COMPANY_SUFFIXES = [
  "Labs",
  "Cloud",
  "Systems",
  "Data",
  "Works",
  "Digital",
  "Robotics",
  "Security",
  "Analytics",
  "Software",
];

const COMPANIES: string[] = [...MULTI_WORD_EMPLOYERS];
for (const prefix of COMPANY_PREFIXES) {
  for (const suffix of COMPANY_SUFFIXES.slice(0, 4)) {
    COMPANIES.push(`${prefix} ${suffix}`);
  }
}

const PLACES = [
  { label: "Remote (Europe)", workMode: "remote" as const },
  { label: "Berlin, Germany", workMode: "hybrid" as const },
  { label: "Lisbon, Portugal", workMode: "hybrid" as const },
  { label: "Amsterdam, Netherlands", workMode: "hybrid" as const },
  { label: "London, UK", workMode: "hybrid" as const },
  { label: "Remote (Global)", workMode: "remote" as const },
  { label: "Zurich, Switzerland", workMode: "onsite" as const },
  { label: "Dublin, Ireland", workMode: "hybrid" as const },
  { label: "Remote (US / EU Overlap)", workMode: "remote" as const },
  { label: "Toronto, Canada", workMode: "hybrid" as const },
];

const SALARIES = [
  { text: "€75,000 - €95,000", min: 75000, max: 95000, currency: "EUR" },
  { text: "$135,000 - $165,000", min: 135000, max: 165000, currency: "USD" },
  { text: "£85,000 - £105,000", min: 85000, max: 105000, currency: "GBP" },
  { text: "CHF 130,000 - CHF 155,000", min: 130000, max: 155000, currency: "CHF" },
  { text: "CAD 140,000 - CAD 170,000", min: 140000, max: 170000, currency: "CAD" },
  { text: "€95,000 - €120,000", min: 95000, max: 120000, currency: "EUR" },
];

const SENIORITIES = ["Senior", "Staff", "Lead", "Principal", "Mid-level"];

const STORM_EMPLOYERS = [
  "Aurora Systems",
  "Nimbus Cloud",
  "Helios Robotics",
  "Quarry Data",
  "Stratos AI",
  "Cascade Security",
  "Foundry Labs",
  "Alder Analytics",
];

const BASE_ISO = "2026-11-15T10:00:00.000Z";
const BASE_MS = Date.parse(BASE_ISO);

function buildDescription(index: number, compact = false): string {
  const paragraph = `Role ${index} builds reliable local-first tools with TypeScript, React, SQLite, and Electron. You will own architecture, review code, measure latency, and ship improvements with a focused engineering team.`;
  const count = compact ? 6 + (index % 4) : 14 + (index % 8);
  return Array.from({ length: count }, () => paragraph).join("\n\n");
}

function buildTailoredDraft(
  jobId: number,
  {
    id,
    headline,
    summaryText,
    bulletText,
    assumption,
    status = "draft",
    staleReason = null,
    approvedAt = null,
  }: {
    id: string;
    headline: string;
    summaryText: string;
    bulletText: string;
    assumption: string;
    status?: "draft" | "approved" | "stale";
    staleReason?: string | null;
    approvedAt?: string | null;
  },
): ResumeDraft {
  return ResumeDraftSchema.parse({
    id,
    jobId: String(jobId),
    status,
    templateId: "classic_ats",
    language: "English",
    writtenLanguage: "English",
    listingLanguage: "English",
    identity: {
      fullName: "Riley Okafor",
      headline,
      location: "Lisbon, Portugal",
      email: "riley.okafor@example.test",
      phone: "+351 210 000 100",
      portfolioUrl: "https://riley-okafor.example.test",
      linkedinUrl: "https://linkedin.example.test/in/riley-okafor",
      githubUrl: "https://github.example.test/riley-okafor",
      personalWebsiteUrl: null,
      additionalLinks: [],
    },
    sections: [
      {
        id: "summary",
        kind: "summary",
        label: "Summary",
        text: summaryText,
        bullets: [],
        entries: [],
        origin: "ai_generated",
        locked: false,
        included: true,
        sortOrder: 0,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: [],
        updatedAt: BASE_ISO,
      },
      {
        id: "experience",
        kind: "experience",
        label: "Experience",
        text: null,
        bullets: [],
        entries: [
          {
            id: "exp_1",
            entryType: "experience",
            title: "Staff Frontend Engineer",
            subtitle: "Northwind Studio",
            location: "Remote",
            dateRange: "2023 – Present",
            startDate: "2023-01",
            endDate: null,
            isCurrent: true,
            summary:
              "Led desktop shell performance and accessible UI architecture.",
            bullets: [
              {
                id: "b_1",
                text: bulletText,
                origin: "ai_generated",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: BASE_ISO,
              },
              {
                id: "b_2",
                text: "Cut cold startup latency by 42% by removing redundant SQLite reads during boot.",
                origin: "imported",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: BASE_ISO,
              },
            ],
            origin: "imported",
            locked: false,
            included: true,
            sortOrder: 0,
            profileRecordId: "exp_northwind",
            sourceRefs: [],
            updatedAt: BASE_ISO,
          },
        ],
        origin: "imported",
        locked: false,
        included: true,
        sortOrder: 1,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: [],
        updatedAt: BASE_ISO,
      },
      {
        id: "skills",
        kind: "skills",
        label: "Skills",
        text: "TypeScript, React, Electron, SQLite, Playwright, Accessibility",
        bullets: [],
        entries: [],
        origin: "imported",
        locked: false,
        included: true,
        sortOrder: 2,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: [],
        updatedAt: BASE_ISO,
      },
    ],
    targetPageCount: 1,
    generationMethod: "ai",
    writerVersion: 2,
    approvedAt,
    approvedExportId: null,
    staleReason,
    writerReview: {
      lastRevision: [
        {
          fieldId: "section:summary:text",
          before: "Frontend engineer focused on calm desktop tools.",
          after: summaryText,
        },
        {
          fieldId: "entry:experience:exp_1:bullet:b_1",
          before: "Built desktop UI workflows in React and TypeScript.",
          after: bulletText,
        },
      ],
      lines: [
        {
          fieldId: "section:summary:text",
          writtenText: summaryText,
          inferred: true,
          assumption,
          evidenceRefs: ["src_exp_1"],
          jobRefs: ["job_req_1"],
        },
        {
          fieldId: "entry:experience:exp_1:bullet:b_1",
          writtenText: bulletText,
          inferred: false,
          assumption: null,
          evidenceRefs: ["src_exp_1"],
          jobRefs: ["job_req_1"],
        },
      ],
      sources: [
        {
          id: "src_exp_1",
          label: "Northwind Studio — Staff Frontend Engineer",
          text: "Led desktop shell performance, React UI workflows, and SQLite responsiveness.",
        },
      ],
    },
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  });
}

export interface DogfoodSeedResult {
  preset: DogfoodPreset;
  jobs: number;
  sites: number;
  unratedJobs: number;
  shortlistedJobs: number;
  applications: number;
  openNeedsYouTasks: number;
  scheduleEvents: number;
  scheduleUndated: number;
  partialSearchSites: number;
  dailyRunEnabled: boolean;
  kitchenSinkJobId: number;
  kitchenSinkJobTitle: string | null;
  kitchenSinkEmployer: string | null;
  kitchenSinkCoverLetterText: string | null;
  changesSecondJobId: number;
  /** A found job the live AI can write for: its practice posting really exists. */
  resumeAuditJobId: number | null;
  staleQueuedJobId: number;
  auroraSiblingJobId: number;
  applyingJobId: number;
  applyingAppId: number;
  reapprovedSkippedJobId: number | null;
  emptyFormReadyJobId: number | null;
  archivedAnswerRunJobId: number | null;
  submittedUndatedAssessmentJobId: number | null;
  uncertainAppIds: number[];
  needsYouTaskIds: number[];
  /** What each seeded application is meant to be: the truth check's own expectations. */
  statusExpectations?: { jobId: number; lane: string; archived: boolean }[];
  staleCompanionSeed: StaleCompanionSeed;
  seedMs: number;
}

/**
 * Writes the stale Companion browser descriptor sidecar next to `job-finder.sqlite`.
 * Note: `CompanionStore` requires Electron `safeStorage` encryption for
 * `browser-companion-store.json` (plaintext throws on unlock) and clears live
 * `connected` state on cold open. Keeping the stale-browser fixture in
 * `dogfood-companion-seed.json` lets `gate_f_companion_sync_and_staleness`
 * pair a real local WebSocket client advertising `extensionBuildId: "stale-000"`,
 * which writes the genuine encrypted `browser-companion-store.json` and triggers
 * both the global `CompanionUpdateBanner` and Settings `CompanionUpdateCallout`.
 */
async function writeCompanionSeedSidecar(sqliteFile: string): Promise<StaleCompanionSeed> {
  const dataDir = path.dirname(sqliteFile);
  const seed: StaleCompanionSeed = { ...DEFAULT_STALE_COMPANION_SEED };
  await writeFile(
    path.join(dataDir, "dogfood-companion-seed.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        note: "Used by dogfood Gate F to pair a local stale companion client (CompanionStore encrypts browser-companion-store.json via Electron safeStorage).",
        staleBrowser: seed,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return seed;
}

export async function seedDogfoodWorkspace(input: {
  file: string;
  preset?: DogfoodPreset;
  jobs?: number;
  sites?: number;
  siteUrls?: string[];
  resumeFile?: string;
}): Promise<DogfoodSeedResult> {
  const preset: DogfoodPreset = input.preset ?? "quick";
  const cfg = PRESET_CONFIGS[preset] ?? PRESET_CONFIGS.quick;
  const totalJobs = input.jobs ?? cfg.totalJobs;
  const totalSites = input.sites ?? cfg.totalSites;
  const store = openJobStore(input.file);
  const started = performance.now();
  const nowMs = Date.now();
  // Real meetings start on the hour. A leftover minute could land on 11:59 PM,
  // the time an entry without one must never show.
  const onTheHour = (ms: number) => Math.floor(ms / 3_600_000) * 3_600_000;

  try {
    const repository = createJobFinderRepository(store);
    const fresh = createFreshStartCandidateProfile();
    const staleCompanionSeed = await writeCompanionSeedSidecar(input.file);

    // -------------------------------------------------------------------------
    // `fresh-start` preset: authentic day-1 empty onboarding state
    // (0 jobs, 0 sites, no resume, no API key, incomplete guided setup)
    // -------------------------------------------------------------------------
    let reapprovedSkippedJobId: number | null = null;
    let emptyFormReadyJobId: number | null = null;
    let archivedAnswerRunJobId: number | null = null;
    let submittedUndatedAssessmentJobId: number | null = null;
    // What the seed means each application it writes to be, said in the
    // status rule's own words. The truth check holds the running app to
    // these; it never asks the product's rule what they should be.
    const statusExpectations = new Map<number, { lane: string; archived: boolean }>();
    const SEEDED_LANE: Record<string, string> = {
      submitted: "sent",
      needs_you: "needs_you", // each one is linked to an open item below
      uncertain: "unconfirmed",
      ready: "ready",
      stopped: "not_sent",
      failed: "not_sent",
    };
    const expectStatus = (jobId: number, state: string, archived = false) => {
      const lane = SEEDED_LANE[state];
      if (!lane) throw new Error(`The seed has no expected lane for a "${state}" application.`);
      statusExpectations.set(jobId, { lane, archived });
    };

    if (cfg.freshStart) {
      await repository.saveProfileAndSearchPreferences(
        fresh,
        JobSearchPreferencesSchema.parse({
          targetRoles: [],
          locations: [],
          workModes: [],
          minimumSalaryUsd: null,
          approvalMode: "review_before_submit",
          tailoringMode: "balanced",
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
          writeResumesOnShortlist: true,
        }),
      );
      await repository.saveProfileSetupState(
        ProfileSetupStateSchema.parse({
          status: "in_progress",
          currentStep: "import",
          completedAt: null,
          reviewItems: [],
          lastResumedAt: null,
        }),
      );

      return {
        preset,
        jobs: 0,
        sites: 0,
        unratedJobs: 0,
        shortlistedJobs: 0,
        applications: 0,
        openNeedsYouTasks: 0,
        scheduleEvents: 0,
        scheduleUndated: 0,
        partialSearchSites: 0,
        dailyRunEnabled: false,
        kitchenSinkJobId: 0,
        kitchenSinkJobTitle: null,
        kitchenSinkEmployer: null,
        kitchenSinkCoverLetterText: null,
        changesSecondJobId: 0,
        resumeAuditJobId: null,
        staleQueuedJobId: 0,
        auroraSiblingJobId: 0,
        applyingJobId: 0,
        applyingAppId: 0,
        reapprovedSkippedJobId: null,
        emptyFormReadyJobId: null,
        archivedAnswerRunJobId: null,
        submittedUndatedAssessmentJobId: null,
        uncertainAppIds: [],
        needsYouTaskIds: [],
        staleCompanionSeed,
        seedMs: Math.round(performance.now() - started),
      };
    }
    const resumeSha = input.resumeFile
      ? createHash("sha256")
          .update(await readFile(input.resumeFile))
          .digest("hex")
      : null;
    const baseResumeId = "resume_dogfood_base";

    await repository.saveProfileAndSearchPreferences(
      {
        ...fresh,
        firstName: "Riley",
        lastName: "Okafor",
        fullName: "Riley Okafor",
        headline: "Senior Frontend Engineer",
        summary:
          "Software engineer specializing in TypeScript, React, Electron, and fast local-first desktop products.",
        currentLocation: "Lisbon, Portugal",
        email: "riley.okafor@example.test",
        phone: "+351 210 000 100",
        portfolioUrl: "https://riley-okafor.example.test",
        linkedinUrl: "https://linkedin.example.test/in/riley-okafor",
        githubUrl: "https://github.example.test/riley-okafor",
        skills: [
          "TypeScript",
          "React",
          "Electron",
          "SQLite",
          "Playwright",
          "Accessibility",
        ],
        experiences: [
          {
            id: "exp_northwind",
            companyName: "Northwind Studio",
            companyUrl: "https://northwind.example.test",
            title: "Staff Frontend Engineer",
            employmentType: "Full-time",
            location: "Remote",
            workMode: ["remote"],
            startDate: "2023-01",
            endDate: null,
            isCurrent: true,
            isDraft: false,
            summary:
              "Led desktop shell performance, accessible UI architecture, and SQLite responsiveness.",
            achievements: [
              "Cut cold startup latency by 42% by removing redundant SQLite reads during boot.",
              "Designed keyboard-first triage workflows handling 20,000+ rows without dropped frames.",
            ],
            skills: ["TypeScript", "React", "Electron", "SQLite"],
            domainTags: ["developer-tools"],
            peopleManagementScope: null,
            ownershipScope: "Desktop frontend & local persistence",
          },
        ],
        education: [
          {
            id: "edu_1",
            schoolName: "University of Lisbon",
            degree: "B.Sc.",
            fieldOfStudy: "Computer Science",
            location: "Lisbon, Portugal",
            startDate: "2016-09",
            endDate: "2020-06",
            summary:
              "Focus on systems programming and human-computer interaction.",
            isDraft: false,
          },
        ],
        projects: [
          {
            id: "proj_grid",
            name: "CanvasGrid",
            projectType: "Open-source library",
            summary:
              "Zero-jank virtualized grid component for high-density desktop lists.",
            role: "Creator & Maintainer",
            skills: ["TypeScript", "React"],
            outcome: "Adopted by 14 internal tools with sub-16ms frame times.",
            projectUrl: "https://canvasgrid.example.test",
            repositoryUrl: "https://github.example.test/riley-okafor/canvasgrid",
            caseStudyUrl: null,
          },
          {
            id: "proj_trace",
            name: "TraceLens",
            projectType: "Developer tool",
            summary: "Local SQLite query profiler for Electron apps.",
            role: "Lead Author",
            skills: ["SQLite", "Electron"],
            outcome:
              "Identified 80% of main-process stalls across three releases.",
            projectUrl: "https://tracelens.example.test",
            repositoryUrl: null,
            caseStudyUrl: null,
          },
        ],
        links: [
          {
            id: "link_portfolio",
            label: "Portfolio",
            url: "https://riley-okafor.example.test",
            kind: "portfolio",
            isDraft: false,
          },
          {
            id: "link_github",
            label: "GitHub",
            url: "https://github.example.test/riley-okafor",
            kind: "github",
            isDraft: false,
          },
        ],
        spokenLanguages: [
          {
            id: "lang_en",
            language: "English",
            proficiency: "Native",
            interviewPreference: true,
            notes: null,
          },
          {
            id: "lang_pt",
            language: "Portuguese",
            proficiency: "Professional working",
            interviewPreference: false,
            notes: null,
          },
        ],
        ...(input.resumeFile && resumeSha
          ? {
              baseResume: {
                ...fresh.baseResume,
                id: baseResumeId,
                fileName: "riley-okafor-resume.pdf",
                storagePath: input.resumeFile,
                sha256: resumeSha,
                uploadedAt: BASE_ISO,
                textContent:
                  "Riley Okafor\nSenior Frontend Engineer\nNorthwind Studio — Staff Frontend Engineer (2023-Present)",
                extractionStatus: "ready",
              },
            }
          : {}),
      },
      JobSearchPreferencesSchema.parse({
        targetRoles: ["Frontend Engineer", "Platform Engineer"],
        locations: ["Remote", "Lisbon, Portugal"],
        workModes: ["remote", "hybrid"],
        minimumSalaryUsd: null,
        approvalMode: "review_before_submit",
        tailoringMode: "balanced",
      }),
    );

    // Keep writeResumesOnShortlist TRUE so dogfood exercises real background resume writing load.
    await repository.saveSettings(
      JobFinderSettingsSchema.parse({
        resumeTemplateId: "classic_ats",
        resumeFormat: "pdf",
        fontPreset: "inter_requisite",
        appearanceTheme: "system",
        humanReviewRequired: true,
        allowAutoSubmitOverride: false,
        writeResumesOnShortlist: true,
      }),
    );

    await repository.saveProfileSetupState(
      ProfileSetupStateSchema.parse({
        status: "completed",
        currentStep: "ready_check",
        completedAt: BASE_ISO,
        reviewItems: [],
        lastResumedAt: null,
      }),
    );

    // Seed Profile import suggestions:
    // 1) Legacy ghost `value: null` item (UI MUST hide it)
    // 2) Valid non-null suggestion for `identity.headline` (`Edit this` MUST focus the real input!)
    const importRunId = "import_run_dogfood_1";
    const importRun = ResumeImportRunSchema.parse({
      id: importRunId,
      sourceResumeId: baseResumeId,
      sourceResumeFileName: "riley-okafor-resume.pdf",
      trigger: "import",
      status: "review_ready",
      startedAt: BASE_ISO,
      completedAt: BASE_ISO,
      primaryParserKind: "pdfjs_text",
      parserKinds: ["pdfjs_text"],
      warnings: [],
      errorMessage: null,
      candidateCounts: {
        total: 2,
        autoApplied: 0,
        needsReview: 2,
        abstained: 0,
        rejected: 0,
      },
    });
    const ghostNullCandidate = ResumeImportFieldCandidateSchema.parse({
      id: "cand_dogfood_ghost_null",
      runId: importRunId,
      target: { section: "contact", key: "secondaryEmail", recordId: null },
      label: "Secondary email",
      sourceKind: "parser_literal",
      value: null,
      normalizedValue: null,
      valuePreview: null,
      evidenceText: null,
      sourceBlockIds: [],
      confidence: 0.42,
      notes: [],
      alternatives: [],
      resolution: "needs_review",
      createdAt: BASE_ISO,
      resolvedAt: null,
    });
    const validHeadlineCandidate = ResumeImportFieldCandidateSchema.parse({
      id: "cand_dogfood_headline",
      runId: importRunId,
      target: { section: "identity", key: "headline", recordId: null },
      label: "Headline",
      sourceKind: "parser_literal",
      value: "Staff Frontend & Platform Engineer",
      normalizedValue: "Staff Frontend & Platform Engineer",
      valuePreview: "Staff Frontend & Platform Engineer",
      evidenceText: "Staff Frontend & Platform Engineer — Lisbon, Portugal",
      sourceBlockIds: ["blk_1"],
      confidence: 0.88,
      notes: ["Differs from saved headline"],
      alternatives: [],
      resolution: "needs_review",
      createdAt: BASE_ISO,
      resolvedAt: null,
    });
    await repository.replaceResumeImportRunArtifacts({
      run: importRun,
      documentBundles: [],
      fieldCandidates: [ghostNullCandidate, validHeadlineCandidate],
    });

    // Seed job sites (replica URLs when provided, else synthetic example.test URLs).
    // All enabled replica sites remain unguided (`instruction_status` != 'validated')
    // so `Profile › Job sites` always exposes `Check N sites` on >= 3 local-replica sites.
    // When a preset has <= 25 enabled sites (e.g. `quick` with 18), add disabled archive
    // sites so `Profile › Job sites` ("All" view) exceeds the 25-row page size and exercises
    // `Site pages` pagination without slowing down active Search or bulk checks.
    const sites = createJobSitesStore(store);
    const siteUrls =
      input.siteUrls && input.siteUrls.length > 0
        ? input.siteUrls
        : Array.from(
            { length: totalSites },
            (_, i) => `https://careers${i}.example.test/jobs`,
          );
    for (let from = 0; from < siteUrls.length; from += 100) {
      sites.add({ text: siteUrls.slice(from, from + 100).join("\n") });
    }
    let disabledSiteCount = 0;
    if (siteUrls.length > 0 && siteUrls.length <= 25) {
      const extraDisabledUrls = Array.from(
        { length: 28 - siteUrls.length },
        (_, i) => `https://archived-board-${i + 1}.example.test/careers`,
      );
      sites.add({ text: extraDisabledUrls.join("\n") });
      store.transaction(() => {
        const disableStmt = store.sql(
          `UPDATE job_sites SET enabled = 0 WHERE url = ?`,
        );
        for (const url of extraDisabledUrls) {
          disableStmt.run(url);
        }
      });
      disabledSiteCount = extraDisabledUrls.length;
    }

    const replicaBase =
      siteUrls.find((u) => /^http:\/\/127\.0\.0\./.test(u)) ??
      "https://aurora.example.test/jobs";
    const replicaOrigin = new URL(replicaBase).origin;

    // -------------------------------------------------------------------------
    // Primary bulk pool of found jobs (chunked in 1,000-job SQLite transactions
    // so 2,500+ jobs seed in ~2–4 seconds!)
    // -------------------------------------------------------------------------
    const allIds: number[] = [];
    const compactDescriptions = totalJobs >= 1000;
    for (let from = 0; from < totalJobs; from += 1000) {
      const chunkLen = Math.min(1000, totalJobs - from);
      const batchJobs: FoundJob[] = Array.from({ length: chunkLen }, (_, i) => {
        const n = from + i + 1;
        const day = String(1 + (n % 26)).padStart(2, "0");
        const place = PLACES[n % PLACES.length]!;
        const salary = n % 3 === 0 ? SALARIES[n % SALARIES.length]! : null;
        const siteIdx = n % Math.max(1, siteUrls.length);
        return {
          title: `${TITLES[n % TITLES.length]} ${n}`,
          company: COMPANIES[n % COMPANIES.length]!,
          location: place.label,
          workModes: [place.workMode],
          url: `https://careers${siteIdx}.example.test/jobs/${n}`,
          applyUrl:
            n % 5 === 0
              ? `${replicaOrigin}/greenhouse/apply/${1 + (n % 10)}`
              : null,
          sourceId: String(1 + siteIdx),
          sourceLabel: `careers${siteIdx}.example.test`,
          sourceJobId: `dogfood-job-${n}`,
          postedAt: `2026-11-${day}T09:00:00.000Z`,
          salaryText: salary?.text ?? null,
          salaryMin: salary?.min ?? null,
          salaryMax: salary?.max ?? null,
          salaryCurrency: salary?.currency ?? null,
          seniority: SENIORITIES[n % SENIORITIES.length]!,
          employmentType: "Full-time",
          summary: `Synthetic dogfood listing ${n} across realistic engineering stacks.`,
          description: buildDescription(n, compactDescriptions),
        };
      });

      const savedBulk = store.saveFoundJobs({ searchId: null, jobs: batchJobs });
      allIds.push(...savedBulk.ids);
    }

    // Rate jobs across Strong (85-96) / Good (70-84) / Moderate (55-69) / Weak (30-54),
    // leaving `unratedCount` jobs UNRATED (`fit_score = -1`) for live fit scoring!
    const unratedCount = Math.min(
      cfg.unratedTarget,
      Math.max(12, Math.floor(allIds.length * 0.25)),
    );
    const ratedIds = allIds.slice(0, allIds.length - unratedCount);
    for (let from = 0; from < ratedIds.length; from += 1000) {
      const slice = ratedIds.slice(from, from + 1000);
      store.setFit(
        slice.map((id, idx) => {
          const globalIdx = from + idx;
          const bucket = globalIdx % 20;
          let score: number;
          if (bucket < 3) score = 85 + (globalIdx % 12); // Strong (85-96)
          else if (bucket < 10) score = 70 + (globalIdx % 15); // Good (70-84)
          else if (bucket < 15) score = 55 + (globalIdx % 15); // Moderate (55-69)
          else score = 32 + (globalIdx % 23); // Weak (32-54)
          return {
            id,
            score,
            summary:
              score >= 85
                ? "Direct match on TypeScript, Electron, and desktop architecture."
                : score >= 70
                  ? "Strong overlap on TypeScript and React UI systems."
                  : score >= 55
                    ? "Partial stack overlap with some domain stretch."
                    : "Different primary stack or location requirement.",
            reasons:
              score >= 70
                ? ["TypeScript & React match", "Remote/hybrid compatible"]
                : ["Relevant engineering background"],
            gaps:
              score < 70
                ? ["Prefers additional domain experience or local overlap"]
                : [],
          };
        }),
      );
    }

    // Partition rated pool into: Hidden, extra Shortlisted, extra Applications, and active Found.
    let cursor = 0;
    const takeRated = (count: number): number[] => {
      const slice = ratedIds.slice(cursor, cursor + count);
      cursor += slice.length;
      return slice;
    };

    const hiddenIds = takeRated(
      Math.min(cfg.hiddenCount, Math.floor(ratedIds.length * 0.3)),
    );
    if (hiddenIds.length > 0) {
      store.moveJobs({ selection: { ids: hiddenIds }, to: "hidden" });
      // Layer explicit hide_owner edge states (`ineligible_listing`, `closed_listing`)
      // so `scale` and `quick` mirror real-world hidden distributions.
      store.transaction(() => {
        const updateHideOwner = store.sql(
          `UPDATE jobs SET hide_owner = ?, stage_note = ? WHERE id = ?`,
        );
        for (let i = 0; i < hiddenIds.length; i += 1) {
          const id = hiddenIds[i]!;
          const mod = i % 3;
          if (mod === 0) {
            updateHideOwner.run(
              "ineligible_listing",
              "Hidden: listing requires local onsite work authorization outside your profile.",
              id,
            );
          } else if (mod === 1) {
            updateHideOwner.run(
              "closed_listing",
              "Hidden: employer posting is no longer accepting applications.",
              id,
            );
          } else {
            updateHideOwner.run("person", null, id);
          }
        }
      });
    }

    const extraShortlistedIds = takeRated(cfg.extraShortlisted);
    const extraApplicationIds = takeRated(cfg.extraApplications);

    // Mark deferred `fit_stale = 4` found rows on `scale` to mirror real-DB deferred rescore state,
    // with an authentic 2-day-old `scoredAt` timestamp so detail headers never contradict "Earlier score".
    const deferredTarget = cfg.deferredFitStaleCount ?? 0;
    if (deferredTarget > 0) {
      const remainingFoundIds = ratedIds.slice(cursor, cursor + deferredTarget);
      if (remainingFoundIds.length > 0) {
        const earlierScoredAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
        store.transaction(() => {
          const markDeferred = store.sql(
            `UPDATE jobs SET fit_stale = 4 WHERE id = ? AND stage = 'found'`,
          );
          const backdateFitJson = store.sql(
            `UPDATE job_details
             SET fit_json = json_set(fit_json, '$.scoredAt', ?, '$.contextFingerprint', 'stale_seed_context_fp')
             WHERE job_id = ? AND fit_json IS NOT NULL`,
          );
          for (const id of remainingFoundIds) {
            markDeferred.run(id);
            backdateFitJson.run(earlierScoredAt, id);
          }
        });
      }
    }

    // Add realistic 51-, 69-, and 110-char title + multi-word employer stress rows (plus an
    // ultra-long URL stress row) to `found` so anti-truncation & horizontal-overflow invariants
    // always exercise worst-case dynamic strings near the top of `Find jobs` on `quick` and `scale`.
    const stressFound = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: LONG_STRESS_TITLES[1], // 69 chars
          company: MULTI_WORD_EMPLOYERS[0], // "Tether Operations Limited"
          location: "Remote (European Union / UK)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/stress-title-69-2026`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/1`,
          sourceId: "dogfood-stress",
          sourceLabel: "careers.tether-ops.example.test",
          sourceJobId: "dogfood-stress-69",
          postedAt: BASE_ISO,
          salaryText: "€115,000 - €140,000",
          salaryMin: 115000,
          salaryMax: 140000,
          salaryCurrency: "EUR",
          seniority: "Senior",
          employmentType: "Full-time",
          summary:
            "69-character title + multi-word employer stress row for anti-truncation verification.",
          description: buildDescription(996, true),
        },
        {
          title: LONG_STRESS_TITLES[2], // 110 chars
          company: MULTI_WORD_EMPLOYERS[1], // "Northwind Cloud Infrastructure Holdings"
          location: "Remote (Global — US / EU Overlap)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/stress-title-110-2026`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/2`,
          sourceId: "dogfood-stress",
          sourceLabel: "careers.northwind-holdings.example.test",
          sourceJobId: "dogfood-stress-110",
          postedAt: BASE_ISO,
          salaryText: "€135,000 - €165,000",
          salaryMin: 135000,
          salaryMax: 165000,
          salaryCurrency: "EUR",
          seniority: "Principal",
          employmentType: "Full-time",
          summary:
            "110-character title + multi-word employer stress row for anti-truncation verification.",
          description: buildDescription(997, true),
        },
        {
          title: LONG_STRESS_TITLES[0], // 51 chars
          company: MULTI_WORD_EMPLOYERS[2], // "Meridian Financial Technologies Group"
          location: "London, UK (Hybrid)",
          workModes: ["hybrid"],
          url: `${replicaOrigin}/greenhouse/jobs/stress-title-51-2026`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/3`,
          sourceId: "dogfood-stress",
          sourceLabel: "careers.meridian-fintech.example.test",
          sourceJobId: "dogfood-stress-51",
          postedAt: BASE_ISO,
          salaryText: "£95,000 - £120,000",
          salaryMin: 95000,
          salaryMax: 120000,
          salaryCurrency: "GBP",
          seniority: "Senior",
          employmentType: "Full-time",
          summary:
            "51-character title + multi-word employer stress row for anti-truncation verification.",
          description: buildDescription(998, true),
        },
        {
          title:
            "Principal Distributed Desktop Runtime & Cross-Platform Accessibility Architecture Engineer (Electron / SQLite / Chromium)",
          company:
            "Northwind-Intercontinental Enterprise Cloud Platform & Developer Infrastructure Solutions GmbH",
          location: "Remote (European Union / UK / Atlantic Time Overlap)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/ultra-long-stress-listing-for-overflow-and-wrapping-verification-2026`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/1`,
          sourceId: "dogfood-stress",
          sourceLabel:
            "careers.northwind-intercontinental-platform-solutions.example.test",
          sourceJobId: "dogfood-stress-long-1",
          postedAt: BASE_ISO,
          salaryText: "€125,000 - €155,000 + equity",
          salaryMin: 125000,
          salaryMax: 155000,
          salaryCurrency: "EUR",
          seniority: "Principal",
          employmentType: "Full-time",
          summary:
            "Long-title/long-company/long-URL stress row to verify layout wrapping and 0 horizontal overflow.",
          description: buildDescription(999, true),
        },
        {
          // The practice site's own third posting, word for word: a resume is
          // written only after the live posting was read and is the same job.
          title: "Platform Engineer, Comet Systems",
          company: "Comet Teacup Labs",
          location: "Remote, Europe",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/3`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/3`,
          sourceId: "dogfood-stress",
          sourceLabel: "Comet Teacup Labs",
          sourceJobId: "dogfood-resume-audit",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: "Platform engineering on a collaborative planning product.",
          description:
            "About the role\n\nBuild reliable software for a fictional collaborative planning product. Work with a small team on accessible interfaces, APIs, data pipelines and developer tools.\n\nWhat you will do\n\nDesign and ship maintainable software with TypeScript, SQL and automated tests. Collaborate across product and engineering. Improve performance, accessibility and reliability.\n\nWhat you bring\n\nProfessional software development experience, clear communication and an interest in learning.",
        },
      ],
    });
    if (stressFound.ids.length > 0) {
      store.setFit(
        stressFound.ids.map((id, idx) => ({
          id,
          score: [96, 95, 94, 86, 58][idx] ?? 86,
          summary:
            "Strong fit: direct match on desktop runtime, Electron, and TypeScript architecture.",
          reasons: ["Electron & SQLite depth", "Remote EU compatible"],
          gaps: [],
        })),
      );
    }

    // -------------------------------------------------------------------------
    // Shortlisted worst-case kitchen-sink jobs (ALWAYS at top of Shortlisted
    // via highest fit_score + newest stage_at so even 250+ scale lists keep
    // Aurora Systems as row #0 and Northwind/Solstice as row #1!)
    // -------------------------------------------------------------------------
    const specialShortlisted = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: KITCHEN_SINK_JOB_TITLE, // 69 chars: exercises full header wrapping + >=55% paper height
          company: KITCHEN_SINK_EMPLOYER,
          location: "Berlin, Germany (Hybrid)",
          workModes: ["hybrid"],
          url: `${replicaOrigin}/greenhouse/jobs/kitchen-sink-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/1`,
          sourceId: "dogfood-special",
          sourceLabel: "aurora.example.test",
          sourceJobId: "dogfood-kitchen-sink-1",
          postedAt: BASE_ISO,
          salaryText: "€110,000 - €130,000",
          salaryMin: 110000,
          salaryMax: 130000,
          salaryCurrency: "EUR",
          seniority: "Staff",
          employmentType: "Full-time",
          summary:
            "Worst-case Shortlisted job with eligibility, stop reason, aggressive review, employer Needs you, and cover letter active simultaneously.",
          description: buildDescription(901),
        },
        {
          title: LONG_STRESS_TITLES[0], // 51 chars
          company: MULTI_WORD_EMPLOYERS[0], // "Tether Operations Limited"
          location: "Remote (Europe)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/changes-2`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/2`,
          sourceId: "dogfood-special",
          sourceLabel: "solstice.example.test",
          sourceJobId: "dogfood-changes-2",
          postedAt: "2026-11-14T10:00:00.000Z",
          salaryText: "€95,000 - €115,000",
          salaryMin: 95000,
          salaryMax: 115000,
          salaryCurrency: "EUR",
          seniority: "Senior",
          employmentType: "Full-time",
          summary:
            "Second Shortlisted job with writerReview Changes for tab persistence verification.",
          description: buildDescription(902),
        },
        {
          title: LONG_STRESS_TITLES[2], // 110 chars
          company: "Aurora Systems",
          location: "Remote (Europe)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/stale-3`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/3`,
          sourceId: "dogfood-special",
          sourceLabel: "aurora.example.test",
          sourceJobId: "dogfood-stale-3",
          postedAt: "2026-11-13T10:00:00.000Z",
          salaryText: "€120,000 - €145,000",
          salaryMin: 120000,
          salaryMax: 145000,
          salaryCurrency: "EUR",
          seniority: "Principal",
          employmentType: "Full-time",
          summary:
            "Third Shortlisted job carrying a stale queued draft + sibling Aurora Systems employer Needs you notice.",
          description: buildDescription(903),
        },
      ],
    });
    const [kitchenSinkJobId, changesSecondJobId, staleQueuedJobId] =
      specialShortlisted.ids as [number, number, number];

    store.setFit([
      {
        id: kitchenSinkJobId,
        score: 99,
        summary: "Strong technical overlap; verify Berlin work authorization.",
        reasons: ["Direct desktop & Electron experience", "TypeScript lead"],
        gaps: ["Requires local Germany work permit"],
      },
      {
        id: changesSecondJobId,
        score: 98,
        summary: "Excellent match for remote frontend architecture.",
        reasons: ["React & TypeScript depth", "Remote Europe aligned"],
        gaps: [],
      },
      {
        id: staleQueuedJobId,
        score: 97,
        summary: "Strong systems background; draft needs refresh after profile update.",
        reasons: ["SQLite & desktop runtime expertise", "Remote Europe aligned"],
        gaps: [],
      },
    ]);

    // Add explicit eligibility warning metadata to Job 1 (`fit_json` + `facts_json`)
    store
      .sql(
        `UPDATE job_details
         SET fit_json = ?,
             facts_json = ?
         WHERE job_id = ?`,
      )
      .run(
        JSON.stringify({
          summary: "Strong technical overlap; verify Berlin work authorization.",
          reasons: ["Direct desktop & Electron experience", "TypeScript lead"],
          gaps: ["Requires local Germany work permit"],
          eligibility: {
            assessment: "incompatible",
            explanation:
              "This listing states candidates must already hold unrestricted German work authorization and commute to the Berlin office three days per week, which conflicts with your Lisbon remote profile.",
          },
        }),
        JSON.stringify({
          employerPageLocation: {
            pageUrl: `${replicaOrigin}/greenhouse/jobs/kitchen-sink-1`,
            quote:
              "Berlin, Germany (Hybrid 3 days/week) — unrestricted German work authorization required.",
            eligibilityNote:
              "This listing states candidates must already hold unrestricted German work authorization and commute to the Berlin office three days per week, which conflicts with your Lisbon remote profile.",
          },
        }),
        kitchenSinkJobId,
      );

    // Move extra shortlisted jobs FIRST so their stage_at is earlier than special rows
    if (extraShortlistedIds.length > 0) {
      store.moveJobs({
        selection: { ids: extraShortlistedIds },
        to: "shortlisted",
      });
    }
    store.moveJobs({
      selection: {
        ids: [kitchenSinkJobId, changesSecondJobId, staleQueuedJobId],
      },
      to: "shortlisted",
    });

    const kitchenSinkDraft = buildTailoredDraft(kitchenSinkJobId, {
      id: "draft_dogfood_kitchen_sink",
      headline: "Frontend Desktop Engineer — Electron & TypeScript",
      summaryText:
        "Frontend desktop engineer who architects fast local-first Electron applications, SQLite persistence layers, and resilient TypeScript UI systems.",
      bulletText:
        "Architected responsive Electron + SQLite workflows sustaining sub-16ms interactions under heavy background sync.",
      assumption:
        "Emphasized cross-platform Electron and TypeScript core desktop ownership based on your Staff Frontend Engineer scope at Northwind Studio.",
    });
    const changesSecondDraft = buildTailoredDraft(changesSecondJobId, {
      id: "draft_dogfood_changes_2",
      headline: "Senior Frontend Architect",
      summaryText:
        "Frontend architect focused on accessible React design systems, fast virtualized lists, and zero-jank desktop shells.",
      bulletText:
        "Built accessible React component architecture and keyboard-first triage workflows across 20,000+ rows.",
      assumption:
        "Framed design-system work around Tether Operations Limited's multi-workspace frontend requirements.",
    });
    const staleQueuedDraft = buildTailoredDraft(staleQueuedJobId, {
      id: "draft_dogfood_stale_3",
      headline: "Principal Distributed Systems Engineer",
      summaryText:
        "Systems engineer designing resilient local-first persistence and background job schedulers.",
      bulletText:
        "Engineered concurrent local SQLite job queues and deterministic retry recovery.",
      assumption:
        "Highlighted distributed systems ownership from Northwind Studio architecture projects.",
      status: "stale",
      staleReason: "Profile details changed since this draft was written.",
    });

    // Reusable base draft template for fast bulk shortlisted seeding
    const sampleReadyDraftJson = JSON.stringify(changesSecondDraft);
    const sampleAggressiveDraftJson = JSON.stringify(kitchenSinkDraft);
    const sampleStaleDraftJson = JSON.stringify(staleQueuedDraft);

    store.transaction(() => {
      const insertResumeStmt = store.sql(
        `INSERT OR REPLACE INTO resumes
           (job_id, level, state, updated_at, error, recoverable_read, posting_result_json, draft_json, previous_json, approved_at, pdf_path)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL)`,
      );
      const updateStageAtStmt = store.sql(
        `UPDATE jobs SET stage = ?, stage_at = ? WHERE id = ?`,
      );

      // Pin kitchen-sink jobs at the very top of Shortlisted
      updateStageAtStmt.run("shortlisted", nowMs + 30_000, kitchenSinkJobId);
      updateStageAtStmt.run("shortlisted", nowMs + 20_000, changesSecondJobId);
      updateStageAtStmt.run("shortlisted", nowMs + 10_000, staleQueuedJobId);

      // Job 1: Aggressive draft (unapproved -> Aggressive review banner + Changes + clickable preview!)
      insertResumeStmt.run(
        kitchenSinkJobId,
        "aggressive",
        "ready",
        nowMs + 30_000,
        null,
        0,
        JSON.stringify(kitchenSinkDraft),
        null,
      );

      // Job 2: Tailored draft with Changes
      insertResumeStmt.run(
        changesSecondJobId,
        "tailored",
        "ready",
        nowMs + 20_000,
        null,
        0,
        JSON.stringify(changesSecondDraft),
        null,
      );

      // Job 3: Stale queued draft (exercising staleReason + queued resume banner/state)
      insertResumeStmt.run(
        staleQueuedJobId,
        "tailored",
        "queued",
        nowMs + 10_000,
        null,
        0,
        sampleStaleDraftJson,
        null,
      );

      // Job 1: 4-line Stop Reason banner (failed application on the shortlisted job)
      const fourLineStopReason = [
        "Stopped before submitting on Aurora Systems Careers (Greenhouse).",
        "Line 2: Required custom work-authorization confirmation did not match saved profile facts.",
        "Line 3: Form validation also flagged missing Germany office relocation acknowledgement.",
        "Line 4: Review the work eligibility note above or edit your draft before retrying.",
      ].join("\n");
      store
        .sql(
          `INSERT INTO applications
             (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, error)
           VALUES (?, 'confirm_before_submit', 'failed', 1, ?, ?, NULL, ?)`,
        )
        .run(kitchenSinkJobId, BASE_MS, BASE_MS + 6_000, fourLineStopReason);
      expectStatus(kitchenSinkJobId, "failed");

      // Bulk shortlisted mix (for `scale`, `needs-you-storm`, `daily-run`):
      // Mix of ready/tailored, approved, aggressive, light, queued-writing, stale-queued, and failed reads!
      let mixedHistoryAggressiveSeeded = 0;
      const insertHistoricalStopStmt = store.sql(
        `INSERT INTO applications
           (job_id, mode, state, disposition, attempt, queued_at, updated_at, submitted_at, error)
         VALUES (?, 'confirm_before_submit', 'stopped', ?, 1, ?, ?, NULL, ?)`,
      );
      for (let i = 0; i < extraShortlistedIds.length; i += 1) {
        const jobId = extraShortlistedIds[i]!;
        const ts = BASE_MS - (i + 1) * 60_000;
        const mod = i % 10;
        if (mod < 3) {
          // Ready tailored draft awaiting review
          updateStageAtStmt.run("shortlisted", ts, jobId);
          insertResumeStmt.run(
            jobId,
            "tailored",
            "ready",
            ts,
            null,
            0,
            sampleReadyDraftJson,
            null,
          );
        } else if (mod < 5) {
          // Approved resume (stage = 'resume')
          updateStageAtStmt.run("resume", ts, jobId);
          insertResumeStmt.run(
            jobId,
            i % 2 === 0 ? "tailored" : "original",
            "ready",
            ts,
            null,
            0,
            i % 2 === 0 ? sampleReadyDraftJson : null,
            ts,
          );
          if (reapprovedSkippedJobId === null) {
            // Seed a re-approved job with an older Needs you skip so bulk-apply
            // eligibility after re-approval is durably exercised in dogfood.
            const earlierSkipAt = ts - 86_400_000;
            insertHistoricalStopStmt.run(
              jobId,
              "skipped",
              earlierSkipAt,
              earlierSkipAt,
              "Skipped in Needs you.",
            );
            expectStatus(jobId, "stopped");
            reapprovedSkippedJobId = jobId;
          }
        } else if (mod === 5 || mod === 6) {
          // Aggressive unapproved draft; seed 2 mixed-history re-shortlisted rows
          // (older stopped/skipped + older not_sent) so SHORTLIST_STATUS / Home counts
          // always cover Bug #6.
          updateStageAtStmt.run("shortlisted", ts, jobId);
          insertResumeStmt.run(
            jobId,
            "aggressive",
            "ready",
            ts,
            null,
            0,
            sampleAggressiveDraftJson,
            null,
          );
          if (mixedHistoryAggressiveSeeded < 2) {
            const earlierAt = ts - 86_400_000;
            if (mixedHistoryAggressiveSeeded === 0) {
              insertHistoricalStopStmt.run(
                jobId,
                "skipped",
                earlierAt,
                earlierAt,
                "Skipped in Needs you.",
              );
            } else {
              insertHistoricalStopStmt.run(
                jobId,
                null,
                earlierAt,
                earlierAt,
                "You reported that this application was not sent.",
              );
            }
            expectStatus(jobId, "stopped");
            mixedHistoryAggressiveSeeded += 1;
          }
        } else if (mod === 7) {
          // Light ready draft
          updateStageAtStmt.run("shortlisted", ts, jobId);
          insertResumeStmt.run(
            jobId,
            "light",
            "ready",
            ts,
            null,
            0,
            sampleReadyDraftJson,
            null,
          );
        } else if (mod === 8) {
          // Queued resume (mix of fresh queued + stale queued) for active background writing!
          updateStageAtStmt.run("shortlisted", ts, jobId);
          insertResumeStmt.run(
            jobId,
            "tailored",
            "queued",
            ts,
            null,
            0,
            i % 20 === 8 ? sampleStaleDraftJson : null,
            null,
          );
        } else {
          // Recoverable failed posting read
          updateStageAtStmt.run("shortlisted", ts, jobId);
          insertResumeStmt.run(
            jobId,
            "tailored",
            "failed",
            ts,
            "Posting page returned temporary timeout; recheck to finish writing.",
            1,
            null,
            null,
          );
        }
      }

      // Seed 1 orphaned `writing` resume stub on a `hidden` job so startup
      // `requeue()` (Bug #4) must prune it before Gate F verifies DB hygiene.
      if (hiddenIds.length > 0) {
        insertResumeStmt.run(
          hiddenIds[0]!,
          "tailored",
          "writing",
          BASE_MS - 3_600_000,
          null,
          0,
          null,
          null,
        );
      }
    });

    // -------------------------------------------------------------------------
    // Core Applications scenario jobs across all stages + Aurora sibling blocker
    // + Needs you + Uncertain sends
    // -------------------------------------------------------------------------
    const appScenarioJobs = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Frontend Platform Engineer (Active Applying)",
          company: "Meridian Cloud",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/slowgrove/jobs/2`,
          applyUrl: `${replicaOrigin}/slowgrove/apply/2`,
          sourceId: "dogfood-apps",
          sourceLabel: "meridian.example.test",
          sourceJobId: "dogfood-app-applying",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary:
            "Active applying application for Resume + Open browser controls.",
          description: buildDescription(910),
        },
        {
          title: LONG_STRESS_TITLES[1], // 69 chars
          company: MULTI_WORD_EMPLOYERS[0], // "Tether Operations Limited"
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/applied-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/4`,
          sourceId: "dogfood-apps",
          sourceLabel: "vesper.example.test",
          sourceJobId: "dogfood-app-applied",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Submitted application awaiting reply.",
          description: buildDescription(911),
        },
        {
          title: LONG_STRESS_TITLES[0], // 51 chars
          company: MULTI_WORD_EMPLOYERS[1], // "Northwind Cloud Infrastructure Holdings"
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/assessment-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/5`,
          sourceId: "dogfood-apps",
          sourceLabel: "cobalt.example.test",
          sourceJobId: "dogfood-app-assessment",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Application in Assessment stage.",
          description: buildDescription(912),
        },
        {
          title: "Lead Desktop Engineer (Interview)",
          company: "Harbor Software",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/interview-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/6`,
          sourceId: "dogfood-apps",
          sourceLabel: "harbor.example.test",
          sourceJobId: "dogfood-app-interview",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Lead",
          employmentType: "Full-time",
          summary: "Application in Interview stage.",
          description: buildDescription(913),
        },
        {
          title: "Principal UI Engineer (Offer)",
          company: "Lumen Works",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/offer-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/7`,
          sourceId: "dogfood-apps",
          sourceLabel: "lumen.example.test",
          sourceJobId: "dogfood-app-offer",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Principal",
          employmentType: "Full-time",
          summary: "Application in Offer stage.",
          description: buildDescription(914),
        },
        {
          title: "Product Systems Engineer (Needs You Questions)",
          company: "Redwood Analytics",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/needs-you-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/8`,
          sourceId: "dogfood-apps",
          sourceLabel: "redwood.example.test",
          sourceJobId: "dogfood-app-needs-you-1",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Application waiting on Needs you answers.",
          description: buildDescription(915),
        },
        {
          title: "Design Systems Lead (Needs You Browser Step)",
          company: "Kestrel Digital",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/workday/jobs/needs-you-2`,
          applyUrl: `${replicaOrigin}/workday/apply/1`,
          sourceId: "dogfood-apps",
          sourceLabel: "kestrel.example.test",
          sourceJobId: "dogfood-app-needs-you-2",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Lead",
          employmentType: "Full-time",
          summary: "Application waiting on browser sign-in step.",
          description: buildDescription(916),
        },
        {
          title: "Full-Stack Engineer (Uncertain Send — Checked)",
          company: "Pinecone Health",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/uncertain-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/9`,
          sourceId: "dogfood-apps",
          sourceLabel: "pinecone.example.test",
          sourceJobId: "dogfood-app-uncertain-1",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Uncertain send row 1 (already AI-checked).",
          description: buildDescription(917),
        },
        {
          title: "Frontend Infrastructure Engineer (Uncertain Send — Unchecked)",
          company: "Boreal Systems",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/uncertain-2`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/10`,
          sourceId: "dogfood-apps",
          sourceLabel: "boreal.example.test",
          sourceJobId: "dogfood-app-uncertain-2",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Uncertain send row 2 (unchecked).",
          description: buildDescription(918),
        },
        {
          title: "Senior Backend Platform Engineer — Aurora Sibling",
          company: "Aurora Systems",
          location: "Berlin, Germany",
          workModes: ["hybrid"],
          url: `${replicaOrigin}/greenhouse/jobs/aurora-sibling-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/3`,
          sourceId: "dogfood-apps",
          sourceLabel: "aurora.example.test",
          sourceJobId: "dogfood-app-aurora-sibling-1",
          postedAt: BASE_ISO,
          salaryText: "€105,000 - €125,000",
          salaryMin: 105000,
          salaryMax: 125000,
          salaryCurrency: "EUR",
          seniority: "Senior",
          employmentType: "Full-time",
          summary:
            "Sibling Aurora Systems role holding an unresolved Needs you item so Shortlisted kitchen-sink job exercises the employerNeedsYou banner.",
          description: buildDescription(919),
        },
        {
          title: "Staff Frontend Engineer (Heard Back)",
          company: "Quarry Data",
          location: "Remote (Europe)",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/replied-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/4`,
          sourceId: "dogfood-apps",
          sourceLabel: "quarry.example.test",
          sourceJobId: "dogfood-app-replied-1",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Staff",
          employmentType: "Full-time",
          summary: "Application in Heard back (replied) stage.",
          description: buildDescription(920),
        },
        {
          title: "Frontend Engineer (Rejected)",
          company: "Driftwood Labs",
          location: "Remote",
          workModes: ["remote"],
          url: `${replicaOrigin}/greenhouse/jobs/rejected-1`,
          applyUrl: `${replicaOrigin}/greenhouse/apply/5`,
          sourceId: "dogfood-apps",
          sourceLabel: "driftwood.example.test",
          sourceJobId: "dogfood-app-rejected-1",
          postedAt: BASE_ISO,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: "Senior",
          employmentType: "Full-time",
          summary: "Application in Rejected stage.",
          description: buildDescription(921),
        },
      ],
    });

    const [
      applyingJobId,
      appliedJobId,
      assessmentJobId,
      interviewJobId,
      offerJobId,
      needsYouQJobId,
      needsYouStepJobId,
      uncertainCheckedJobId,
      uncertainUncheckedJobId,
      auroraSiblingJobId,
      repliedJobId,
      rejectedJobId,
    ] = appScenarioJobs.ids;

    store.moveJobs({
      selection: { ids: appScenarioJobs.ids },
      to: "shortlisted",
    });
    approveOriginalResumesForTests(store, appScenarioJobs.ids);
    store.setStage(appScenarioJobs.ids, "resume");

    // Also seed extra storm/scale sibling-company Needs you jobs when preset asks for them
    const stormExtraJobs: FoundJob[] = [];
    for (let i = 0; i < cfg.extraNeedsYou; i += 1) {
      const company = STORM_EMPLOYERS[i % STORM_EMPLOYERS.length]!;
      const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      stormExtraJobs.push({
        title: `${TITLES[(i + 3) % TITLES.length]} — ${company} #${i + 1}`,
        company,
        location: PLACES[i % PLACES.length]!.label,
        workModes: [PLACES[i % PLACES.length]!.workMode],
        url: `${replicaOrigin}/greenhouse/jobs/storm-ny-${i + 1}`,
        applyUrl: `${replicaOrigin}/greenhouse/apply/${1 + (i % 10)}`,
        sourceId: "dogfood-storm",
        sourceLabel: `${slug}.example.test`,
        sourceJobId: `dogfood-storm-ny-${i + 1}`,
        postedAt: BASE_ISO,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: "Senior",
        employmentType: "Full-time",
        summary: `Needs you blocker role ${i + 1} at ${company}.`,
        description: buildDescription(1200 + i, true),
      });
    }
    const stormUncertainJobs: FoundJob[] = [];
    for (let i = 0; i < cfg.extraUncertain; i += 1) {
      const company = COMPANIES[(i + 15) % COMPANIES.length]!;
      stormUncertainJobs.push({
        title: `${TITLES[(i + 7) % TITLES.length]} (Uncertain #${i + 3})`,
        company,
        location: "Remote (Europe)",
        workModes: ["remote"],
        url: `${replicaOrigin}/greenhouse/jobs/storm-uncertain-${i + 3}`,
        applyUrl: `${replicaOrigin}/greenhouse/apply/${1 + (i % 10)}`,
        sourceId: "dogfood-storm",
        sourceLabel: "uncertain.example.test",
        sourceJobId: `dogfood-storm-uncertain-${i + 3}`,
        postedAt: BASE_ISO,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: "Senior",
        employmentType: "Full-time",
        summary: `Uncertain send ${i + 3} at ${company}.`,
        description: buildDescription(1400 + i, true),
      });
    }

    const stormNySaved = stormExtraJobs.length
      ? store.saveFoundJobs({ searchId: null, jobs: stormExtraJobs })
      : { ids: [] as number[] };
    const stormUncertainSaved = stormUncertainJobs.length
      ? store.saveFoundJobs({ searchId: null, jobs: stormUncertainJobs })
      : { ids: [] as number[] };

    const allExtraAppJobIds = [
      ...extraApplicationIds,
      ...stormNySaved.ids,
      ...stormUncertainSaved.ids,
    ];
    if (allExtraAppJobIds.length > 0) {
      store.moveJobs({
        selection: { ids: allExtraAppJobIds },
        to: "shortlisted",
      });
      approveOriginalResumesForTests(store, allExtraAppJobIds);
      store.setStage(allExtraAppJobIds, "resume");
    }

    let applyingAppId = 0;
    const uncertainAppIds: number[] = [];
    const needsYouTaskIds: number[] = [];
    let totalApplicationsInserted = 1; // already inserted kitchenSink failed app
    let seededScheduleEvents = 0;
    let seededScheduleUndated = 0;

    const insertAppStmt = store.sql(
      `INSERT INTO applications
         (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, error, submission_outcome_id, submission_outcome_json, daily_run_owned)
       VALUES (?, 'confirm_before_submit', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertTrackerStmt = store.sql(
      `INSERT OR REPLACE INTO tracker
         (job_id, status, status_at, status_source, applied_at)
       VALUES (?, ?, ?, 'manual', ?)`,
    );
    const updateJobAppliedStmt = store.sql(
      `UPDATE jobs SET stage = 'applied', stage_at = ? WHERE id = ?`,
    );
    const insertNeedsYouStmt = store.sql(
      `INSERT INTO needs_you
         (kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at, page_url, question_employer_key)
       VALUES (?, ?, 'PT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const linkNeedsYouStmt = store.sql(
      `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id)
       VALUES (?, 1, ?, ?)`,
    );

    const insertApp = (
      jobId: number,
      state: string,
      opts: {
        attempt?: number;
        queuedAt?: number;
        updatedAt?: number;
        submittedAt?: number | null;
        error?: string | null;
        outcomeId?: string | null;
        outcomeJson?: string | null;
        dailyRunOwned?: number;
      } = {},
    ): number => {
      const res = insertAppStmt.run(
        jobId,
        state,
        opts.attempt ?? 1,
        opts.queuedAt ?? BASE_MS,
        opts.updatedAt ?? BASE_MS + 1000,
        opts.submittedAt ?? null,
        opts.error ?? null,
        opts.outcomeId ?? null,
        opts.outcomeJson ?? null,
        opts.dailyRunOwned ?? 0,
      );
      totalApplicationsInserted += 1;
      expectStatus(jobId, state);
      return Number(res.lastInsertRowid);
    };

    const dailyRunAppIds: number[] = [];

    store.transaction(() => {
      // 1) Leave Meridian Cloud (`applyingJobId`, stage='resume', approved original resume,
      // slowgrove/apply/2) ready for Gate B1 to queue via `applyJobs` right when Applications
      // is inspected so it never drains during Gate A.
      applyingAppId = 0;

      // 2) Core submitted tracker rows across every stage
      const submittedStages: Array<[number, string]> = [
        [appliedJobId!, "applied"],
        [repliedJobId!, "replied"],
        [assessmentJobId!, "assessment"],
        [interviewJobId!, "interview"],
        [offerJobId!, "offer"],
        [rejectedJobId!, "rejected"],
      ];
      for (const [idx, [jobId, trackerStatus]] of submittedStages.entries()) {
        const appliedAt = nowMs - (idx + 1) * 3_600_000;
        const appId = insertApp(jobId, "submitted", {
          attempt: 1,
          queuedAt: appliedAt - 600_000,
          updatedAt: appliedAt,
          submittedAt: appliedAt,
        });
        insertTrackerStmt.run(jobId, trackerStatus, appliedAt, appliedAt);
        updateJobAppliedStmt.run(appliedAt, jobId);
        if (idx < 3) dailyRunAppIds.push(appId);
      }

      // 3) Core Needs you rows:
      // - Redwood Analytics: uppercase YES/NO choice (NEWEST opened_at so Gate B3 always finds it immediately!)
      // - Kestrel Digital: browser sign-in step
      // - Aurora Systems sibling: distinct employer blocker (NOT affected by answering Redwood EU work auth!)
      const needsYouQAppId = insertApp(needsYouQJobId!, "needs_you", {
        attempt: 1,
        updatedAt: nowMs - 1_000,
        error: "Waiting for your answer on Redwood Analytics.",
      });
      const needsYouStepAppId = insertApp(needsYouStepJobId!, "needs_you", {
        attempt: 1,
        updatedAt: nowMs - 2_000,
        error: "Waiting for sign-in on Kestrel Digital.",
      });
      const auroraSiblingAppId = insertApp(auroraSiblingJobId!, "needs_you", {
        attempt: 1,
        updatedAt: nowMs - 3_000,
        error:
          "Waiting for Aurora Systems security-clearance verification before sibling roles proceed.",
      });

      const taskYesNo = Number(
        insertNeedsYouStmt.run(
          "question",
          "dogfood:eu_work_auth",
          replicaOrigin,
          "Do you have valid work authorization in the EU?",
          "eu work auth",
          1,
          "choice",
          0,
          JSON.stringify(["YES", "NO"]),
          nowMs - 1_000,
          null,
          null,
        ).lastInsertRowid,
      );
      const taskText = Number(
        insertNeedsYouStmt.run(
          "question",
          "dogfood:notice_window",
          replicaOrigin,
          "What is your earliest available start date?",
          "earliest start date",
          1,
          "text",
          0,
          "[]",
          nowMs - 2_000,
          null,
          null,
        ).lastInsertRowid,
      );
      const taskBrowserStep = Number(
        insertNeedsYouStmt.run(
          "sign_in",
          "dogfood:kestrel_signin",
          replicaOrigin,
          "Sign in to Kestrel Digital to continue your application.",
          "kestrel sign in",
          0,
          "text",
          0,
          "[]",
          nowMs - 3_000,
          `${replicaOrigin}/workday/apply/1`,
          null,
        ).lastInsertRowid,
      );
      const taskAuroraSibling = Number(
        insertNeedsYouStmt.run(
          "question",
          "dogfood:aurora_clearance_check",
          replicaOrigin,
          "Do you currently hold EU/NATO security clearance for Aurora Systems?",
          "aurora security clearance",
          0,
          "text",
          0,
          "[]",
          nowMs - 4_000,
          null,
          normalizeEmployerKey("Aurora Systems") || "aurora systems",
        ).lastInsertRowid,
      );
      needsYouTaskIds.push(
        taskYesNo,
        taskText,
        taskBrowserStep,
        taskAuroraSibling,
      );

      linkNeedsYouStmt.run(needsYouQAppId, "eu_work_auth", taskYesNo);
      linkNeedsYouStmt.run(needsYouQAppId, "notice_window", taskText);
      linkNeedsYouStmt.run(needsYouStepAppId, "sign_in_gate", taskBrowserStep);
      linkNeedsYouStmt.run(
        auroraSiblingAppId,
        "aurora_clearance",
        taskAuroraSibling,
      );

      // 4) Two adjacent core Check uncertain sends rows (Row 1 AI-checked, Row 2 unchecked)
      const insertSendKeyStmt = store.sql(
        `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
         VALUES (?, ?, ?, ?)`,
      );
      const insertSendOutcomeStmt = store.sql(
        `INSERT INTO send_outcomes (id, job_id, value)
         VALUES (?, ?, ?)`,
      );
      const attachAppOutcomeStmt = store.sql(
        `UPDATE applications
         SET submission_outcome_id = ?, submission_outcome_json = ?
         WHERE id = ?`,
      );

      const seedUncertainSendApplication = ({
        jobId,
        key,
        dest,
        checked,
        queuedAt,
        updatedAt,
        error,
        earlierSend = false,
      }: {
        jobId: number;
        key: string;
        dest: string;
        checked: boolean;
        queuedAt?: number;
        updatedAt: number;
        error: string;
        /** The form was sent once before, a day earlier, and did not go in. */
        earlierSend?: boolean;
      }): number => {
        const attempt = earlierSend ? 2 : 1;
        const appId = insertApp(jobId, "uncertain", {
          attempt,
          ...(queuedAt !== undefined ? { queuedAt } : {}),
          updatedAt,
          error,
        });
        const parsedDest = new URL(dest);
        const destination = {
          origin: parsedDest.origin,
          safePath: parsedDest.pathname || "/",
        };
        const lineage = {
          preflightId: `preflight_${key}`,
          idempotencyKey: key,
          authorityEnvelopeId: `application_${appId}`,
          authorityRevision: 1,
          runId: `application_run_${appId}`,
          jobId: String(jobId),
          resultId: `application_${appId}_attempt_${attempt}`,
          applicationRecordId: `application_${appId}`,
        };
        if (earlierSend) {
          const sentAt = new Date(
            Date.parse(BASE_ISO) - 86_400_000,
          ).toISOString();
          const first = {
            ...lineage,
            preflightId: `preflight_${key}-first`,
            idempotencyKey: `${key}-first`,
            resultId: `application_${appId}_attempt_1`,
          };
          const firstReceipt = SubmissionOutcomeRecordSchema.parse({
            id: `outcome_${key}-first`,
            ...first,
            outcome: "not_submitted",
            attemptedAt: sentAt,
            verifiedAt: sentAt,
            evidence: [
              {
                id: `ev_${key}-first_1`,
                kind: "employer_site_state",
                observedAt: sentAt,
                destination,
                artifactRefId: null,
                summary:
                  "The employer page showed an error and kept the form open.",
              },
            ],
            retry: { eligible: true, blockReason: null },
          });
          const firstKey = SubmissionIdempotencyRecordSchema.parse({
            id: `send_key_${key}-first`,
            ...first,
            status: "resolved",
            revision: 1,
            createdAt: sentAt,
            updatedAt: sentAt,
            armedAt: sentAt,
            outcomeId: firstReceipt.id,
            outcome: "not_submitted",
            revokedAt: null,
          });
          insertSendKeyStmt.run(
            firstKey.id,
            firstKey.idempotencyKey,
            firstKey.preflightId,
            JSON.stringify(firstKey),
          );
          insertSendOutcomeStmt.run(
            firstReceipt.id,
            firstReceipt.jobId,
            JSON.stringify(firstReceipt),
          );
        }
        const receipt = SubmissionOutcomeRecordSchema.parse({
          id: `outcome_${key}`,
          ...lineage,
          outcome: "outcome_uncertain",
          attemptedAt: BASE_ISO,
          verifiedAt: null,
          evidence: [
            checked
              ? {
                  id: `ev_${key}_1`,
                  kind: "employer_site_state",
                  observedAt: BASE_ISO,
                  destination,
                  receiptCheck: {
                    automatic: false,
                    investigations: [
                      {
                        channel: "employer_site",
                        result: "inconclusive",
                        observedPage: destination,
                      },
                      {
                        channel: "mailbox",
                        result: "no_receipt_observed",
                      },
                    ],
                  },
                  artifactRefId: null,
                  summary:
                    "AI checked the employer portal and mailbox but could not confirm whether the submission was recorded.",
                }
              : {
                  id: `ev_${key}_1`,
                  kind: "employer_site_state",
                  observedAt: BASE_ISO,
                  destination,
                  artifactRefId: null,
                  summary:
                    "Submit button was pressed before the confirmation response finished.",
                },
          ],
          retry: {
            eligible: false,
            blockReason: "outcome_uncertain",
          },
          ...(checked
            ? {}
            : {
                browserAction: {
                  reason: "network_timeout",
                  detail:
                    "Submit button was pressed before the confirmation response finished.",
                  actionAttempted: true,
                  actionIssued: true,
                  actionCompleted: false,
                },
              }),
        });
        const keyRecord = SubmissionIdempotencyRecordSchema.parse({
          id: `send_key_${key}`,
          ...lineage,
          status: "outcome_uncertain",
          revision: 1,
          createdAt: BASE_ISO,
          updatedAt: BASE_ISO,
          armedAt: BASE_ISO,
          outcomeId: receipt.id,
          outcome: "outcome_uncertain",
          revokedAt: null,
        });
        const receiptJson = JSON.stringify(receipt);
        insertSendKeyStmt.run(
          keyRecord.id,
          keyRecord.idempotencyKey,
          keyRecord.preflightId,
          JSON.stringify(keyRecord),
        );
        insertSendOutcomeStmt.run(receipt.id, receipt.jobId, receiptJson);
        attachAppOutcomeStmt.run(receipt.id, receiptJson, appId);
        return appId;
      };

      const u1 = seedUncertainSendApplication({
        jobId: uncertainCheckedJobId!,
        key: "dogfood-uncertain-checked-1",
        dest: `${replicaOrigin}/greenhouse/apply/9`,
        checked: true,
        updatedAt: nowMs - 1_000,
        error: "Submission confirmation could not be verified automatically.",
      });
      const u2 = seedUncertainSendApplication({
        jobId: uncertainUncheckedJobId!,
        key: "dogfood-uncertain-unchecked-2",
        dest: `${replicaOrigin}/greenhouse/apply/10`,
        checked: false,
        updatedAt: nowMs - 2_000,
        error: "Submission timed out after pressing Submit.",
      });
      uncertainAppIds.push(u1, u2);

      // 5) Extra bulk Applications across EVERY pipeline stage (for `scale`, `needs-you-storm`, `daily-run`)
      // When `seedSchedule` is active (`scale`), reserve 8 active submitted applications for realistic
      // dated Schedule items (past due assessment, awaiting outcome interview, imminent & later today
      // interviews, tomorrow date-only assessment, mailbox-rescheduled interview, follow-up reminder,
      // future 18d interview + 2 completed past items) and keep the 3 core `assessment`/`interview`/`offer`
      // scenario roles undated so `Needs a date (3)` is crisp and realistic!
      const scheduleSlotStatuses: readonly string[] = [
        "assessment", // 0: past due assessment
        "interview", // 1: awaiting outcome past interview
        "interview", // 2: imminent today interview (+ completed past interview)
        "interview", // 3: later today interview (+ completed past assessment)
        "assessment", // 4: tomorrow date-only assessment
        "interview", // 5: mailbox-rescheduled interview (+3d)
        "replied", // 6: follow-up reminder (+4d, date-only)
        "interview", // 7: future interview (+18d)
      ];
      const scheduleSlotJobIds: number[] = [];
      const trackerDistribution = cfg.seedSchedule
        ? [
            "applied",
            "applied",
            "applied",
            "replied",
            "replied",
            "rejected",
            "rejected",
            "no_reply",
            "withdrawn",
          ]
        : [
            "applied",
            "applied",
            "applied",
            "replied",
            "replied",
            "assessment",
            "assessment",
            "interview",
            "interview",
            "offer",
            "rejected",
            "rejected",
            "no_reply",
            "withdrawn",
          ];
      const insertEmptyFormReadyDetailsStmt = store.sql(
        `INSERT OR REPLACE INTO application_details
           (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
         VALUES (?, 1, '{}', ?, ?, 'dogfood-digest')`,
      );
      const insertArchivedTrackerStmt = store.sql(
        `INSERT OR REPLACE INTO tracker (job_id, status, status_at, applied_at, archived_at)
         VALUES (?, 'not_sent', ?, NULL, ?)`,
      );
      const insertAnswerRunStmt = store.sql(
        `INSERT INTO application_answer_runs
           (application_id, task_id, origin, answered_attempt, queued_at, started_at, dismissed)
         VALUES (?, ?, 'reply', 1, ?, ?, 0)`,
      );
      for (let i = 0; i < extraApplicationIds.length; i += 1) {
        const jobId = extraApplicationIds[i]!;
        const ts = BASE_MS - (i + 1) * 1_800_000;
        const mod = i % 16;
        if (mod === 0) {
          // Ready for review in Applying
          const appId = insertApp(jobId, "ready", {
            queuedAt: ts - 300_000,
            updatedAt: ts,
            dailyRunOwned: cfg.seedDailyRun && i < 16 ? 1 : 0,
          });
          insertTrackerStmt.run(jobId, "applying", ts, null);
          if (emptyFormReadyJobId === null) {
            // Seed an error-free empty-form ready email-draft preparation so
            // Needs you badge/Workbench & Applications Ready parity stays locked.
            insertEmptyFormReadyDetailsStmt.run(
              appId,
              JSON.stringify({
                state: "ready",
                summary:
                  "Verified prepared Gmail draft with resume attached and left it ready to send.",
                detail:
                  "Verified prepared Gmail draft with resume attached and left it ready to send.",
              }),
              JSON.stringify({
                siteLabel: "JobBoard",
                pageUrl: `${replicaOrigin}/greenhouse/apply/1`,
                answers: [],
                observedFieldKeys: [],
                intermediateSaved: false,
                attachments: [],
                letter: null,
                waitingOnYou: [],
                preparedAt: new Date(ts).toISOString(),
              }),
            );
            emptyFormReadyJobId = jobId;
          }
          if (i < 16) dailyRunAppIds.push(appId);
        } else if (mod === 1) {
          if (archivedAnswerRunJobId === null && i >= 16) {
            // Seed an archived stopped application with an undismissed answer_run
            // so Needs you never surfaces archived jobs and Applications ?jobId=
            // auto-reveals Archived records.
            const archivedAppId = insertApp(jobId, "stopped", {
              queuedAt: ts - 300_000,
              updatedAt: ts,
              error: "You reported that this application was not sent.",
            });
            insertArchivedTrackerStmt.run(jobId, ts, ts + 60_000);
            expectStatus(jobId, "stopped", true);
            const resolvedTaskId = Number(
              insertNeedsYouStmt.run(
                "question",
                `dogfood:archived_answer_run_${jobId}`,
                replicaOrigin,
                "Confirm archived answer run isolation.",
                "confirm archived answer run isolation",
                0,
                "text",
                0,
                "[]",
                ts - 120_000,
                null,
                null,
              ).lastInsertRowid,
            );
            store
              .sql("UPDATE needs_you SET resolved_at = ? WHERE id = ?")
              .run(ts - 60_000, resolvedTaskId);
            insertAnswerRunStmt.run(
              archivedAppId,
              resolvedTaskId,
              ts - 60_000,
              ts - 30_000,
            );
            archivedAnswerRunJobId = jobId;
          } else {
            // Failed / Not sent
            insertApp(jobId, "failed", {
              queuedAt: ts - 300_000,
              updatedAt: ts,
              error: `Application form required manual verification on attempt 1 (role ${jobId}).`,
            });
            insertTrackerStmt.run(jobId, "not_sent", ts, null);
          }
        } else if (
          cfg.seedSchedule &&
          scheduleSlotJobIds.length < scheduleSlotStatuses.length
        ) {
          const slotIdx = scheduleSlotJobIds.length;
          const slotStatus = scheduleSlotStatuses[slotIdx]!;
          const appliedAt = nowMs - (slotIdx + 2) * 86_400_000;
          const appId = insertApp(jobId, "submitted", {
            queuedAt: appliedAt - 600_000,
            updatedAt: appliedAt,
            submittedAt: appliedAt,
          });
          insertTrackerStmt.run(jobId, slotStatus, appliedAt, appliedAt);
          updateJobAppliedStmt.run(appliedAt, jobId);
          scheduleSlotJobIds.push(jobId);
          if (i < 16) dailyRunAppIds.push(appId);
        } else if (
          cfg.seedSchedule &&
          submittedUndatedAssessmentJobId === null
        ) {
          // Seed an undated assessment already marked Submitted so Schedule
          // Needs a date keeps excluding settled assessments.
          const appliedAt = nowMs - 4 * 86_400_000;
          const statusAt = nowMs - 2 * 86_400_000;
          insertApp(jobId, "submitted", {
            queuedAt: appliedAt - 600_000,
            updatedAt: appliedAt,
            submittedAt: appliedAt,
          });
          insertTrackerStmt.run(jobId, "assessment", statusAt, appliedAt);
          updateJobAppliedStmt.run(appliedAt, jobId);
          store
            .sql(
              `INSERT INTO tracker_events
                 (job_id, kind, at, title, body, due_at, done_at, event_status, place, source)
               VALUES (?, 'assessment', ?, 'Personality assessment', 'Completed assessment; awaiting review.', NULL, ?, 'submitted', NULL, 'manual')`,
            )
            .run(jobId, nowMs - 3_600_000, nowMs - 3_600_000);
          submittedUndatedAssessmentJobId = jobId;
        } else {
          // Submitted tracker stage (Applied, Heard back, Assessment, Interview, Offer, Rejected, No reply, Withdrawn)
          const trackerStatus =
            trackerDistribution[i % trackerDistribution.length]!;
          const appId = insertApp(jobId, "submitted", {
            queuedAt: ts - 600_000,
            updatedAt: ts,
            submittedAt: ts,
          });
          insertTrackerStmt.run(jobId, trackerStatus, ts, ts);
          updateJobAppliedStmt.run(ts, jobId);
          if (i < 16) dailyRunAppIds.push(appId);
        }
      }

      // 5b) Realistic relative-time Schedule events (`scale` preset):
      // Every timestamp is anchored to `nowMs` at seed time so items never expire!
      if (cfg.seedSchedule && scheduleSlotJobIds.length === scheduleSlotStatuses.length) {
        const MINUTE_MS = 60_000;
        const HOUR_MS = 3_600_000;
        const DAY_MS = 86_400_000;
        const localMiddayOffsetDays = (offsetDays: number): number => {
          const d = new Date(nowMs);
          d.setDate(d.getDate() + offsetDays);
          d.setHours(12, 0, 0, 0);
          return d.getTime();
        };
        const tomorrowMidday = localMiddayOffsetDays(1);
        const in4DaysMidday = localMiddayOffsetDays(4);
        const threeDaysAgoMidday = localMiddayOffsetDays(-3);

        const insertTrackerEventStmt = store.sql(
          `INSERT INTO tracker_events
             (job_id, kind, at, title, body, due_at, done_at, place, source, reply_source, due_at_precision, previous_due_at, rescheduled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        const scheduleItems: Array<{
          jobId: number;
          kind: "interview" | "assessment" | "reminder";
          at: number;
          title: string;
          body: string | null;
          dueAt: number;
          doneAt: number | null;
          place: string | null;
          source: "manual" | "mailbox";
          dueAtPrecision: "day" | null;
          previousDueAt: number | null;
          rescheduledAt: number | null;
        }> = [
          // 1. Past due assessment
          {
            jobId: scheduleSlotJobIds[0]!,
            kind: "assessment",
            at: nowMs - 3 * DAY_MS,
            title: "Frontend take-home challenge",
            body: "Build a keyboard-accessible data grid and share the workspace link.",
            dueAt: onTheHour(nowMs - 18 * HOUR_MS),
            doneAt: null,
            place: "https://codesandbox.io/s/example-takehome",
            source: "mailbox",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 2. Awaiting outcome past interview
          {
            jobId: scheduleSlotJobIds[1]!,
            kind: "interview",
            at: nowMs - 4 * DAY_MS,
            title: "Hiring manager conversation",
            body: "Discussed Electron runtime architecture and team roadmap.",
            dueAt: onTheHour(nowMs - 22 * HOUR_MS),
            doneAt: null,
            place: "https://meet.example.test/hm-chat",
            source: "manual",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 3. Imminent today interview (+35m: exercises accented Join ↗ + in ~35 min cue)
          {
            jobId: scheduleSlotJobIds[2]!,
            kind: "interview",
            at: nowMs - 2 * DAY_MS,
            title: "Technical pairing session",
            body: "Live TypeScript and desktop performance debugging session.",
            dueAt: nowMs + 35 * MINUTE_MS,
            doneAt: null,
            place: "https://zoom.example.test/j/123456",
            source: "manual",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 4. Later today interview (+4h, mailbox)
          {
            jobId: scheduleSlotJobIds[3]!,
            kind: "interview",
            at: nowMs - 2 * DAY_MS,
            title: "System design interview",
            body: "Local-first storage architecture and SQLite query design.",
            dueAt: onTheHour(nowMs + 4 * HOUR_MS),
            doneAt: null,
            place: "https://meet.example.test/sys-design",
            source: "mailbox",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 5. Date-only assessment tomorrow (exercises Due {Day} with zero fake clock time)
          {
            jobId: scheduleSlotJobIds[4]!,
            kind: "assessment",
            at: nowMs - 2 * DAY_MS,
            title: "Architecture design brief",
            body: "Submit written architecture trade-off memo.",
            dueAt: tomorrowMidday,
            doneAt: null,
            place: "https://docs.example.test/brief",
            source: "manual",
            dueAtPrecision: "day",
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 6. Mailbox-rescheduled interview in 3 days (exercises Moved from ...)
          {
            jobId: scheduleSlotJobIds[5]!,
            kind: "interview",
            at: nowMs - 5 * DAY_MS,
            title: "Staff engineering panel",
            body: "Moved by recruiting team to fit panel availability.",
            dueAt: onTheHour(nowMs + 3 * DAY_MS),
            doneAt: null,
            place: "https://zoom.example.test/j/rescheduled",
            source: "mailbox",
            dueAtPrecision: null,
            previousDueAt: onTheHour(nowMs + 2 * DAY_MS),
            rescheduledAt: nowMs - 2 * HOUR_MS,
          },
          // 7. Follow-up reminder in 4 days (date-only)
          {
            jobId: scheduleSlotJobIds[6]!,
            kind: "reminder",
            at: nowMs - DAY_MS,
            title: "Follow up on next-round timing",
            body: "Check in with the recruiter if interview dates have not arrived.",
            dueAt: in4DaysMidday,
            doneAt: null,
            place: null,
            source: "manual",
            dueAtPrecision: "day",
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 8. Future interview in 18 days (>2-week visibility & month navigation)
          {
            jobId: scheduleSlotJobIds[7]!,
            kind: "interview",
            at: nowMs - DAY_MS,
            title: "Founder culture & vision chat",
            body: "Final conversation with co-founders on product roadmap.",
            dueAt: onTheHour(nowMs + 18 * DAY_MS),
            doneAt: null,
            place: "https://meet.example.test/founder",
            source: "manual",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 9a. Completed past interview (Past tab)
          {
            jobId: scheduleSlotJobIds[2]!,
            kind: "interview",
            at: nowMs - 6 * DAY_MS,
            title: "Initial recruiter screen",
            body: "Aligned on staff frontend scope, remote location, and timeline.",
            dueAt: onTheHour(nowMs - 3 * DAY_MS - 2 * HOUR_MS),
            doneAt: nowMs - 3 * DAY_MS,
            place: "https://meet.example.test/recruiter-screen",
            source: "mailbox",
            dueAtPrecision: null,
            previousDueAt: null,
            rescheduledAt: null,
          },
          // 9b. Completed past assessment (Past tab)
          {
            jobId: scheduleSlotJobIds[3]!,
            kind: "assessment",
            at: nowMs - 7 * DAY_MS,
            title: "Code review exercise",
            body: "Completed asynchronous pull request review ahead of panel.",
            dueAt: threeDaysAgoMidday,
            doneAt: nowMs - 3 * DAY_MS,
            place: "https://docs.example.test/code-review",
            source: "manual",
            dueAtPrecision: "day",
            previousDueAt: null,
            rescheduledAt: null,
          },
        ];

        for (const item of scheduleItems) {
          insertTrackerEventStmt.run(
            item.jobId,
            item.kind,
            item.at,
            item.title,
            item.body,
            item.dueAt,
            item.doneAt,
            item.place,
            item.source,
            item.source === "mailbox" ? "mailbox" : null,
            item.dueAtPrecision,
            item.previousDueAt,
            item.rescheduledAt,
          );
          seededScheduleEvents += 1;
        }
      }

      // What the employer asks for, read before an interview (Live Assistant › The job)
      const saveFacts = store.sql(
        `UPDATE job_details SET facts_json = ? WHERE job_id = ?`,
      );
      for (const jobId of scheduleSlotJobIds)
        saveFacts.run(
          JSON.stringify({
            minimumQualifications: [
              "4+ years building web products with TypeScript and React",
              "Strong SQL, including reading query plans and choosing the right indexes for tables with many millions of rows",
              "Experience running services in production",
            ],
            preferredQualifications: ["Experience with event queues"],
            responsibilities: [
              "Own the order import service from design to operation",
              "Review code and help two junior engineers grow",
            ],
          }),
          jobId,
        );

      // Count active undated interview/assessment/offer roles (exact 3 on `scale` & `quick`)
      seededScheduleUndated = Number(
        (
          store
            .sql(
              `SELECT COUNT(*) AS n
               FROM tracker t
               WHERE t.archived_at IS NULL
                 AND t.status IN ('interview', 'assessment', 'offer')
                 AND NOT EXISTS (
                   SELECT 1 FROM tracker_events e
                   WHERE e.job_id = t.job_id
                     AND e.kind IN ('interview', 'assessment', 'reminder')
                     AND e.due_at IS NOT NULL
                     AND e.done_at IS NULL
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM tracker_events e
                   WHERE e.job_id = t.job_id
                     AND e.kind = t.status
                     AND (e.done_at IS NOT NULL OR e.event_status IN ('submitted', 'completed', 'passed', 'failed', 'cancelled'))
                     AND e.at >= t.status_at
                 )`,
            )
            .get() as { n: number }
        ).n,
      );

      // 6) Extra bulk Needs you items (multi-job sibling blockers, YES/NO, multi-choice, text, number, sign-in, captcha, mfa)
      const sharedEmployerTaskMap = new Map<string, number>();
      const questionTemplates: Array<{
        kind: "question" | "sign_in" | "captcha" | "mfa" | "other";
        input: "text" | "boolean" | "choice" | "number";
        multiple: number;
        options: string[];
        prompt: (company: string, idx: number) => string;
      }> = [
        {
          kind: "question",
          input: "choice",
          multiple: 0,
          options: ["YES", "NO"],
          prompt: (c) =>
            `Will you now or in the future require visa sponsorship at ${c}?`,
        },
        {
          kind: "question",
          input: "boolean",
          multiple: 0,
          options: ["Yes", "No"],
          prompt: (c) =>
            `Are you comfortable working overlapping CET core hours with ${c}?`,
        },
        {
          kind: "question",
          input: "choice",
          multiple: 1,
          options: ["TypeScript", "React", "Electron", "SQLite", "Rust"],
          prompt: (c) =>
            `Which primary technologies have you shipped in production for ${c}?`,
        },
        {
          kind: "question",
          input: "number",
          multiple: 0,
          options: [],
          prompt: (c) =>
            `How many years of production TypeScript experience do you have for ${c}?`,
        },
        {
          kind: "question",
          input: "text",
          multiple: 0,
          options: [],
          prompt: (c, idx) =>
            `Share a concise note on why you are interested in ${c} (prompt #${idx + 1}).`,
        },
        {
          kind: "sign_in",
          input: "text",
          multiple: 0,
          options: [],
          prompt: (c) =>
            `Sign in to ${c}'s candidate portal to resume your application.`,
        },
        {
          kind: "captcha",
          input: "text",
          multiple: 0,
          options: [],
          prompt: (c) =>
            `Complete the human verification challenge on ${c}'s application form.`,
        },
        {
          kind: "mfa",
          input: "text",
          multiple: 0,
          options: [],
          prompt: (c) =>
            `Enter the one-time verification code sent by ${c}'s hiring portal.`,
        },
      ];

      for (let i = 0; i < stormNySaved.ids.length; i += 1) {
        const jobId = stormNySaved.ids[i]!;
        const company = STORM_EMPLOYERS[i % STORM_EMPLOYERS.length]!;
        const empKey = normalizeEmployerKey(company) || company.toLowerCase();
        // Make every 5th storm item 6 days old to exercise "Older waiting items" grouping
        const ts =
          i % 5 === 4
            ? nowMs - 6 * 86_400_000 - i * 60_000
            : nowMs - (i + 10) * 60_000;
        const appId = insertApp(jobId, "needs_you", {
          queuedAt: ts - 120_000,
          updatedAt: ts,
          error: `Waiting on Needs you response for ${company}.`,
        });

        // Create a unique task for every item AND link sibling employers so multiple applications
        // share employer blockers (exercising multi-job sibling-employer blocker callouts!).
        const tpl = questionTemplates[i % questionTemplates.length]!;
        const prompt = tpl.prompt(company, i);
        const taskId = Number(
          insertNeedsYouStmt.run(
            tpl.kind,
            `dogfood:storm_${i + 1}`,
            replicaOrigin,
            prompt,
            `storm question ${i + 1}`,
            tpl.kind === "question" ? 1 : 0,
            tpl.input,
            tpl.multiple,
            JSON.stringify(tpl.options),
            ts,
            tpl.kind === "question"
              ? null
              : `${replicaOrigin}/workday/apply/${1 + (i % 5)}`,
            empKey,
          ).lastInsertRowid,
        );
        needsYouTaskIds.push(taskId);
        linkNeedsYouStmt.run(appId, `storm_field_${i + 1}`, taskId);

        // Also link every second sibling job at the same employer to the employer's shared first task
        const sharedTaskId = sharedEmployerTaskMap.get(empKey);
        if (sharedTaskId === undefined) {
          sharedEmployerTaskMap.set(empKey, taskId);
        } else if (i % 2 === 1) {
          linkNeedsYouStmt.run(appId, `shared_emp_${empKey}`, sharedTaskId);
        }
      }

      // 7) Extra uncertain sends (alternating AI-checked and unchecked)
      for (let i = 0; i < stormUncertainSaved.ids.length; i += 1) {
        const jobId = stormUncertainSaved.ids[i]!;
        const ts = nowMs - (i + 5) * 30_000;
        const key = `dogfood-storm-uncertain-${i + 3}`;
        const dest = `${replicaOrigin}/greenhouse/apply/${1 + (i % 10)}`;
        const checked = i % 2 === 0;
        const uId = seedUncertainSendApplication({
          jobId,
          key,
          dest,
          checked,
          queuedAt: ts - 180_000,
          updatedAt: ts,
          // So "Send N of M" in an application's details has two to number.
          earlierSend: i === 1,
          error: checked
            ? "AI receipt check remained inconclusive; verify manually."
            : "Network interrupted immediately after pressing Submit.",
        });
        uncertainAppIds.push(uId);
      }
    });

    // -------------------------------------------------------------------------
    // Interrupted / partial search sites (`Continue reading N sites`) for
    // `daily-run` and `scale` presets
    // -------------------------------------------------------------------------
    let seededPartialSites = 0;
    let seededSearchId: string | null = null;
    if (cfg.partialSearchSites > 0) {
      const siteRows = store
        .sql(
          `SELECT id, label, url FROM job_sites WHERE enabled = 1 ORDER BY id LIMIT ?`,
        )
        .all(Math.max(cfg.partialSearchSites + 6, 12)) as Array<{
        id: number;
        label: string;
        url: string;
      }>;
      if (siteRows.length > 0) {
        const search = store.searches.start(
          JobSearchSettingsSchema.parse({
            depth: "quick",
            postedWithin: "month",
            picky: "balanced",
            sites: { all: true, except: [] },
          }),
          siteRows.length,
        );
        seededSearchId = search.id;
        const partialSliceCount = Math.min(
          cfg.partialSearchSites,
          siteRows.length,
        );
        store.transaction(() => {
          const insertSource = store.sql(
            `INSERT INTO search_sources
               (search_id, source_id, label, url, state, lane, phase, cards, related, unrelated, seen, failed_reads, full_reads, partial_reads, found, added, merged, hidden, message)
             VALUES (?, ?, ?, ?, ?, 'http', NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, ?)`,
          );
          for (let i = 0; i < siteRows.length; i += 1) {
            const site = siteRows[i]!;
            const isPartial = i < partialSliceCount;
            const isFailed = !isPartial && i === partialSliceCount;
            if (isPartial) seededPartialSites += 1;
            insertSource.run(
              search.id,
              String(site.id),
              site.label,
              site.url,
              isPartial ? "partial" : isFailed ? "failed" : "done",
              isPartial ? 44 : isFailed ? 0 : 28,
              isPartial ? 18 : isFailed ? 0 : 14,
              isPartial ? 14 : isFailed ? 0 : 10,
              isPartial ? 12 : isFailed ? 0 : 4,
              isPartial ? 6 : isFailed ? 0 : 14,
              isPartial ? 4 : 0,
              isPartial ? 18 : isFailed ? 0 : 14,
              isPartial ? 12 : isFailed ? 0 : 10,
              isPartial
                ? "Quick pass finished page 1; more listings remain to read."
                : isFailed
                  ? "Board returned HTTP 503 during quick pass; will retry on next run."
                  : null,
            );
          }
        });
        store.searches.count(search.id, {
          sourcesDone: siteRows.length,
          found: siteRows.length * 16,
          added: siteRows.length * 11,
          scored: Math.max(0, siteRows.length * 11 - unratedCount),
        });
        store.searches.finish(search.id, "done", null);
      }
    }

    // -------------------------------------------------------------------------
    // Daily Run schedule & realistic cycle history (`daily-run` preset)
    // Note: Startup recovery converts persisted `running` cycles to `stopped`,
    // so we seed an enabled schedule + recent completed/stopped cycle history +
    // owned shortlist preparations, and `dogfood.mjs` kicks a live mid-cycle
    // Daily Run right after launch when `--preset daily-run` is active!
    // -------------------------------------------------------------------------
    if (cfg.seedDailyRun) {
      store.transaction(() => {
        store
          .sql(
            `UPDATE daily_run_schedule
             SET enabled = 1,
                 cadence = 'daily',
                 time_local = '09:00',
                 daily_send_cap = 25,
                 min_fit = 70,
                 posted_within = 'month',
                 next_run_at = ?,
                 last_run_at = ?,
                 active_cycle_id = NULL,
                 updated_at = ?
             WHERE id = 1`,
          )
          .run(nowMs + 3_600_000, nowMs - 1_800_000, nowMs);

        const prevCycleId = "dogfood_daily_cycle_prev";
        const stoppedCycleId = "dogfood_daily_cycle_stopped";
        store
          .sql(
            `INSERT OR REPLACE INTO daily_run_cycles
               (id, trigger, status, phase, started_at, finished_at, search_id, found_count, shortlisted_count, applied_count, sent_count, needs_you_count, skipped_blocked_employers_count, skipped_cap_count, error)
             VALUES (?, 'scheduled', 'completed', 'idle', ?, ?, ?, 148, 22, 14, 10, 3, 2, 0, NULL)`,
          )
          .run(
            prevCycleId,
            nowMs - 3_600_000,
            nowMs - 1_800_000,
            seededSearchId,
          );
        store
          .sql(
            `INSERT OR REPLACE INTO daily_run_cycles
               (id, trigger, status, phase, started_at, finished_at, search_id, found_count, shortlisted_count, applied_count, sent_count, needs_you_count, skipped_blocked_employers_count, skipped_cap_count, error)
             VALUES (?, 'manual', 'stopped', 'idle', ?, ?, NULL, 64, 9, 4, 2, 1, 1, 0, NULL)`,
          )
          .run(
            stoppedCycleId,
            nowMs - 86_400_000,
            nowMs - 85_500_000,
          );

        for (const appId of dailyRunAppIds.slice(0, 12)) {
          store
            .sql(
              `INSERT OR IGNORE INTO daily_run_applications (cycle_id, application_id)
               VALUES (?, ?)`,
            )
            .run(prevCycleId, appId);
        }
        for (const [idx, jobId] of extraShortlistedIds.slice(0, 8).entries()) {
          const reason = idx % 2 === 0 ? "waiting_resume" : "needs_approval";
          const detail =
            reason === "waiting_resume"
              ? "Tailored draft queued for Daily Run wave."
              : "Aggressive draft awaiting your review before Daily Run sends.";
          store
            .sql(
              `INSERT OR IGNORE INTO daily_run_preparations (cycle_id, job_id, reason, detail)
               VALUES (?, ?, ?, ?)`,
            )
            .run(prevCycleId, jobId, reason, detail);
        }

        // Seed an employer-scoped site quota cooldown row
        store
          .sql(
            `INSERT INTO site_quota_cooldowns
               (origin, quote, scope, reset_hint, recorded_at, expires_at, source_application_id, employer_key, employer, reset_kind, reset_at, window_hours)
             VALUES (?, ?, 'employer', ?, ?, ?, NULL, ?, ?, 'rolling_window', ?, 24)`,
          )
          .run(
            replicaOrigin,
            "You have reached the maximum number of applications to this employer today.",
            "Try again in 24 hours",
            nowMs - 1_800_000,
            nowMs + 22 * 3_600_000,
            normalizeEmployerKey("Aurora Systems") || "aurora systems",
            "Aurora Systems",
            nowMs + 22 * 3_600_000,
          );
      });
    }

    // -------------------------------------------------------------------------
    // Seed reusable form_answers (global + site-scoped + EUR salary + country)
    // and realistic `ai_usage` ledger rows so Profile > Answers and Settings >
    // AI behavior render real persisted data cleanly!
    // -------------------------------------------------------------------------
    store.transaction(() => {
      const insertFormAnswer = store.sql(
        `INSERT OR IGNORE INTO form_answers
           (answer_key, country, site_origin, prompt, prompt_key, answer, kind, label, role_families_json, proof_entry_ids_json, needs_confirmation, input, options_json, updated_at, fact_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', 0, ?, ?, ?, ?)`,
      );
      insertFormAnswer.run(
        "dogfood:saved_years_ts",
        "",
        "",
        "How many years of production TypeScript experience do you have?",
        "years production typescript",
        "7",
        "other",
        "Years of TypeScript",
        "number",
        "[]",
        nowMs - 86_400_000,
        "years_experience:typescript",
      );
      insertFormAnswer.run(
        "dogfood:saved_salary_eur",
        "PT",
        "",
        "What is your expected annual base salary in EUR?",
        "expected annual salary eur",
        "105000",
        "salary_expectation",
        "Expected salary (EUR)",
        "number",
        "[]",
        nowMs - 43_200_000,
        "salary_expectation:EUR:annual:gross",
      );
      insertFormAnswer.run(
        "dogfood:saved_notice_period",
        "",
        replicaOrigin,
        "What is your current notice period?",
        "notice period",
        "30 days",
        "notice_period",
        "Notice period",
        "text",
        "[]",
        nowMs - 21_600_000,
        "availability:notice_period",
      );
      insertFormAnswer.run(
        "dogfood:saved_country_fallback",
        "XK",
        "",
        "Country of residence (when Kosovo is absent from dropdown)",
        "country residence fallback",
        "Portugal",
        "relocation",
        "Country fallback",
        "text",
        "[]",
        nowMs - 10_800_000,
        "location:country_residence",
      );

      const insertAiUsage = store.sql(
        `INSERT OR IGNORE INTO ai_usage
           (request_id, attempt, created_at, purpose, provider, model, reasoning_effort, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, estimated_cost_usd, search_id, site_id, job_id, application_id, status)
         VALUES (?, 1, ?, ?, 'openai', 'gpt-5-mini', 'medium', ?, ?, ?, 0, ?, ?, NULL, ?, NULL, 'ok')`,
      );
      const usageSamples: Array<[string, number, string, number, number, number, number, number | null]> = [
        ["dogfood-usage-1", nowMs - 7_200_000, "listing_screen", 18400, 14200, 1120, 0.0124, null],
        ["dogfood-usage-2", nowMs - 5_400_000, "fit", 24600, 19800, 1650, 0.0185, kitchenSinkJobId],
        ["dogfood-usage-3", nowMs - 3_600_000, "resume", 31200, 22400, 2890, 0.0312, kitchenSinkJobId],
        ["dogfood-usage-4", nowMs - 1_800_000, "apply", 42800, 35100, 1940, 0.0276, changesSecondJobId],
      ];
      for (const [reqId, at, purpose, inp, cached, out, cost, jId] of usageSamples) {
        insertAiUsage.run(reqId, at, purpose, inp, cached, out, cost, seededSearchId, jId);
      }
    });

    // -------------------------------------------------------------------------
    // Seed one Assistant thread with a multi-city `CheckedOpenings` card (12
    // openings across 3 pages of 5) so `gate_b_transition_stability` exercises
    // `Next openings` pointer stability even without live web requests.
    // -------------------------------------------------------------------------
    const assistantDbPath = path.join(
      path.dirname(input.file),
      "assistant.sqlite",
    );
    const assistantRepo = createAssistantRepository({
      filePath: assistantDbPath,
    });
    try {
      const convId = "dogfood_conv_checked_openings";
      const userMsgId = "dogfood_msg_checked_openings_user";
      const assistantMsgId = "dogfood_msg_checked_openings_assistant";
      const boardUrl = replicaBase;
      const boardLabel = "Aurora Replica Board";
      const conv = AssistantConversationSchema.parse({
        id: convId,
        title: "Regional job sites check",
        status: "active",
        source: "assistant",
        jobId: null,
        createdAt: BASE_ISO,
        updatedAt: BASE_ISO,
        lastMessageAt: BASE_ISO,
        messageCount: 2,
      });
      await assistantRepo.upsertConversation(conv);
      await assistantRepo.upsertMessage(
        AssistantMessageSchema.parse({
          id: userMsgId,
          conversationId: convId,
          clientMessageId: null,
          role: "user",
          origin: "sidebar",
          parts: [
            {
              type: "text",
              text: "Find regional engineering boards with open roles matching my profile.",
            },
          ],
          turnId: null,
          context: null,
          contextResultSetIds: [],
          migratedFrom: null,
          createdAt: BASE_ISO,
          updatedAt: null,
        }),
      );
      await assistantRepo.upsertMessage(
        AssistantMessageSchema.parse({
          id: assistantMsgId,
          conversationId: convId,
          clientMessageId: null,
          role: "assistant",
          origin: "sidebar",
          parts: [
            {
              type: "text",
              text: "Here is a regional engineering board candidate with 12 previously saved multi-city openings across Europe and remote locations. Run Continue checking to verify live openings.",
            },
            {
              type: "recommended_sources",
              summary:
                "Regional engineering board candidate with 12 saved multi-city openings (unchecked)",
              sources: [
                {
                  url: boardUrl,
                  label: boardLabel,
                  reason: "Matches TypeScript, React, and Electron roles in EU timezones.",
                  region: "Europe / Remote",
                },
              ],
            },
          ],
          turnId: null,
          context: null,
          contextResultSetIds: [],
          migratedFrom: null,
          createdAt: "2026-11-15T10:01:00.000Z",
          updatedAt: null,
        }),
      );
      const multiCityLocations = [
        "Berlin, Germany; Munich, Germany; Zurich, Switzerland; London, UK; Amsterdam, Netherlands; Dublin, Ireland; Lisbon, Portugal; Remote (Europe)",
        "Remote (EU)",
        "London, UK; Paris, France; Madrid, Spain; Barcelona, Spain; Milan, Italy; Warsaw, Poland; Stockholm, Sweden; Copenhagen, Denmark",
        "Lisbon, Portugal",
        "Amsterdam, Netherlands; Rotterdam, Netherlands; Utrecht, Netherlands; Brussels, Belgium; Vienna, Austria; Prague, Czech Republic",
        "Remote (Global)",
        "Zurich, Switzerland; Geneva, Switzerland; Basel, Switzerland; Munich, Germany; Frankfurt, Germany; Hamburg, Germany; Berlin, Germany",
        "Dublin, Ireland",
        "Stockholm, Sweden; Oslo, Norway; Helsinki, Finland; Copenhagen, Denmark; Tallinn, Estonia; Remote (Nordics / EU)",
        "Remote (US / EU Overlap)",
        "Toronto, Canada; Vancouver, Canada; Montreal, Canada; London, UK; Berlin, Germany; Lisbon, Portugal; Remote (Atlantic)",
        "Berlin, Germany",
      ];
      await assistantRepo.saveCardReview(
        AssistantCardReviewSchema.parse({
          type: "recommended_sources",
          conversationId: convId,
          messageId: assistantMsgId,
          partIndex: 1,
          choices: [[boardUrl, true]],
          comparing: [boardUrl],
          picks: multiCityLocations.map((location, idx) => ({
            board: boardUrl,
            url: `${replicaOrigin}/greenhouse/jobs/dogfood-opening-${idx + 1}`,
            title: `${TITLES[idx % TITLES.length]} — Multi-City Role ${idx + 1}`,
            location,
            postedAt: `2026-11-${String(14 - (idx % 12)).padStart(2, "0")}T09:00:00.000Z`,
            checked: BASE_MS,
          })),
          batches: [],
        }),
      );
      await assistantRepo.setCurrentConversationId(convId);
    } finally {
      await assistantRepo.close();
    }

    const totalJobsSeeded =
      allIds.length +
      stressFound.ids.length +
      specialShortlisted.ids.length +
      appScenarioJobs.ids.length +
      stormNySaved.ids.length +
      stormUncertainSaved.ids.length;

    return {
      preset,
      jobs: totalJobsSeeded,
      sites: siteUrls.length + disabledSiteCount,
      unratedJobs: unratedCount,
      shortlistedJobs:
        specialShortlisted.ids.length + extraShortlistedIds.length,
      applications: totalApplicationsInserted,
      openNeedsYouTasks: needsYouTaskIds.length,
      scheduleEvents: seededScheduleEvents,
      scheduleUndated: seededScheduleUndated,
      partialSearchSites: seededPartialSites,
      dailyRunEnabled: cfg.seedDailyRun,
      kitchenSinkJobId,
      kitchenSinkJobTitle: KITCHEN_SINK_JOB_TITLE,
      kitchenSinkEmployer: KITCHEN_SINK_EMPLOYER,
      kitchenSinkCoverLetterText: KITCHEN_SINK_COVER_LETTER_TEXT,
      changesSecondJobId,
      resumeAuditJobId: stressFound.ids[4] ?? null,
      staleQueuedJobId,
      auroraSiblingJobId: auroraSiblingJobId!,
      applyingJobId: applyingJobId!,
      applyingAppId,
      reapprovedSkippedJobId,
      emptyFormReadyJobId,
      archivedAnswerRunJobId,
      submittedUndatedAssessmentJobId,
      uncertainAppIds,
      needsYouTaskIds,
      statusExpectations: [...statusExpectations].map(([jobId, expected]) => ({
        jobId,
        ...expected,
      })),
      staleCompanionSeed,
      seedMs: Math.round(performance.now() - started),
    };
  } finally {
    store.close();
  }
}
