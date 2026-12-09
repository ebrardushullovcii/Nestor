import {
  completeTailoredResumeDraft,
  createDeterministicJobFinderAiClient,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  JobDetailSchema,
  ResumeTemplateDefinitionSchema,
  type FoundJob,
  type ResumeLevel,
} from "@nestor/contracts";
import { createResumeStore, openJobStore } from "@nestor/db/job-store";
import { describe, expect, it, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import {
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  TAILOR_REWRITE_NOTE_SOURCE_ID,
  attachUserRewriteNoteToDraft,
  buildAllModesResumeCraftContext,
  extractUserRewriteNoteFromDraft,
} from "./resume-change-diff";
import { createResumeService } from "./resume-service";
import { writeResume, type ResumeWriterDeps } from "./write-resume";

function makeTestJob(seed: ReturnType<typeof createSeed>) {
  const posting = seed.savedJobs[0]!;
  return JobDetailSchema.parse({
    ...posting,
    id: 77,
    title: "Staff Platform Engineer",
    company: "Northstar Cloud",
    location: "Remote",
    url: posting.canonicalUrl,
    applyUrl: null,
    workModes: posting.workMode,
    stage: "shortlisted",
    stageChangedAt: posting.discoveredAt,
    stageNote: null,
    fitScore: 91,
    fitSummary: "Strong platform match",
    searchId: null,
    sourceLabel: "Employer",
    sourceCount: 1,
    seenAt: posting.discoveredAt,
    foundAt: posting.discoveredAt,
    seniority: "Staff",
    employmentType: "full_time",
    salary: null,
    facts: {
      keySkills: ["Kubernetes", "TypeScript", "Distributed Systems"],
      responsibilities: ["Scale multi-region Kubernetes clusters"],
      minimumQualifications: ["5+ years shipping distributed systems"],
    },
    fit: null,
    sightings: [],
  });
}

describe("all-modes resume craft, change reasons, and Regenerate with note", () => {
  it("applies identical craft context across light, tailored, and aggressive modes (ADR 0018)", async () => {
    const seed = createSeed();
    const job = makeTestJob(seed);
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });

    const contextsByMode = new Map<
      Exclude<ResumeLevel, "original">,
      unknown
    >();
    const reasonCountsByMode = new Map<
      Exclude<ResumeLevel, "original">,
      number
    >();

    for (const level of ["light", "tailored", "aggressive"] as const) {
      const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
        (request) => {
          contextsByMode.set(level, request.researchContext);
          const base = completeTailoredResumeDraft({}, request);
          return Promise.resolve({
            ...base,
            summary:
              "Platform engineer scaling Kubernetes and TypeScript distributed systems with measurable reliability.",
            coreSkills: ["Kubernetes", "TypeScript", "Distributed Systems"],
            experienceEntries: base.experienceEntries.map((entry, idx) =>
              idx === 0
                ? {
                    ...entry,
                    bullets: [
                      "Scaled Kubernetes and TypeScript services by 40% while cutting p99 latency.",
                      ...entry.bullets.slice(1),
                    ],
                  }
                : entry,
            ),
          });
        },
      );
      const deps: ResumeWriterDeps = {
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          createResumeDraft,
        },
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: () =>
            Promise.resolve({
              format: "pdf",
              fileName: "resume.pdf",
              storagePath: null,
              pageCount: 1,
            }),
        },
      };

      const draft = await writeResume(deps, {
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level,
      });
      expect(draft).not.toBeNull();
      const summarySection = draft!.sections.find((s) => s.kind === "summary");
      const summaryReason = summarySection?.sourceRefs.find(
        (ref) => ref.sourceId === `${TAILOR_REASON_PREFIX}summary`,
      );
      const summaryBase = summarySection?.sourceRefs.find(
        (ref) => ref.sourceId === `${TAILOR_BASE_PREFIX}summary`,
      );
      expect(summaryReason?.sourceKind).toBe("job");
      expect(summaryReason?.snippet).toContain("Kubernetes");
      expect(summaryBase?.snippet).toBeTruthy();

      const expSection = draft!.sections.find((s) => s.kind === "experience");
      const firstBullet = expSection?.entries[0]?.bullets[0];
      const bulletReason = firstBullet?.sourceRefs.find(
        (ref) => ref.sourceId === `${TAILOR_REASON_PREFIX}bullet`,
      );
      expect(bulletReason?.snippet).toContain("Kubernetes");

      const skillsSection = draft!.sections.find((s) => s.kind === "skills");
      const skillsReason = skillsSection?.sourceRefs.find(
        (ref) => ref.sourceId === `${TAILOR_REASON_PREFIX}skills`,
      );
      expect(skillsReason?.snippet).toBeTruthy();

      const allReasons = draft!.sections.flatMap((section) => [
        ...section.sourceRefs.filter((r) =>
          r.sourceId?.startsWith(TAILOR_REASON_PREFIX),
        ),
        ...section.entries.flatMap((entry) => [
          ...entry.sourceRefs.filter((r) =>
            r.sourceId?.startsWith(TAILOR_REASON_PREFIX),
          ),
          ...entry.bullets.flatMap((bullet) =>
            bullet.sourceRefs.filter((r) =>
              r.sourceId?.startsWith(TAILOR_REASON_PREFIX),
            ),
          ),
        ]),
      ]);
      reasonCountsByMode.set(level, allReasons.length);
    }

    // ADR 0018: shared craft context is byte-identical across every mode.
    expect(contextsByMode.get("light")).toEqual(contextsByMode.get("tailored"));
    expect(contextsByMode.get("tailored")).toEqual(
      contextsByMode.get("aggressive"),
    );
    expect(reasonCountsByMode.get("light")).toBeGreaterThanOrEqual(3);
    expect(reasonCountsByMode.get("tailored")).toBeGreaterThanOrEqual(3);
    expect(reasonCountsByMode.get("aggressive")).toBeGreaterThanOrEqual(3);
  });

  it("forwards Regenerate with note straight to the writer via persisted draft_json and clears it after finish", async () => {
    const store = openJobStore(":memory:");
    const seed = createSeed();
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });
    const found: FoundJob = {
      title: "Staff Platform Engineer",
      company: "Northstar Cloud",
      location: "Remote",
      workModes: ["remote"],
      url: "https://northstar.example.test/jobs/1",
      applyUrl: null,
      sourceId: "board",
      sourceLabel: "Employer",
      sourceJobId: "1",
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: "Kubernetes & TypeScript role",
      description: "Scale Kubernetes clusters with TypeScript.",
    };
    const [jobId] = store.saveFoundJobs({ searchId: null, jobs: [found] }).ids;
    store.setStage([jobId!], "shortlisted");

    const receivedNotes: Array<string[] | undefined> = [];
    const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
      (request) => {
        receivedNotes.push(request.researchContext?.priorityThemes as string[]);
        const base = completeTailoredResumeDraft({}, request);
        return Promise.resolve({
          ...base,
          summary:
            "Staff engineer specializing in Kubernetes reliability and concise executive communication.",
        });
      },
    );

    const service = createResumeService({
      store,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft,
      },
      documentManager: {
        listResumeTemplates: () => [template],
        renderResumeArtifact: () =>
          Promise.resolve({
            format: "pdf",
            fileName: "resume.pdf",
            storagePath: null,
            pageCount: 1,
          }),
        renderResumePreview: () =>
          Promise.resolve({ html: "<html/>", pageCount: 1 }),
      },
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          searchPreferences: {
            ...seed.searchPreferences,
            tailoringMode: "balanced",
          },
          settings: {
            ...seed.settings,
            resumeApplicationMode: "tailored_per_job",
            writeResumesOnShortlist: false,
          },
        }),
    });

    try {
      service.start();
      // Seed an existing ready draft, attach a user rewrite note via saveDraft,
      // and invoke ordinary rewrite_resume (same path as IPC without schema edits).
      const resumes = createResumeStore(store);
      const initialDraft = await writeResume(
        {
          aiClient: {
            ...createDeterministicJobFinderAiClient(),
            createResumeDraft,
          },
          documentManager: {
            listResumeTemplates: () => [template],
            renderResumeArtifact: () =>
              Promise.resolve({
                format: "pdf",
                fileName: "resume.pdf",
                storagePath: null,
                pageCount: 1,
              }),
          },
        },
        {
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
          job: store.getJob(jobId!)!,
          level: "tailored",
        },
      );
      const lease = resumes.startWritingLease(jobId!, "tailored")!;
      resumes.finishWriting(jobId!, initialDraft, lease);

      const stored = service.get(jobId!).resume!;
      const note = "Emphasize Kubernetes reliability and keep it to one page.";
      const notedDraft = attachUserRewriteNoteToDraft(stored.draft!, note);
      expect(extractUserRewriteNoteFromDraft(notedDraft)).toBe(note);
      service.saveDraft(jobId!, notedDraft, stored.updatedAt, true);

      receivedNotes.length = 0;
      service.rewrite(jobId!);

      await vi.waitFor(() => {
        const latest = service.get(jobId!).resume;
        expect(latest?.state).toBe("ready");
        expect(receivedNotes.length).toBeGreaterThanOrEqual(1);
      });

      expect(receivedNotes[0]?.[0]).toContain(note);
      const finished = service.get(jobId!).resume!.draft!;
      // Pending rewrite note is consumed; applied note is recorded cleanly.
      expect(extractUserRewriteNoteFromDraft(finished)).toBeNull();
      const appliedRef = finished.sections[0]?.sourceRefs.find(
        (ref) => ref.sourceId === TAILOR_APPLIED_NOTE_SOURCE_ID,
      );
      expect(appliedRef?.snippet).toBe(note);
      expect(
        finished.sections[0]?.sourceRefs.some(
          (ref) => ref.sourceId === TAILOR_REWRITE_NOTE_SOURCE_ID,
        ),
      ).toBe(false);
    } finally {
      service.stop();
      store.close();
    }
  });

  it("buildAllModesResumeCraftContext places user note first when provided", () => {
    const context = buildAllModesResumeCraftContext(
      {
        title: "Backend Engineer",
        company: "Acme",
        keySkills: ["Go", "PostgreSQL"],
        responsibilities: [],
        minimumQualifications: [],
        department: "Core",
        team: "Payments",
      },
      "Trim the 2019 internship to 1 bullet.",
    );
    expect(context.priorityThemes[0]).toContain(
      "Trim the 2019 internship to 1 bullet.",
    );
    expect(context.companyNotes[0]).toContain(
      "Trim the 2019 internship to 1 bullet.",
    );
    expect(context.domainVocabulary).toEqual(["Go", "PostgreSQL"]);
  });
});
