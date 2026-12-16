import {
  buildGroundedResumeRewriteModelPayload,
  completeTailoredResumeDraft,
  createDeterministicJobFinderAiClient,
  createJobFinderAiClientFromEnvironment,
  createOpenAiCompatibleJobFinderAiClient,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  CandidateProfileSchema,
  CandidateProjectSchema,
  JobDetailSchema,
  ResumeDraftSchema,
  ResumeTemplateDefinitionSchema,
  type FoundJob,
  type ResumeLevel,
} from "@nestor/contracts";
import { createResumeStore, openJobStore } from "@nestor/db/job-store";
import { describe, expect, it, vi } from "vitest";

import {
  buildResumeDraftFromTailoredDraft,
  buildResumeRenderDocument,
} from "../internal/resume-workspace-helpers";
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
import { buildResumeWriterReview } from "./resume-writer-review";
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
  it.each(["conservative", "balanced", "aggressive"] as const)(
    "%s gives the writer and review the same dated role and qualification sources",
    (tailoringMode) => {
      const seed = createSeed();
      const job = {
        ...seed.savedJobs[0]!,
        summary: "Lead a French-speaking team.",
      };
      const profile = CandidateProfileSchema.parse({
        ...seed.profile,
        yearsExperience: 9,
        experiences: [
          {
            id: "lead",
            title: "Shift lead",
            startDate: "2024",
            isCurrent: true,
          },
          { id: "clerk", title: "Clerk", endDate: "2023" },
        ],
        spokenLanguages: [
          {
            id: "fr",
            language: "French",
            proficiency: "C1",
            notes: "Written correspondence",
          },
        ],
        education: [{ id: "degree", degree: "BA", fieldOfStudy: "French" }],
        certifications: [{ id: "cert", name: "DALF C1", issueDate: "2021" }],
      });
      const request = {
        profile,
        job,
        settings: seed.settings,
        searchPreferences: { ...seed.searchPreferences, tailoringMode },
        resumeText: null,
      };
      const expected = {
        "profile:yearsExperience":
          "Total professional experience across roles: 9 years.",
        "experience:lead:role": "Shift lead · Start: 2024 · Current role",
        "experience:clerk:role": "Clerk · End: 2023",
        "language:fr": "French · C1 · Written correspondence",
        "education:degree": "BA · French",
        "certification:cert": "DALF C1 · Issued: 2021",
      };
      const { groundingEvidence, asOfDate, targetJob } =
        buildGroundedResumeRewriteModelPayload(request);
      expect(asOfDate).toBe(new Date().toISOString().slice(0, 10));
      expect(targetJob.summary).toBe(job.summary);
      const written = completeTailoredResumeDraft(
        {
          summary: {
            text: "Shift lead with nine years across two roles and C1 French.",
            evidenceRefs: Object.keys(expected),
          },
        },
        request,
      );
      const draft = buildResumeDraftFromTailoredDraft({
        profile,
        job,
        templateId: seed.settings.resumeTemplateId,
        draft: written,
        createdAt: job.discoveredAt,
        generationMethod: "ai",
      });
      const review = buildResumeWriterReview(request, written, draft);
      for (const [id, text] of Object.entries(expected)) {
        expect(
          groundingEvidence.items.find((item) => item.id === id)?.text,
        ).toBe(text);
        expect(review.sources.find((item) => item.id === id)?.text).toBe(text);
      }
      expect(
        review.sources.find((item) => item.id === "profile:yearsExperience")
          ?.label,
      ).toBe("Profile · Career tenure");
      expect(
        review.sources.find((item) => item.id === "experience:lead:role")
          ?.label,
      ).toBe("Shift lead · Role dates");
      expect(
        review.sources.find((item) => item.id === "language:fr")?.label,
      ).toBe("Profile · Language");
      expect(
        review.sources.find((item) => item.id === "education:degree")?.label,
      ).toBe("Profile · Education");
      expect(
        review.sources.find((item) => item.id === "certification:cert")?.label,
      ).toBe("Profile · Certification");
    },
  );

  it("records writer-supplied headline assumptions and falls back to explicit employer/profile alignment notes", () => {
    const seed = createSeed();
    const job = {
      ...seed.savedJobs[0]!,
      title: "Healthcare Platform Backend Engineer",
      company: "MedBridge Care",
    };
    const profile = CandidateProfileSchema.parse({
      ...seed.profile,
      headline: "Backend Software Engineer",
    });
    const request = {
      profile,
      job,
      settings: seed.settings,
      searchPreferences: {
        ...seed.searchPreferences,
        tailoringMode: "aggressive" as const,
      },
      resumeText: null,
    };

    const writtenWithHeadline = completeTailoredResumeDraft(
      {
        headline: {
          text: "Healthcare Platform Backend Engineer",
          evidenceRefs: ["profile:headline"],
          jobRef: "description",
          inferred: true,
          assumption:
            "Adopted target-role headline for MedBridge Care; recorded Profile headline is Backend Software Engineer with financial software experience.",
        },
        summary: {
          text: "Backend engineer with Python and PostgreSQL experience.",
          evidenceRefs: ["profile:summary"],
        },
      },
      request,
    );
    expect(writtenWithHeadline.headline).toBe(
      "Healthcare Platform Backend Engineer",
    );
    const draftWithWriterHeadline = buildResumeDraftFromTailoredDraft({
      profile,
      job,
      templateId: seed.settings.resumeTemplateId,
      draft: writtenWithHeadline,
      createdAt: job.discoveredAt,
      generationMethod: "ai",
      headline: writtenWithHeadline.headline,
    });
    const reviewWithWriterHeadline = buildResumeWriterReview(
      request,
      writtenWithHeadline,
      draftWithWriterHeadline,
    );
    expect(
      reviewWithWriterHeadline.lines.find((l) => l.fieldId === "headline"),
    ).toMatchObject({
      fieldId: "headline",
      writtenText: "Healthcare Platform Backend Engineer",
      inferred: true,
      assumption:
        "Adopted target-role headline for MedBridge Care; recorded Profile headline is Backend Software Engineer with financial software experience.",
      evidenceRefs: ["profile:headline"],
      jobRefs: ["description"],
    });
    expect(
      reviewWithWriterHeadline.sources.find((s) => s.id === "profile:headline")
        ?.label,
    ).toBe("Profile · Headline");

    const writtenWithoutHeadline = completeTailoredResumeDraft(
      {
        summary: {
          text: "Backend engineer with Python and PostgreSQL experience.",
          evidenceRefs: ["profile:summary"],
        },
      },
      request,
    );
    const draftWithFallbackHeadline = buildResumeDraftFromTailoredDraft({
      profile,
      job,
      templateId: seed.settings.resumeTemplateId,
      draft: writtenWithoutHeadline,
      createdAt: job.discoveredAt,
      generationMethod: "ai",
      headline: "Healthcare Platform Backend Engineer",
    });
    const reviewWithFallbackHeadline = buildResumeWriterReview(
      request,
      writtenWithoutHeadline,
      draftWithFallbackHeadline,
    );
    const fallbackLine = reviewWithFallbackHeadline.lines.find(
      (l) => l.fieldId === "headline",
    );
    expect(fallbackLine?.inferred).toBe(true);
    expect(fallbackLine?.assumption).toContain("MedBridge Care");
    expect(fallbackLine?.assumption).toContain("Backend Software Engineer");
    expect(fallbackLine?.assumption).toContain("domain framing");
  });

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

    const contextsByMode = new Map<Exclude<ResumeLevel, "original">, unknown>();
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

  it.each(["light", "tailored", "aggressive"] as const)(
    "%s keeps short edits, distinct lines with shared sources, and review citations out of the PDF",
    async (level) => {
      const seed = createSeed();
      const job = makeTestJob(seed);
      const role = seed.profile.experiences[0]!;
      role.summary = "A longer baseline summary for this role.";
      role.ownershipScope = "Owned the retry service.";
      role.peopleManagementScope = "Individual contributor.";
      role.achievements = [
        "Cut retries by 8%.",
        "Cut latency by 15%.",
        "Wrote documentation.",
      ];
      const ids = role.achievements.map(
        (_, i) => `experience:${role.id}:achievement:${i}`,
      );
      seed.profile.projects = [
        CandidateProjectSchema.parse({
          id: "show",
          name: "Trace Viewer",
          summary: "Traced retries.",
          outcome: "In pilot.",
          skills: ["Go"],
        }),
        CandidateProjectSchema.parse({
          id: "hide",
          name: "Old project",
          summary: "Saved for later.",
          skills: [],
        }),
      ];
      const template = ResumeTemplateDefinitionSchema.parse({
        id: seed.settings.resumeTemplateId,
        label: "Classic",
        description: "Classic layout",
        density: "balanced",
        applyEligible: true,
      });
      const shortSummary = "Built retry tooling.";
      const result = await writeResume(
        {
          aiClient: {
            ...createDeterministicJobFinderAiClient(),
            createResumeDraft: (request) => {
              const sparse = completeTailoredResumeDraft(
                {
                  experienceEntries: [
                    {
                      profileRecordId: role.id,
                      summary: { text: shortSummary, evidenceRefs: [ids[0]] },
                    },
                  ],
                },
                request,
              );
              expect(
                sparse.experienceEntries.find(
                  (entry) => entry.profileRecordId === role.id,
                )?.summary,
              ).toBe(shortSummary);
              return Promise.resolve(
                completeTailoredResumeDraft(
                  {
                    summary: {
                      text: "Engineer building reliable services.",
                      jobRef: "keySkills:0",
                      evidenceRefs: [
                        "profile:summary",
                        `experience:${role.id}:ownershipScope`,
                        `experience:${role.id}:peopleManagementScope`,
                      ],
                    },
                    experienceEntries: [
                      {
                        profileRecordId: role.id,
                        summary: { text: shortSummary, evidenceRefs: [ids[0]] },
                        bullets: [
                          {
                            text: "Reduced retries by 8% and latency by 15%.",
                            jobRef: "responsibilities:0",
                            evidenceRefs: ids.slice(0, 2),
                            sourceAchievementIds: ids.slice(0, 2),
                            inferred: true,
                          },
                          {
                            text: "Instrumented retry paths.",
                            jobRef: "responsibilities:99",
                            evidenceRefs: ["unresolved"],
                            sourceAchievementIds: [ids[0]],
                          },
                        ],
                      },
                    ],
                    projectEntries: [
                      {
                        profileRecordId: "show",
                        outcome: {
                          text: "Piloted the viewer.",
                          evidenceRefs: ["project:show:outcome"],
                        },
                      },
                      { profileRecordId: "hide", hidden: true },
                    ],
                  },
                  request,
                ),
              );
            },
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
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
          level,
          job,
        },
      );
      const draft = ResumeDraftSchema.parse(JSON.parse(JSON.stringify(result)));
      const entry = draft.sections
        .find((s) => s.kind === "experience")!
        .entries.find((item) => item.profileRecordId === role.id)!;
      expect(entry.summary).toBe(shortSummary);
      expect(entry.bullets.map((bullet) => bullet.included)).toEqual([
        true,
        true,
        false,
      ]);
      expect(new Set(entry.bullets.map((bullet) => bullet.id)).size).toBe(3);
      const line = draft.writerReview!.lines.find(
        (item) => item.fieldId === entry.bullets[0]!.id,
      );
      expect(line).toMatchObject({
        inferred: true,
        evidenceRefs: ids.slice(0, 2),
        jobRefs: ["responsibilities:0"],
      });
      expect(
        entry.bullets[0]!.sourceRefs.find(
          (ref) => ref.sourceId === "tailor_base:bullet",
        )?.snippet,
      ).toBe(role.achievements.slice(0, 2).join("\n"));
      expect(draft.writerReview!.sources.map((item) => item.text)).toEqual(
        expect.arrayContaining([
          role.achievements[0],
          role.achievements[1],
          job.facts.responsibilities[0],
          "In pilot.",
          "Owned the retry service.",
          "Individual contributor.",
        ]),
      );
      expect(
        draft.writerReview!.sources.some((item) => item.id === "unresolved"),
      ).toBe(false);
      const projects = draft.sections.find(
        (s) => s.kind === "projects",
      )!.entries;
      expect(
        projects.find((item) => item.profileRecordId === "hide"),
      ).toMatchObject({ included: false, summary: "Saved for later." });
      const visible = projects.find((item) => item.profileRecordId === "show")!;
      expect(visible.summary).toContain("Piloted the viewer.");
      expect(
        visible.sourceRefs.find(
          (ref) => ref.sourceId === "tailor_base:entry_summary",
        )?.snippet,
      ).toBe("Traced retries.\nIn pilot.\nGo");
      const pdf = JSON.stringify(
        buildResumeRenderDocument(seed.profile, draft),
      );
      expect(pdf).toContain("Instrumented retry paths.");
      expect(pdf).not.toContain("Saved for later.");
      expect(pdf).not.toContain("writerReview");
      expect(pdf).not.toContain("responsibilities:0");
    },
  );

  it.each(["production", "direct"] as const)(
    "%s writer changes only the named field on a manually edited draft",
    async (path) => {
      const seed = createSeed();
      const job = makeTestJob(seed);
      const inputs = {
        profile: seed.profile,
        job,
        level: "tailored" as const,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      };
      const template = ResumeTemplateDefinitionSchema.parse({
        id: seed.settings.resumeTemplateId,
        label: "Classic",
        description: "Classic layout",
        density: "balanced",
        applyEligible: true,
      });
      const renderResumeArtifact = vi
        .fn<ResumeWriterDeps["documentManager"]["renderResumeArtifact"]>()
        .mockResolvedValue({
          format: "pdf",
          fileName: "synthetic.pdf",
          storagePath: null,
          pageCount: 1,
        });
      const documentManager = {
        listResumeTemplates: () => [template],
        renderResumeArtifact,
      };
      const role = seed.profile.experiences[0]!;
      const currentDraft = (await writeResume(
        {
          aiClient: {
            ...createDeterministicJobFinderAiClient(),
            createResumeDraft: (input) =>
              Promise.resolve(
                completeTailoredResumeDraft(
                  {
                    summary: {
                      text: "Old opening.",
                      evidenceRefs: ["profile:summary"],
                    },
                    experienceEntries: [
                      {
                        profileRecordId: role.id,
                        bullets: [
                          {
                            text: "A selected accomplishment.",
                            evidenceRefs: ["profile:summary"],
                          },
                        ],
                      },
                    ],
                    coreSkills: ["TypeScript", "Kubernetes"],
                  },
                  input,
                ),
              ),
          },
          documentManager,
        },
        inputs,
      ))!;
      currentDraft.identity!.headline = "My chosen headline";
      currentDraft.sections.find(
        (s) => s.kind === "experience",
      )!.entries[0]!.bullets[0]!.text = "Kept my manual edit.";
      currentDraft.sections.find((s) => s.kind === "skills")!.bullets[0]!.text =
        "Manually edited skill";
      currentDraft.writtenLanguage = "English";
      const before = buildResumeRenderDocument(seed.profile, currentDraft);
      const expected = structuredClone(before);
      const replacement =
        "Built reliable backend services. Reduced retry load.";
      expected.sections.find((s) => s.kind === "summary")!.text = replacement;
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: unknown, init: RequestInit) => {
          if (typeof init.body !== "string")
            throw new Error("Expected a JSON request");
          requests.push(init.body);
          const fieldId =
            path === "production" && requests.length === 1
              ? "stale_field"
              : "section_summary:text";
          const args = JSON.stringify({
            edits: [
              {
                fieldId,
                text: replacement,
                jobRef: "responsibilities:0",
                evidenceRefs: ["profile:summary"],
              },
            ],
          });
          const message =
            path === "direct"
              ? { content: args }
              : {
                  content: null,
                  tool_calls: [
                    {
                      id: `revision_${requests.length}`,
                      type: "function",
                      function: {
                        name: "edit_current_resume",
                        arguments: args,
                      },
                    },
                  ],
                };
          return Promise.resolve(Response.json({ choices: [{ message }] }));
        }),
      );
      try {
        const aiClient =
          path === "direct"
            ? createOpenAiCompatibleJobFinderAiClient({
                apiKey: "synthetic-key",
                baseUrl: "https://model.example.test/v1",
                model: "test-model",
                label: "Writer",
              })
            : createJobFinderAiClientFromEnvironment({
                NESTOR_AI_API_KEY: "synthetic-key",
                NESTOR_AI_BASE_URL: "https://model.example.test/v1",
                NESTOR_AI_MODEL: "test-model",
                NESTOR_AI_API_MODE: "chat_completions",
              });
        const result = (await writeResume(
          { aiClient, documentManager },
          {
            ...inputs,
            currentDraft,
            rewriteNote:
              "Keep all other sections and my headline. Rewrite only the summary.",
          },
        ))!;
        expect(requests[0]).toContain("Kept my manual edit.");
        expect(requests[0]).toContain("edit_current_resume");
        expect(requests[0]).toContain(
          "Match the language and voice of the surrounding resume",
        );
        expect(requests[0]).toContain("drop secondary examples and setup");
        expect(requests[0]).toContain(
          `Choose the strongest accomplishments for ${job.title}`,
        );
        expect(requests[0]).not.toContain("writerReview");
        if (path === "production") {
          expect(requests[0]).toContain(
            "Never pad the opening or pack separate achievements",
          );
          expect(requests[1]).toContain("Unknown resume field");
          expect(requests).toHaveLength(2);
          expect(renderResumeArtifact).toHaveBeenCalledOnce();
          expect(renderResumeArtifact.mock.calls[0]![0].renderDocument).toEqual(
            expected,
          );
          const names = (
            JSON.parse(requests[0]!) as {
              tools: Array<{ function: { name: string } }>;
            }
          ).tools.map((t) => t.function.name);
          expect(names).toContain("edit_current_resume");
          expect(names).toContain("compose_resume_proposal");
        }
        expect(buildResumeRenderDocument(seed.profile, result)).toEqual(
          expected,
        );
        expect(result.writerReview?.lastRevision).toEqual([
          {
            fieldId: "section_summary:text",
            before: "Old opening.",
            after: replacement,
          },
        ]);
        expect(buildResumeRenderDocument(seed.profile, currentDraft)).toEqual(
          before,
        );
        expect(result.writerReview?.lines).toContainEqual(
          expect.objectContaining({
            fieldId: "section_summary:text",
            writtenText: replacement,
          }),
        );
        expect(result.writerReview?.lines).toContainEqual(
          expect.objectContaining({
            writtenText: "A selected accomplishment.",
          }),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("can fill fields cleared in the editor, edit the printed date and keep original citations across another revision", async () => {
    const seed = createSeed();
    const inputs = {
      ...seed,
      job: makeTestJob(seed),
      level: "tailored" as const,
    };
    const roleId = `experience_${seed.profile.experiences[0]!.id}`;
    const deps: ResumeWriterDeps = {
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn(),
      },
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) => {
          const proposal = request.currentResume
            ? {
                edits: [
                  { fieldId: "headline", text: "New headline" },
                  { fieldId: "section_summary:text", text: "New summary." },
                  { fieldId: `${roleId}:summary`, text: "A revised role." },
                  { fieldId: `${roleId}:dateRange`, text: "2020 – present" },
                ],
              }
            : {
                summary: {
                  text: "Original opening.",
                  evidenceRefs: ["profile:summary"],
                  jobRef: "description",
                },
              };
          if (request.currentResume) {
            expect
              .soft(request.currentResume.editableFieldIds)
              .toEqual(
                expect.arrayContaining([
                  "headline",
                  "section_summary:text",
                  `${roleId}:summary`,
                  `${roleId}:dateRange`,
                ]),
              );
          }
          return Promise.resolve(
            completeTailoredResumeDraft(proposal, request),
          );
        },
      },
    };
    const currentDraft = (await writeResume(deps, inputs))!;
    currentDraft.identity!.headline = null;
    currentDraft.sections.find((s) => s.kind === "summary")!.text = null;
    const role = currentDraft.sections
      .flatMap((s) => s.entries)
      .find((r) => r.id === roleId)!;
    role.summary = null;
    role.dateRange = null;
    const revised = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...inputs,
        currentDraft,
        rewriteNote: "Fill the empty fields and format the date.",
      }),
    );
    const rendered = buildResumeRenderDocument(seed.profile, revised);
    expect(rendered.headline).toBe("New headline");
    expect(rendered.sections.find((s) => s.kind === "summary")!.text).toBe(
      "New summary.",
    );
    expect(
      rendered.sections.flatMap((s) => s.entries).find((r) => r.id === roleId),
    ).toMatchObject({
      summary: "A revised role.",
      dateRange: "2020 – present",
    });
    expect(revised.writerReview?.lastRevision).toHaveLength(4);
    expect(revised.writerReview?.lines).toContainEqual(
      expect.objectContaining({
        writtenText: "Original opening.",
        evidenceRefs: ["profile:summary"],
        jobRefs: ["description"],
      }),
    );
    const again = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...inputs,
        currentDraft: revised,
        rewriteNote: "Keep this wording.",
      }),
    );
    expect(again.writerReview?.lastRevision).toEqual([]);
    expect(again.writerReview?.sources).toEqual(revised.writerReview?.sources);
    expect(again.sections.flatMap((section) => section.entries)).toEqual(
      revised.sections.flatMap((section) => section.entries),
    );
    expect(buildResumeRenderDocument(seed.profile, again)).toEqual(rendered);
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
        return Promise.resolve(
          completeTailoredResumeDraft(
            {
              summary: {
                text: "Staff engineer specializing in Kubernetes reliability and concise executive communication.",
                evidenceRefs: ["profile:summary"],
                jobRef: "description",
              },
            },
            request,
          ),
        );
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
      const note = "Emphasize Kubernetes reliability and keep it to one page. "
        .repeat(14)
        .trim();
      const manual = "Retain this manual correction.";
      stored.draft!.sections.find(
        (section) => section.kind === "summary",
      )!.text = manual;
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
      const revision = createResumeDraft.mock.calls.at(-1)![0];
      expect(
        revision.currentResume?.sections.find(
          (section) => section.kind === "summary",
        )?.text,
      ).toBe(manual);
      const payload = buildGroundedResumeRewriteModelPayload(revision);
      expect(payload.currentResume).toEqual(revision.currentResume);
      expect(JSON.stringify(payload.groundingEvidence)).not.toContain(manual);
      expect(JSON.stringify(payload.currentResume)).not.toContain("sourceRefs");
      expect(createResumeDraft.mock.calls[0]![0].currentResume).toBeUndefined();
      const finished = service.get(jobId!).resume!.draft!;
      expect(finished.writerReview?.lines[0]).toMatchObject({
        fieldId: "section_summary:text",
        jobRefs: ["description"],
        evidenceRefs: ["profile:summary"],
      });
      expect(finished.writerReview?.sources).toContainEqual(
        expect.objectContaining({
          id: "job:description",
          text: found.description,
        }),
      );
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
    const guidance = context.priorityThemes.slice(1).join(" ");
    expect(guidance).toContain("work this employer needs done");
    expect(guidance).toContain("lead bullets add detail");
    expect(guidance).toContain(
      "keep visible experience chronology consistent with the summary's years-of-experience claim",
    );
    expect(guidance).toContain(
      "past tense for every ended role and every completed build or project with achieved metrics",
    );
    expect(guidance).toContain(
      "Avoid overreaching a target-role headline on a career pivot unless the candidate's approved profile or selected mode framing supports it",
    );
    expect(guidance).not.toContain("a different example");
    expect(context.domainVocabulary).toEqual(["Go", "PostgreSQL"]);
  });
});
