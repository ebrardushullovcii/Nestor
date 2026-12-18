// Seeds a worst-case kitchen-sink Job Finder workspace for `pnpm dogfood`:
// exercises every major screen, simultaneous Shortlisted banners, active
// background work (`writeResumesOnShortlist: true`, pending unrated jobs,
// replica sites), all Applications stages, Needs you questions + uncertain
// sends, and Profile Background + legacy null/valid import suggestions.
// Synthetic names and local/example.test URLs only.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  ProfileSetupStateSchema,
  ResumeDraftSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  createFreshStartCandidateProfile,
  type FoundJob,
  type ResumeDraft,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  createJobFinderRepository,
  createJobSitesStore,
  openJobStore,
} from "@nestor/db/job-store";

const TITLES = [
  "Senior Frontend Engineer",
  "Platform Engineer",
  "Staff Systems Engineer",
  "Product Engineer",
  "Backend Engineer",
  "Design Systems Engineer",
  "Full-Stack Engineer",
  "Site Reliability Engineer",
];

const PLACES = [
  "Remote (Europe)",
  "Berlin, Germany",
  "Lisbon, Portugal",
  "Amsterdam, Netherlands",
];

const BASE_ISO = "2026-11-15T10:00:00.000Z";
const BASE_MS = Date.parse(BASE_ISO);

function buildDescription(index: number): string {
  const paragraph = `Role ${index} builds reliable local-first tools with TypeScript, React, SQLite, and Electron. You will own architecture, review code, measure latency, and ship improvements with a focused engineering team.`;
  return Array.from({ length: 14 + (index % 8) }, () => paragraph).join("\n\n");
}

function buildTailoredDraft(
  jobId: number,
  {
    id,
    headline,
    summaryText,
    bulletText,
    assumption,
  }: {
    id: string;
    headline: string;
    summaryText: string;
    bulletText: string;
    assumption: string;
  },
): ResumeDraft {
  return ResumeDraftSchema.parse({
    id,
    jobId: String(jobId),
    status: "draft",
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
    approvedAt: null,
    approvedExportId: null,
    staleReason: null,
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
  jobs: number;
  sites: number;
  unratedJobs: number;
  kitchenSinkJobId: number;
  changesSecondJobId: number;
  applyingJobId: number;
  applyingAppId: number;
  uncertainAppIds: number[];
  needsYouTaskIds: number[];
  seedMs: number;
}

export async function seedDogfoodWorkspace(input: {
  file: string;
  jobs?: number;
  sites?: number;
  siteUrls?: string[];
  resumeFile?: string;
}): Promise<DogfoodSeedResult> {
  const totalJobs = input.jobs ?? 240;
  const totalSites = input.sites ?? 18;
  const store = openJobStore(input.file);
  const started = performance.now();

  try {
    const repository = createJobFinderRepository(store);
    const fresh = createFreshStartCandidateProfile();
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
            summary: "Focus on systems programming and human-computer interaction.",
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
            summary:
              "Local SQLite query profiler for Electron apps.",
            role: "Lead Author",
            skills: ["SQLite", "Electron"],
            outcome: "Identified 80% of main-process stalls across three releases.",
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

    // Explicitly keep writeResumesOnShortlist TRUE so dogfood exercises real background load!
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

    // Seed job sites (replica URLs when provided, else synthetic example.test URLs)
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

    // Seed primary pool of found jobs (including a batch left UNRATED with fit_score = -1
    // so Daily run / fit scorer has real scoring work to execute during active-load tests).
    const allIds: number[] = [];
    const batchJobs: FoundJob[] = Array.from({ length: totalJobs }, (_, i) => {
      const n = i + 1;
      const day = String(1 + (n % 26)).padStart(2, "0");
      return {
        title: `${TITLES[n % TITLES.length]} ${n}`,
        company: `Synthetic Co ${n % 60}`,
        location: PLACES[n % PLACES.length]!,
        workModes: n % 3 === 0 ? ["remote"] : ["hybrid"],
        url: `https://careers${n % Math.max(1, siteUrls.length)}.example.test/jobs/${n}`,
        applyUrl: null,
        sourceId: String(1 + (n % Math.max(1, siteUrls.length))),
        sourceLabel: `careers${n % Math.max(1, siteUrls.length)}.example.test`,
        sourceJobId: `dogfood-job-${n}`,
        postedAt: `2026-11-${day}T09:00:00.000Z`,
        salaryText: n % 3 === 0 ? "€75,000 - €95,000" : null,
        salaryMin: n % 3 === 0 ? 75000 : null,
        salaryMax: n % 3 === 0 ? 95000 : null,
        salaryCurrency: n % 3 === 0 ? "EUR" : null,
        seniority: "Senior",
        employmentType: "Full-time",
        summary: `Synthetic dogfood listing ${n}.`,
        description: buildDescription(n),
      };
    });

    const savedBulk = store.saveFoundJobs({ searchId: null, jobs: batchJobs });
    allIds.push(...savedBulk.ids);

    // Rate most jobs, leave the last 24 unrated (`fit_score = -1`) for live fit scoring!
    const unratedCount = Math.min(24, Math.floor(allIds.length * 0.15));
    const ratedIds = allIds.slice(0, allIds.length - unratedCount);
    store.setFit(
      ratedIds.map((id, i) => {
        const score = 45 + ((i * 29) % 52);
        return {
          id,
          score,
          summary: `Fit ${score}: strong overlap on TypeScript and Electron UI.`,
          reasons: ["TypeScript & React match", "Remote compatible"],
          gaps: score < 65 ? ["Prefers on-site overlap"] : [],
        };
      }),
    );

    // Hide a chunk of found jobs for realism
    const hiddenIds = ratedIds.slice(60, 120);
    if (hiddenIds.length) {
      store.moveJobs({ selection: { ids: hiddenIds }, to: "hidden" });
    }

    // -------------------------------------------------------------------------
    // Shortlisted worst-case kitchen-sink jobs (Job 1 & Job 2)
    // -------------------------------------------------------------------------
    const replicaBase =
      siteUrls.find((u) => /^http:\/\/127\.0\.0\./.test(u)) ??
      "https://aurora.example.test/jobs";
    const replicaOrigin = new URL(replicaBase).origin;

    const specialShortlisted = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Staff Platform Engineer — Kitchen Sink",
          company: "Aurora Systems",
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
            "Worst-case Shortlisted job with every banner active simultaneously.",
          description: buildDescription(901),
        },
        {
          title: "Senior Frontend Architect — Changes Persistence",
          company: "Solstice Labs",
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
      ],
    });
    const [kitchenSinkJobId, changesSecondJobId] = specialShortlisted.ids as [
      number,
      number,
    ];

    store.setFit([
      {
        id: kitchenSinkJobId,
        score: 95,
        summary: "Strong technical overlap; verify Berlin work authorization.",
        reasons: ["Direct desktop & Electron experience", "TypeScript lead"],
        gaps: ["Requires local Germany work permit"],
      },
      {
        id: changesSecondJobId,
        score: 92,
        summary: "Excellent match for remote frontend architecture.",
        reasons: ["React & TypeScript depth", "Remote Europe aligned"],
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

    store.moveJobs({
      selection: { ids: [kitchenSinkJobId, changesSecondJobId] },
      to: "shortlisted",
    });

    const kitchenSinkDraft = buildTailoredDraft(kitchenSinkJobId, {
      id: "draft_dogfood_kitchen_sink",
      headline: "Staff Platform & Desktop Engineer",
      summaryText:
        "Staff engineer who architects fast local-first Electron applications, SQLite persistence layers, and resilient UI systems.",
      bulletText:
        "Architected responsive Electron + SQLite workflows sustaining sub-16ms interactions under heavy background sync.",
      assumption:
        "Emphasized platform-level ownership based on your Staff Frontend Engineer scope at Northwind Studio.",
    });
    const changesSecondDraft = buildTailoredDraft(changesSecondJobId, {
      id: "draft_dogfood_changes_2",
      headline: "Senior Frontend Architect",
      summaryText:
        "Frontend architect focused on accessible React design systems, fast virtualized lists, and zero-jank desktop shells.",
      bulletText:
        "Built accessible React component architecture and keyboard-first triage workflows across 20,000+ rows.",
      assumption:
        "Framed design-system work around Solstice Labs' multi-workspace frontend requirements.",
    });

    store.transaction(() => {
      // Job 1: Aggressive draft (unapproved -> shows Aggressive review banner + Changes + clickable preview!)
      store
        .sql(
          `INSERT OR REPLACE INTO resumes
             (job_id, level, state, updated_at, error, recoverable_read, posting_result_json, draft_json, previous_json, approved_at, pdf_path)
           VALUES (?, 'aggressive', 'ready', ?, NULL, 0, NULL, ?, NULL, NULL, NULL)`,
        )
        .run(kitchenSinkJobId, BASE_MS + 10_000, JSON.stringify(kitchenSinkDraft));

      // Job 2: Tailored draft with Changes
      store
        .sql(
          `INSERT OR REPLACE INTO resumes
             (job_id, level, state, updated_at, error, recoverable_read, posting_result_json, draft_json, previous_json, approved_at, pdf_path)
           VALUES (?, 'tailored', 'ready', ?, NULL, 0, NULL, ?, NULL, NULL, NULL)`,
        )
        .run(
          changesSecondJobId,
          BASE_MS + 5_000,
          JSON.stringify(changesSecondDraft),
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
    });

    // -------------------------------------------------------------------------
    // Applications across all stages + Needs you + Uncertain sends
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
          summary: "Active applying application for Resume + Open browser controls.",
          description: buildDescription(910),
        },
        {
          title: "Senior TypeScript Engineer (Applied)",
          company: "Vesper Data",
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
          title: "UI Systems Engineer (Assessment)",
          company: "Cobalt Labs",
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
    ] = appScenarioJobs.ids as number[];

    store.moveJobs({
      selection: { ids: appScenarioJobs.ids },
      to: "shortlisted",
    });
    approveOriginalResumesForTests(store, appScenarioJobs.ids);
    store.setStage(appScenarioJobs.ids, "resume");

    let applyingAppId = 0;
    const uncertainAppIds: number[] = [];
    const needsYouTaskIds: number[] = [];

    const insertApp = (
      jobId: number,
      state: string,
      opts: {
        attempt?: number;
        submittedAt?: number | null;
        error?: string | null;
        outcomeId?: string | null;
        outcomeJson?: string | null;
      } = {},
    ): number => {
      const res = store
        .sql(
          `INSERT INTO applications
             (job_id, mode, state, attempt, queued_at, updated_at, submitted_at, error, submission_outcome_id, submission_outcome_json)
           VALUES (?, 'confirm_before_submit', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          jobId,
          state,
          opts.attempt ?? 1,
          BASE_MS,
          BASE_MS + 1000,
          opts.submittedAt ?? null,
          opts.error ?? null,
          opts.outcomeId ?? null,
          opts.outcomeJson ?? null,
        );
      return Number(res.lastInsertRowid);
    };

    store.transaction(() => {
      // 1) Leave Meridian Cloud (`applyingJobId`, stage='resume', approved original resume,
      // slowgrove/apply/2) ready for Gate B1 to queue via `applyJobs` right when Applications
      // is inspected so it never drains during Gate A.
      applyingAppId = 0;

      // 2) Submitted tracker rows: applied, assessment, interview, offer
      const submittedStages: Array<[number, string]> = [
        [appliedJobId!, "applied"],
        [assessmentJobId!, "assessment"],
        [interviewJobId!, "interview"],
        [offerJobId!, "offer"],
      ];
      for (const [idx, [jobId, trackerStatus]] of submittedStages.entries()) {
        const appId = insertApp(jobId, "submitted", {
          attempt: 1,
          submittedAt: BASE_MS - (idx + 1) * 86_400_000,
        });
        store
          .sql(
            `INSERT OR REPLACE INTO tracker
               (job_id, status, status_at, status_source, applied_at)
             VALUES (?, ?, ?, 'manual', ?)`,
          )
          .run(
            jobId,
            trackerStatus,
            BASE_MS - idx * 3_600_000,
            BASE_MS - (idx + 1) * 86_400_000,
          );
        store
          .sql(`UPDATE jobs SET stage = 'applied', stage_at = ? WHERE id = ?`)
          .run(BASE_MS - (idx + 1) * 86_400_000, jobId);
        void appId;
      }

      // 3) Needs you rows: uppercase YES/NO choice + text question + browser sign-in step
      const needsYouQAppId = insertApp(needsYouQJobId!, "needs_you", {
        attempt: 1,
        error: "Waiting for your answer on Redwood Analytics.",
      });
      const needsYouStepAppId = insertApp(needsYouStepJobId!, "needs_you", {
        attempt: 1,
        error: "Waiting for sign-in on Kestrel Digital.",
      });

      const recentOpenedMs = Date.now() - 120_000;
      const taskYesNo = Number(
        store
          .sql(
            `INSERT INTO needs_you
               (kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at)
             VALUES ('question', 'dogfood:eu_work_auth', 'PT', ?, 'Do you have valid work authorization in the EU?', 'eu work auth', 1, 'choice', 0, ?, ?)`,
          )
          .run(replicaOrigin, JSON.stringify(["YES", "NO"]), recentOpenedMs)
          .lastInsertRowid,
      );
      const taskText = Number(
        store
          .sql(
            `INSERT INTO needs_you
               (kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at)
             VALUES ('question', 'dogfood:notice_window', 'PT', ?, 'What is your earliest available start date?', 'earliest start date', 1, 'text', 0, '[]', ?)`,
          )
          .run(replicaOrigin, recentOpenedMs + 100)
          .lastInsertRowid,
      );
      const taskBrowserStep = Number(
        store
          .sql(
            `INSERT INTO needs_you
               (kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at, page_url)
             VALUES ('sign_in', 'dogfood:kestrel_signin', 'PT', ?, 'Sign in to Kestrel Digital to continue your application.', 'kestrel sign in', 0, 'text', 0, '[]', ?, ?)`,
          )
          .run(
            replicaOrigin,
            recentOpenedMs + 200,
            `${replicaOrigin}/workday/apply/1`,
          )
          .lastInsertRowid,
      );
      needsYouTaskIds.push(taskYesNo, taskText, taskBrowserStep);

      store
        .sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id)
           VALUES (?, 1, 'eu_work_auth', ?), (?, 1, 'notice_window', ?)`,
        )
        .run(needsYouQAppId, taskYesNo, needsYouQAppId, taskText);
      store
        .sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id)
           VALUES (?, 1, 'sign_in_gate', ?)`,
        )
        .run(needsYouStepAppId, taskBrowserStep);

      // 4) Two adjacent Check uncertain sends rows (Row 1 already AI-checked, Row 2 unchecked)
      const checkedOutcome = {
        idempotencyKey: "dogfood-uncertain-checked-1",
        outcome: "uncertain",
        attemptedAt: BASE_ISO,
        verifiedAt: BASE_ISO,
        evidence: [
          {
            kind: "receipt_check",
            observedAt: BASE_ISO,
            destination: `${replicaOrigin}/greenhouse/apply/9`,
            summary:
              "AI checked the employer portal and mailbox but could not confirm whether the submission was recorded.",
            receiptCheck: {
              checkedAt: BASE_ISO,
              result: "unclear",
              summary: "No confirmation banner or receipt email observed yet.",
            },
          },
        ],
      };
      const uncheckedOutcome = {
        idempotencyKey: "dogfood-uncertain-unchecked-2",
        outcome: "uncertain",
        attemptedAt: BASE_ISO,
        verifiedAt: null,
        evidence: [
          {
            kind: "network_timeout",
            observedAt: BASE_ISO,
            destination: `${replicaOrigin}/greenhouse/apply/10`,
            summary:
              "Submit button was pressed before the confirmation response finished.",
          },
        ],
      };
      const u1 = insertApp(uncertainCheckedJobId!, "uncertain", {
        attempt: 1,
        error: "Submission confirmation could not be verified automatically.",
        outcomeId: checkedOutcome.idempotencyKey,
        outcomeJson: JSON.stringify(checkedOutcome),
      });
      const u2 = insertApp(uncertainUncheckedJobId!, "uncertain", {
        attempt: 1,
        error: "Submission timed out after pressing Submit.",
        outcomeId: uncheckedOutcome.idempotencyKey,
        outcomeJson: JSON.stringify(uncheckedOutcome),
      });
      uncertainAppIds.push(u1, u2);
    });

    return {
      jobs: allIds.length + specialShortlisted.ids.length + appScenarioJobs.ids.length,
      sites: siteUrls.length,
      unratedJobs: unratedCount,
      kitchenSinkJobId,
      changesSecondJobId,
      applyingJobId: applyingJobId!,
      applyingAppId,
      uncertainAppIds,
      needsYouTaskIds,
      seedMs: Math.round(performance.now() - started),
    };
  } finally {
    store.close();
  }
}
