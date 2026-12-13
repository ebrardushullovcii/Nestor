import {
  buildResumeRewriteProposalPrompt,
  completeTailoredResumeDraft,
  createDeterministicJobFinderAiClient,
  createJobFinderAiClientFromEnvironment,
  ModelRequestHttpError,
  runResumeGenerationAgentTask,
  type AgentCapableJobFinderAiClient,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  JobDetailSchema,
  ResumeTemplateDefinitionSchema,
  type CandidateProfile,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import { writeResume, type ResumeWriterDeps } from "./write-resume";

type WireLanguageField = { id: string } & (
  | { text: string; evidenceRef?: never }
  | { evidenceRef: string; text?: never }
);

it("correlates the resume writer's provider request and usage with its target job", async () => {
  const seed = createSeed();
  const posting = seed.savedJobs[0]!;
  const job = JobDetailSchema.parse({
    ...posting,
    id: 42,
    url: posting.canonicalUrl,
    applyUrl: null,
    workModes: posting.workMode,
    stage: "shortlisted",
    stageChangedAt: posting.discoveredAt,
    stageNote: null,
    fitScore: null,
    fitSummary: null,
    searchId: null,
    sourceLabel: "Employer",
    sourceCount: 1,
    seenAt: posting.discoveredAt,
    foundAt: posting.discoveredAt,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
  const template = ResumeTemplateDefinitionSchema.parse({
    id: seed.settings.resumeTemplateId,
    label: "Classic",
    description: "Classic layout",
    density: "balanced",
    applyEligible: true,
  });
  const directory = mkdtempSync(join(tmpdir(), "nestor-writer-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", directory);
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        Response.json({
          choices: [{ message: { content: "Synthetic writer response" } }],
          usage: {
            prompt_tokens: 50,
            completion_tokens: 10,
            prompt_tokens_details: { cached_tokens: 30 },
          },
        }),
      ),
    ),
  );
  try {
    const provider = createJobFinderAiClientFromEnvironment({
      NESTOR_AI_API_KEY: "synthetic-key",
      NESTOR_AI_BASE_URL: "https://model.example.test/v1",
      NESTOR_AI_MODEL: "synthetic-model",
      NESTOR_AI_API_MODE: "chat_completions",
    });
    await writeResume(
      {
        aiClient: {
          ...provider,
          createResumeDraft: async (input) => {
            await provider.chatWithTools!(
              [{ role: "user", content: "Write a résumé." }],
              [],
              { reasoningTask: "resume_writer" },
            );
            return completeTailoredResumeDraft({}, input);
          },
        },
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: () =>
            Promise.resolve({
              format: "pdf",
              fileName: "synthetic.pdf",
              storagePath: null,
              pageCount: 2,
            }),
        },
      },
      {
        job,
        profile: seed.profile,
        level: "tailored",
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      },
    );

    const trace = readFileSync(
      join(directory, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const request = trace.find(({ event }) => event === "provider_request");
    expect(request).toMatchObject({
      jobId: 42,
      runId: "resume_writer_job_42",
    });
    expect(request?.purpose).toContain("resume_writer");
    expect(
      trace.find(
        ({ event, id }) => event === "provider_finished" && id === request?.id,
      ),
    ).toMatchObject({
      jobId: 42,
      runId: "resume_writer_job_42",
      outcome: "completed",
      usage: { inputTokens: 50, cachedInputTokens: 30 },
    });
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  {
    level: "light",
    templateId: "classic_ats",
    skillsFlow: "inline",
    verticalMargin: 0.52,
    contactFlow: "one wrapping row",
  },
  {
    level: "tailored",
    templateId: "compact_exec",
    skillsFlow: "inline",
    verticalMargin: 0.44,
    contactFlow: "one wrapping row",
  },
  {
    level: "aggressive",
    templateId: "technical_matrix",
    skillsFlow: "matrix",
    verticalMargin: 0.48,
    contactFlow: "one row per contact",
  },
] as const)(
  "budgets the first $templateId draft and preserves the shared prefix across $level jobs",
  async ({ level, templateId, skillsFlow, verticalMargin, contactFlow }) => {
    const seed = createSeed();
    const profile = seed.profile;
    profile.experiences[0]!.achievements = Array.from(
      { length: 12 },
      (_, index) =>
        `Led design-system rollout milestone ${index + 1} across core surfaces.`,
    );
    profile.education[0]!.summary =
      "Focused on product design.\nResearched accessible tools.";
    const template = ResumeTemplateDefinitionSchema.parse({
      id: templateId,
      label: "Selected template",
      description: "A synthetic template definition for the selected layout.",
      density: "balanced",
      applyEligible: true,
    });
    const chatWithTools = vi
      .fn<AgentCapableJobFinderAiClient["chatWithTools"]>()
      .mockResolvedValue({
        toolCalls: [
          {
            id: "write",
            type: "function",
            function: {
              name: "compose_resume_proposal",
              arguments: JSON.stringify({
                proposal: {
                  summary: {
                    text: "Built accessible design systems.",
                    evidenceRefs: ["profile:summary"],
                    jobRef: "keySkills:0",
                  },
                },
              }),
            },
          },
        ],
      });
    const agent = { ...createDeterministicJobFinderAiClient(), chatWithTools };
    const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
      (request) =>
        runResumeGenerationAgentTask({
          client: agent,
          request,
          substantivePrompt: buildResumeRewriteProposalPrompt(
            request.searchPreferences.tailoringMode,
            Boolean(request.currentResume),
          ),
        }),
    );
    const renderResumeArtifact = vi
      .fn<ResumeWriterDeps["documentManager"]["renderResumeArtifact"]>()
      .mockResolvedValue({
        format: "pdf",
        fileName: "synthetic.pdf",
        storagePath: null,
        pageCount: 2,
      });
    const jobs = ["Figma", "React"].map((skill, index) =>
      JobDetailSchema.parse({
        id: index + 1,
        title: `${skill} Engineer`,
        company: "Synthetic Co",
        location: "London",
        workModes: ["remote"],
        stage: "shortlisted",
        stageChangedAt: "2026-11-29T00:00:00.000Z",
        stageNote: null,
        salaryText: null,
        fitScore: null,
        fitSummary: null,
        searchId: null,
        sourceLabel: "Employer",
        sourceCount: 1,
        postedAt: null,
        postedAtText: null,
        foundAt: "2026-11-29T00:00:00.000Z",
        url: `https://employer.example.test/${index + 1}`,
        applyUrl: null,
        seenAt: "2026-11-29T00:00:00.000Z",
        description: `We use ${skill} to build design systems.`,
        summary: null,
        seniority: null,
        employmentType: null,
        salary: null,
        facts: { keySkills: [skill] },
        fit: null,
        sightings: [],
      }),
    );
    for (const job of jobs) {
      const draft = await writeResume(
        {
          aiClient: { ...agent, createResumeDraft },
          documentManager: {
            listResumeTemplates: () => [template],
            renderResumeArtifact,
          },
        },
        {
          profile,
          job,
          level,
          searchPreferences: seed.searchPreferences,
          settings: { ...seed.settings, resumeTemplateId: templateId },
        },
      );
      expect(draft?.writerReview?.lines[0]).toMatchObject({
        writtenText: "Built accessible design systems.",
        jobRefs: ["keySkills:0"],
        evidenceRefs: ["profile:summary"],
      });
    }
    expect(chatWithTools).toHaveBeenCalledTimes(2);
    expect(renderResumeArtifact).toHaveBeenCalledTimes(2);
    const prefixes = [];
    for (const [
      index,
      [messages, , options],
    ] of chatWithTools.mock.calls.entries()) {
      const opening = messages.find(
        (message) => message.role === "user",
      )!.content;
      const prefix = `${options?.stableLead}${options?.stableLeadEnd}`;
      expect(opening.startsWith(prefix)).toBe(true);
      prefixes.push(prefix);
      expect(options?.stableSystem).toContain(
        "78–82% of the combined printable height",
      );
      expect(options?.stableSystem).toContain(
        "lengthBudget.targetSummaryWords",
      );
      expect(options?.stableSystem).toContain("Never pad the opening");
      expect(options?.stableSystem).toContain(
        "Resolve unsupported wording yourself",
      );
      expect(options?.stableSystem).not.toMatch(
        /person confirmations|Lines to confirm/,
      );
      expect(options?.stableSystem).toContain("jobRef");
      expect(opening).not.toContain("currentResume");
      expect(options?.stableSystem).toContain(
        "you may omit languagePresentation",
      );
      expect(options?.stableSystem).not.toContain("up to six");
      const prompt = JSON.parse(opening) as {
        groundingEvidence: { items: Array<{ id: string; text: string }> };
        languageFields: WireLanguageField[];
        lengthBudget: { approximateBulletsPerRole: string };
        jobLanguageFieldChanges?: {
          upsert?: WireLanguageField[];
          removedIds?: string[];
        };
        templateLayout: {
          keepTogether: string[];
          printableInches: { height: number };
          retainedSourceLines: {
            skillItems: number;
            sections: Array<{ section: string; bulletLines: number }>;
          };
        };
      };
      expect(prompt).toMatchObject({
        targetPageCount: 2,
        lengthBudget: {
          approximateWords: 320,
          firstDraftTargetLines: 68,
          targetSummaryWords: { min: 28, max: 42, maxRenderedLines: 3 },
        },
        targetJob: { title: jobs[index]!.title },
        templateLayout: {
          templateId,
          marginInches: { vertical: verticalMargin },
          header: { contacts: contactFlow },
          skills: { flow: skillsFlow },
          education: { position: "supporting" },
          retainedSourceLines: { headlineLines: 1 },
        },
      });
      expect(prompt.lengthBudget.approximateBulletsPerRole).toContain(
        "2-3 for the 2 most relevant recent roles, 1-2 for earlier roles",
      );
      expect(prompt.templateLayout.printableInches.height).toBeCloseTo(
        11 - 2 * verticalMargin,
      );
      expect(prompt.templateLayout.keepTogether.join(" ")).toContain(
        "first bullet",
      );
      const retained = prompt.templateLayout.retainedSourceLines;
      expect(retained.skillItems).toBeGreaterThan(0);
      expect(
        retained.sections.find(({ section }) => section === "Education"),
      ).toMatchObject({ entryHeadingLines: 1, proseLines: 2 });
      const experience = retained.sections.find(
        ({ section }) => section === "Experience",
      )!;
      expect(experience).toMatchObject({ entryHeadingLines: 1 });
      expect(experience.bulletLines).toBeGreaterThan(0);
      expect(options?.reasoningTask).toBe("resume_writer");
      const evidence = new Map<string, string>(
        prompt.groundingEvidence.items.map(({ id, text }) => [id, text]),
      );
      const targets = new Map<string, string>();
      for (const field of [
        ...prompt.languageFields,
        ...(prompt.jobLanguageFieldChanges?.upsert ?? []),
      ]) {
        targets.set(field.id, field.text ?? evidence.get(field.evidenceRef)!);
      }
      for (const id of prompt.jobLanguageFieldChanges?.removedIds ?? [])
        targets.delete(id);
      expect(targets).toEqual(
        new Map(
          createResumeDraft.mock.calls[index]![0].languageFields?.map(
            ({ id, text }) => [id, text],
          ),
        ),
      );
    }
    expect(createResumeDraft.mock.calls[0]![0].languageFields).not.toEqual(
      createResumeDraft.mock.calls[1]![0].languageFields,
    );
    expect(prefixes[0]).toBe(prefixes[1]);
    expect(chatWithTools.mock.calls[0]![2]?.stableSystem).toBe(
      chatWithTools.mock.calls[1]![2]?.stableSystem,
    );
  },
);

function profileWith(
  headline: string,
  titles: readonly string[],
  yearsExperience: number,
): CandidateProfile {
  const seed = createSeed().profile;
  const template = seed.experiences[0]!;
  return {
    ...seed,
    headline,
    yearsExperience,
    experiences: titles.map((title, index) => ({
      ...template,
      id: `experience_${index}`,
      title,
      isCurrent: index === 0,
    })),
  };
}

describe("resume headline alignment without keyword-table vetoes (ADR 0079)", () => {
  it.each([
    [
      "Backend Engineer (Go) - Remote",
      "Principal Frontend Engineer",
      12,
      "Backend Engineer",
    ],
    [
      "Senior Software Engineer",
      "Software Engineer",
      2,
      "Senior Software Engineer",
    ],
    [
      "Langfuse - Senior Software Engineer, SDK",
      "Full-Stack Engineer",
      7,
      "Senior Software Engineer, SDK",
    ],
    [
      "Remote Senior Fullstack Engineer (m/f/d)",
      "Full-Stack Engineer",
      7,
      "Senior Fullstack Engineer",
    ],
    [
      "Hybrid - Staff Backend Engineer",
      "Senior Backend Engineer",
      9,
      "Staff Backend Engineer",
    ],
    [
      "On-site Senior Platform Engineer",
      "Platform Engineer",
      5,
      "Senior Platform Engineer",
    ],
    [
      "Freelance Frontend Engineer",
      "Frontend Engineer",
      6,
      "Frontend Engineer",
    ],
  ])(
    "aggressive leads with clean role title '%s' for a %s (%i years) without a keyword rank veto",
    async (jobTitle, ownTitle, years, expectedHeadline) => {
      const seed = createSeed();
      const profile = profileWith(ownTitle, [ownTitle], years);
      const job = JobDetailSchema.parse({
        id: 501,
        url: "https://employer.example.test/jobs/501",
        applyUrl: "https://employer.example.test/jobs/501/apply",
        title: jobTitle,
        company: "Signal Systems",
        location: "Remote",
        workModes: ["remote"],
        stage: "shortlisted",
        stageChangedAt: "2026-11-29T00:00:00.000Z",
        stageNote: null,
        salaryText: null,
        fitScore: 80,
        fitSummary: "Good fit.",
        searchId: null,
        sourceLabel: "Employer",
        sourceCount: 1,
        seenAt: "2026-11-29T00:00:00.000Z",
        postedAt: "2026-11-28T00:00:00.000Z",
        foundAt: "2026-11-29T00:00:00.000Z",
        seniority: null,
        employmentType: "Full-time",
        salary: { min: null, max: null, currency: null },
        summary: "Build reliable backend services.",
        description:
          "Build reliable backend services across distributed teams.",
        facts: {},
        fit: null,
        sightings: [],
      });
      const template = ResumeTemplateDefinitionSchema.parse({
        id: seed.settings.resumeTemplateId,
        label: "Classic ATS",
        description: "Clean single-column ATS resume",
        density: "balanced",
        applyEligible: true,
      });
      let receivedHeadline: string | null | undefined;
      const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
        (input) => {
          receivedHeadline = input.resumeHeadline;
          return Promise.resolve(
            completeTailoredResumeDraft(
              {
                summary: profile.summary,
                recommendedTemplateId: template.id,
                languagePresentation: {
                  language: "English",
                  listingLanguage: "English",
                  translations: [],
                },
              },
              input,
            ),
          );
        },
      );
      const written = await writeResume(
        {
          aiClient: { createResumeDraft } as unknown as JobFinderAiClient,
          documentManager: {
            listResumeTemplates: () => [template],
            renderResumeArtifact: vi.fn() as never,
            discardResumeArtifact: vi.fn() as never,
          },
        },
        {
          profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
          job,
          level: "aggressive",
        },
      );
      expect(receivedHeadline).toBe(expectedHeadline);
      expect(written?.identity?.headline).toBe(expectedHeadline);
    },
  );

  it("rejects bare product names and work-arrangement prefixes in looksLikeCleanRoleTitle", async () => {
    const { extractCleanRoleTitle, looksLikeCleanRoleTitle } =
      await import("../internal/resume-workspace-structure");
    expect(looksLikeCleanRoleTitle("Langfuse")).toBe(false);
    expect(looksLikeCleanRoleTitle("Remote Senior Fullstack Engineer")).toBe(
      false,
    );
    expect(looksLikeCleanRoleTitle("Hybrid Staff Engineer")).toBe(false);
    expect(looksLikeCleanRoleTitle("On-site Backend Engineer")).toBe(false);
    expect(looksLikeCleanRoleTitle("Freelance Frontend Engineer")).toBe(false);
    expect(looksLikeCleanRoleTitle("Senior Software Engineer, SDK")).toBe(true);
    expect(looksLikeCleanRoleTitle("Senior Fullstack Engineer")).toBe(true);
    expect(
      extractCleanRoleTitle("ClickHouse Cloud - Senior Software Engineer", {
        company: "ClickHouse",
      }),
    ).toBe("Senior Software Engineer");
  });

  it("preserves the writer model's returned headline instead of overwriting it", async () => {
    const seed = createSeed();
    const profile = profileWith(
      "Full-Stack Engineer",
      ["Full-Stack Engineer"],
      7,
    );
    const job = JobDetailSchema.parse({
      id: 502,
      url: "https://employer.example.test/jobs/502",
      applyUrl: "https://employer.example.test/jobs/502/apply",
      title: "Langfuse - Senior Software Engineer, SDK",
      company: "ClickHouse",
      location: "Remote",
      workModes: ["remote"],
      stage: "shortlisted",
      stageChangedAt: "2026-11-29T00:00:00.000Z",
      stageNote: null,
      salaryText: null,
      fitScore: 88,
      fitSummary: "Strong fit.",
      searchId: null,
      sourceLabel: "Employer",
      sourceCount: 1,
      seenAt: "2026-11-29T00:00:00.000Z",
      postedAt: "2026-11-28T00:00:00.000Z",
      foundAt: "2026-11-29T00:00:00.000Z",
      seniority: "Senior",
      employmentType: "Full-time",
      salary: { min: null, max: null, currency: null },
      summary: "Build TypeScript and Python SDKs.",
      description: "Build TypeScript and Python SDKs for observability.",
      facts: {},
      fit: null,
      sightings: [],
    });
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic ATS",
      description: "Clean single-column ATS resume",
      density: "balanced",
      applyEligible: true,
    });

    const createViaTranslation = vi.fn<JobFinderAiClient["createResumeDraft"]>(
      (input) =>
        Promise.resolve(
          completeTailoredResumeDraft(
            {
              summary: profile.summary,
              recommendedTemplateId: template.id,
              languagePresentation: {
                language: "English",
                listingLanguage: "English",
                translations: [
                  { id: "headline", text: "Senior SDK & TypeScript Engineer" },
                ],
              },
            },
            input,
          ),
        ),
    );
    const fromTranslation = await writeResume(
      {
        aiClient: {
          createResumeDraft: createViaTranslation,
        } as unknown as JobFinderAiClient,
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: vi.fn() as never,
          discardResumeArtifact: vi.fn() as never,
        },
      },
      {
        profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level: "aggressive",
      },
    );
    expect(fromTranslation?.identity?.headline).toBe(
      "Senior SDK & TypeScript Engineer",
    );

    const createViaDirectHeadline = vi.fn<
      JobFinderAiClient["createResumeDraft"]
    >((input) =>
      Promise.resolve({
        ...completeTailoredResumeDraft(
          {
            summary: profile.summary,
            recommendedTemplateId: template.id,
            languagePresentation: {
              language: "English",
              listingLanguage: "English",
              translations: [],
            },
          },
          input,
        ),
        headline: "Senior Developer Tools Engineer",
      }),
    );
    const fromDirect = await writeResume(
      {
        aiClient: {
          createResumeDraft: createViaDirectHeadline,
        } as unknown as JobFinderAiClient,
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: vi.fn() as never,
          discardResumeArtifact: vi.fn() as never,
        },
      },
      {
        profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level: "aggressive",
      },
    );
    expect(fromDirect?.identity?.headline).toBe(
      "Senior Developer Tools Engineer",
    );
  });
});

it.each(["Kenntnisse", "Compétences", "スキル"])(
  "carries %s to a skills section created during writing",
  async (label) => {
    const { applyResumeLanguage, collectResumeLanguageFields } =
      await import("../internal/resume-workspace-language");
    const { seedResumeDraft } =
      await import("../internal/resume-workspace-structure");
    const seed = createSeed();
    const draft = seedResumeDraft({
      profile: seed.profile,
      job: seed.savedJobs[0]!,
      templateId: seed.settings.resumeTemplateId,
    });
    const skills = draft.sections.find(
      (section) => section.id === "section_skills",
    )!;
    draft.sections = draft.sections.filter(
      (section) => section.id !== "section_additional_skills",
    );
    draft.sections.push({
      ...structuredClone(skills),
      id: "section_additional_skills",
      label: "Additional Skills",
    });
    expect(collectResumeLanguageFields(draft)).toContainEqual({
      id: "section_additional_skills:label",
      text: "Additional Skills",
    });
    const result = applyResumeLanguage(draft, {
      language: label,
      translations: [{ id: "section_skills:label", text: label }],
    });
    expect(result.sections.at(-1)!.label).toBe(label);
    const explicit = applyResumeLanguage(draft, {
      language: label,
      translations: [
        { id: "section_skills:label", text: label },
        { id: "section_additional_skills:label", text: `${label} +` },
      ],
    });
    expect(explicit.sections.at(-1)!.label).toBe(`${label} +`);
  },
);

it("detects restored source prose beside translated fields without assuming a language or script", async () => {
  const { hasUntranslatedResumeSourceProse } =
    await import("../internal/resume-workspace-language");
  const { seedResumeDraft } =
    await import("../internal/resume-workspace-structure");
  const seed = createSeed();
  const profile = {
    ...seed.profile,
    summary: "Built accessible public services with measurable results.",
  };
  const draft = seedResumeDraft({
    profile,
    job: seed.savedJobs[0]!,
    templateId: seed.settings.resumeTemplateId,
  });
  draft.writtenLanguage = "German";
  expect(hasUntranslatedResumeSourceProse(draft, profile)).toBe(false);
  draft.sections[0]!.sourceRefs.push({
    id: "original",
    sourceKind: "resume",
    sourceId: `draft:${draft.id}:field:headline`,
    snippet: "Engineer",
  });
  expect(hasUntranslatedResumeSourceProse(draft, profile)).toBe(true);
  profile.summary = "";
  profile.experiences = [];
  profile.projects = [];
  expect(hasUntranslatedResumeSourceProse(draft, profile)).toBe(false);
});

it("assembles skills case-insensitively without code injecting listing keywords", async () => {
  const { seedResumeDraft } =
    await import("../internal/resume-workspace-structure");
  const seed = createSeed();
  seed.profile.skills = ["GraphQL", "graphql", "GRAPHQL", "CI/CD pipelines"];
  seed.profile.skillGroups.coreSkills = ["graphql", "CI/CD pipelines"];
  const draft = seedResumeDraft({
    profile: seed.profile,
    job: seed.savedJobs[0]!,
    templateId: seed.settings.resumeTemplateId,
  });
  const skills = draft.sections
    .filter((section) => section.kind === "skills")
    .flatMap((section) => section.bullets.map((bullet) => bullet.text));
  expect(
    skills.filter((skill) => skill.toLowerCase() === "graphql"),
  ).toHaveLength(1);
  expect(
    skills.filter((skill) => skill.toLowerCase() === "ci/cd pipelines"),
  ).toHaveLength(1);
});

it("forbids German and job-ad gender suffixes on personal CV titles in the localization prompt", async () => {
  const { writeResumeLanguage } =
    await import("../internal/resume-workspace-language");
  const { seedResumeDraft } =
    await import("../internal/resume-workspace-structure");
  const seed = createSeed();
  const draft = seedResumeDraft({
    profile: seed.profile,
    job: seed.savedJobs[0]!,
    templateId: seed.settings.resumeTemplateId,
  });
  const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
    (messages) => {
      const payload = JSON.parse(messages[1]!.content) as {
        fields: Array<{ id: string; text: string }>;
      };
      return Promise.resolve({
        content: JSON.stringify({
          language: "German",
          listingLanguage: "German",
          translations: payload.fields,
        }),
      });
    },
  );
  await writeResumeLanguage({
    aiClient: { chatWithTools },
    draft,
    job: seed.savedJobs[0]!,
  });
  const systemPrompt = chatWithTools.mock.calls[0]?.[0][0]?.content ?? "";
  expect(systemPrompt).toContain(":in");
  expect(systemPrompt).toContain("(m/w/d)");
  expect(systemPrompt).toContain("(f/m/d)");
  expect(systemPrompt).toMatch(/single person/i);
  expect(systemPrompt).toMatch(/past or current job titles/i);
});

it.each(["tailored", "aggressive"] as const)(
  "re-runs PDF page-fit check after localization and tightens a German draft that overflows onto page 3 (%s)",
  async (level) => {
    const seed = createSeed();
    const profile: CandidateProfile = {
      ...seed.profile,
      summary: "Built accessible public services with measurable results.",
      experiences: [
        {
          ...seed.profile.experiences[0]!,
          id: "exp_1",
          title: "Senior Product Engineer",
          summary: "Led end-to-end engineering delivery for public services.",
          achievements: Array.from(
            { length: 12 },
            (_, index) =>
              `Built accessible public service capability ${index + 1} with measurable results across teams.`,
          ),
        },
      ],
    };
    const job = JobDetailSchema.parse({
      id: 129,
      url: "https://employer.example.test/jobs/129",
      applyUrl: "https://employer.example.test/jobs/129/apply",
      title: "Senior Produktentwickler:in (m/w/d)",
      company: "Buying Labs GmbH",
      location: "Berlin, Germany",
      workModes: ["hybrid"],
      stage: "shortlisted",
      stageChangedAt: "2026-11-29T00:00:00.000Z",
      stageNote: null,
      salaryText: null,
      fitScore: 85,
      fitSummary: "Strong fit.",
      searchId: null,
      sourceLabel: "Employer",
      sourceCount: 1,
      seenAt: "2026-11-29T00:00:00.000Z",
      postedAt: "2026-11-28T00:00:00.000Z",
      foundAt: "2026-11-29T00:00:00.000Z",
      seniority: "Senior",
      employmentType: "Full-time",
      salary: { min: null, max: null, currency: null },
      summary: "Entwicklung skalierbarer Webanwendungen.",
      description:
        "Wir suchen eine erfahrene Fachkraft für die Entwicklung skalierbarer Webanwendungen im Team.",
      facts: {},
      fit: {
        score: 85,
        summary: "Strong fit.",
        reasons: [],
        gaps: [],
        scoredAt: "2026-11-29T00:00:00.000Z",
      },
      sightings: [
        {
          sourceId: "source_1",
          sourceLabel: "Employer",
          url: "https://employer.example.test/jobs/129",
          applyUrl: "https://employer.example.test/jobs/129/apply",
          seenAt: "2026-11-29T00:00:00.000Z",
        },
      ],
    });
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic ATS",
      description: "Clean single-column ATS resume",
      density: "balanced",
      applyEligible: true,
    });

    const renderResumeArtifact = vi.fn(
      ({ renderDocument }: { renderDocument: ResumeRenderDocument }) => {
        const hasExpandedGermanSummary = renderDocument.sections.some((s) =>
          s.text?.includes("EXTENDED_OVERFLOW_GERMAN"),
        );
        return Promise.resolve({
          fileName: "resume.pdf",
          filePath: "/tmp/resume.pdf",
          pageCount: hasExpandedGermanSummary ? 3 : 2,
          lastPageFillRatio: hasExpandedGermanSummary ? 0.12 : 0.88,
          lastPageLineCount: hasExpandedGermanSummary ? 4 : 38,
          warnings: [],
        });
      },
    );
    const discardResumeArtifact = vi.fn(() => Promise.resolve());
    const traceDir = mkdtempSync(join(tmpdir(), "nestor-writer-localization-"));
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", traceDir);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(traceDir, { recursive: true, force: true });
    });

    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const payload = JSON.parse(messages[1]!.content) as {
        pageCount?: number;
        fields: Array<{ id: string; text: string }>;
      };
      const isTighteningPass = typeof payload.pageCount === "number";
      traceEvent("test_writer_call", {
        phase: isTighteningPass ? "tightening" : "translation",
      });
      return Promise.resolve({
        content: JSON.stringify({
          language: "German",
          listingLanguage: "German",
          translations: payload.fields.map((field) => {
            if (field.id === "section_summary:text") {
              return {
                id: field.id,
                text: isTighteningPass
                  ? "Erfahrener Softwareentwickler mit messbaren Ergebnissen."
                  : "EXTENDED_OVERFLOW_GERMAN Erfahrener Softwareentwickler mit sehr ausführlicher Beschreibung für öffentliche Dienste.",
              };
            }
            return field;
          }),
        }),
      });
    });

    const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
      async (input) => {
        traceEvent("test_writer_call", { phase: "generation" });
        const draft = completeTailoredResumeDraft(
          {
            summary: profile.summary,
            recommendedTemplateId: template.id,
            languagePresentation: {
              language: "German",
              listingLanguage: "German",
              translations: [
                { id: "section_skills:label", text: "Kenntnisse" },
                {
                  id: "experience_exp_1:title",
                  text: "Senior Produktentwickler",
                },
              ],
            },
          },
          input,
        );
        // Simulate createResumeDraft running its pre-localization preview fit check (2 pages).
        await input.renderPreview?.({
          draft,
          templateId: template.id,
        });
        return draft;
      },
    );

    const written = await writeResume(
      {
        aiClient: {
          createResumeDraft,
          chatWithTools,
        } as unknown as JobFinderAiClient,
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: renderResumeArtifact as never,
          discardResumeArtifact: discardResumeArtifact as never,
        },
      },
      {
        profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level,
      },
    );

    // 1) createResumeDraft's pre-localization preview (2p)
    // 2) post-localization preview sees German overflow (3p, 4 lines)
    // 3) post-tightening preview verifies German draft fits (2p)
    expect(renderResumeArtifact).toHaveBeenCalledTimes(3);
    expect(discardResumeArtifact).toHaveBeenCalledTimes(3);
    // 1) writeResumeLanguage (translation)
    // 2) tightenLocalizedResumeLanguage (page-3 overflow tightening)
    expect(chatWithTools).toHaveBeenCalledTimes(2);
    const writerCalls = readFileSync(
      join(traceDir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ event }) => event === "test_writer_call");
    expect(
      writerCalls.map(({ phase, jobId, runId }) => ({ phase, jobId, runId })),
    ).toEqual(
      ["generation", "translation", "tightening"].map((phase) => ({
        phase,
        jobId: 129,
        runId: "resume_writer_job_129",
      })),
    );
    const tightenUserPayload = JSON.parse(
      chatWithTools.mock.calls[1]![0][1]!.content,
    ) as {
      pageCount: number;
      targetPageCount: number;
      lastPageLineCount: number;
    };
    expect(tightenUserPayload).toMatchObject({
      pageCount: 3,
      targetPageCount: 2,
      lastPageLineCount: 4,
    });
    const tightenSystemPrompt = chatWithTools.mock.calls[1]![0][0]!.content;
    expect(tightenSystemPrompt).toContain(":in");
    expect(tightenSystemPrompt).toContain("(m/w/d)");
    expect(tightenSystemPrompt).toContain("(f/m/d)");

    const summary = written?.sections.find(
      (section) => section.id === "section_summary",
    );
    expect(summary?.text).toBe(
      "Erfahrener Softwareentwickler mit messbaren Ergebnissen.",
    );
  },
);

it.each(["tailored", "aggressive"] as const)(
  "succeeds when post-localization page-fit tightening returns only changed fields or malformed output without failing a valid localized draft (%s)",
  async (level) => {
    const seed = createSeed();
    const profile: CandidateProfile = {
      ...seed.profile,
      summary: "Built accessible public services with measurable results.",
    };
    const job = JobDetailSchema.parse({
      id: 130,
      url: "https://employer.example.test/jobs/130",
      applyUrl: "https://employer.example.test/jobs/130/apply",
      title: "AI Engineer (Mid-level)",
      company: "Example Associates",
      location: "Remote",
      workModes: ["remote"],
      stage: "shortlisted",
      stageChangedAt: "2026-12-08T00:00:00.000Z",
      stageNote: null,
      salaryText: null,
      fitScore: 85,
      fitSummary: "Strong fit.",
      searchId: null,
      sourceLabel: "Employer",
      sourceCount: 1,
      seenAt: "2026-12-08T00:00:00.000Z",
      postedAt: "2026-12-08T00:00:00.000Z",
      foundAt: "2026-12-08T00:00:00.000Z",
      seniority: "Mid-level",
      employmentType: "Full-time",
      salary: { min: null, max: null, currency: null },
      summary: "Entwicklung von KI-Systemen.",
      description: "Wir suchen einen AI Engineer für moderne KI-Systeme.",
      facts: {},
      fit: {
        score: 85,
        summary: "Strong fit.",
        reasons: [],
        gaps: [],
        scoredAt: "2026-12-08T00:00:00.000Z",
      },
      sightings: [
        {
          sourceId: "source_1",
          sourceLabel: "Employer",
          url: "https://employer.example.test/jobs/130",
          applyUrl: "https://employer.example.test/jobs/130/apply",
          seenAt: "2026-12-08T00:00:00.000Z",
        },
      ],
    });
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic ATS",
      description: "Clean single-column ATS resume",
      density: "balanced",
      applyEligible: true,
    });

    const createResumeDraft = vi.fn<JobFinderAiClient["createResumeDraft"]>(
      (input) =>
        Promise.resolve(
          completeTailoredResumeDraft(
            {
              summary: profile.summary,
              recommendedTemplateId: template.id,
              languagePresentation: {
                language: "German",
                listingLanguage: "German",
                translations: [
                  { id: "section_skills:label", text: "Kenntnisse" },
                  {
                    id: `experience_${profile.experiences[0]!.id}:title`,
                    text: "KI-Entwickler",
                  },
                ],
              },
            },
            input,
          ),
        ),
    );

    // Case 1: Tightening returns ONLY the tightened summary field (partial coverage).
    const renderPartial = vi.fn(
      ({ renderDocument }: { renderDocument: ResumeRenderDocument }) => {
        const overflow = renderDocument.sections.some((s) =>
          s.text?.includes("EXTENDED_PARTIAL_OVERFLOW"),
        );
        return Promise.resolve({
          fileName: "resume.pdf",
          filePath: "/tmp/resume.pdf",
          pageCount: overflow ? 3 : 2,
          lastPageFillRatio: overflow ? 0.1 : 0.85,
          lastPageLineCount: overflow ? 3 : 36,
          warnings: [],
        });
      },
    );
    const chatPartial = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      (messages) => {
        const payload = JSON.parse(messages[1]!.content) as {
          pageCount?: number;
          fields: Array<{ id: string; text: string }>;
        };
        if (typeof payload.pageCount === "number") {
          return Promise.resolve({
            content: JSON.stringify({
              language: "German",
              listingLanguage: "German",
              translations: [
                {
                  id: "section_summary:text",
                  text: "Kompakter KI-Entwickler mit messbaren Ergebnissen.",
                },
              ],
            }),
          });
        }
        return Promise.resolve({
          content: JSON.stringify({
            language: "German",
            listingLanguage: "German",
            translations: payload.fields.map((field) =>
              field.id === "section_summary:text"
                ? {
                    id: field.id,
                    text: "EXTENDED_PARTIAL_OVERFLOW Sehr ausführliche Zusammenfassung.",
                  }
                : field,
            ),
          }),
        });
      },
    );

    const partialResult = await writeResume(
      {
        aiClient: {
          createResumeDraft,
          chatWithTools: chatPartial,
        } as unknown as JobFinderAiClient,
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: renderPartial as never,
          discardResumeArtifact: vi.fn(() => Promise.resolve()) as never,
        },
      },
      {
        profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level,
      },
    );
    expect(
      partialResult?.sections.find((s) => s.id === "section_summary")?.text,
    ).toBe("Kompakter KI-Entwickler mit messbaren Ergebnissen.");

    // Case 2: Tightening returns malformed non-JSON text -> keeps the already-valid localized draft.
    const chatMalformed = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const payload = JSON.parse(messages[1]!.content) as {
        pageCount?: number;
        fields: Array<{ id: string; text: string }>;
      };
      if (typeof payload.pageCount === "number") {
        return Promise.resolve({ content: "not valid json at all" });
      }
      return Promise.resolve({
        content: JSON.stringify({
          language: "German",
          listingLanguage: "German",
          translations: payload.fields.map((field) =>
            field.id === "section_summary:text"
              ? {
                  id: field.id,
                  text: "EXTENDED_PARTIAL_OVERFLOW Gültige übersetzte Zusammenfassung.",
                }
              : field,
          ),
        }),
      });
    });

    const fallbackResult = await writeResume(
      {
        aiClient: {
          createResumeDraft,
          chatWithTools: chatMalformed,
        } as unknown as JobFinderAiClient,
        documentManager: {
          listResumeTemplates: () => [template],
          renderResumeArtifact: renderPartial as never,
          discardResumeArtifact: vi.fn(() => Promise.resolve()) as never,
        },
      },
      {
        profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
        job,
        level,
      },
    );
    expect(
      fallbackResult?.sections.find((s) => s.id === "section_summary")?.text,
    ).toBe("EXTENDED_PARTIAL_OVERFLOW Gültige übersetzte Zusammenfassung.");

    // Case 3: Terminal provider HTTP error (e.g. 404) during tightening MUST propagate,
    // never be swallowed into the malformed-JSON fallback.
    const chatHttp404 = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      (messages) => {
        const payload = JSON.parse(messages[1]!.content) as {
          pageCount?: number;
          fields: Array<{ id: string; text: string }>;
        };
        if (typeof payload.pageCount === "number") {
          return Promise.reject(
            new ModelRequestHttpError("Model endpoint not found", 404, null),
          );
        }
        return Promise.resolve({
          content: JSON.stringify({
            language: "German",
            listingLanguage: "German",
            translations: payload.fields.map((field) =>
              field.id === "section_summary:text"
                ? {
                    id: field.id,
                    text: "EXTENDED_PARTIAL_OVERFLOW Gültige übersetzte Zusammenfassung.",
                  }
                : field,
            ),
          }),
        });
      },
    );

    await expect(
      writeResume(
        {
          aiClient: {
            createResumeDraft,
            chatWithTools: chatHttp404,
          } as unknown as JobFinderAiClient,
          documentManager: {
            listResumeTemplates: () => [template],
            renderResumeArtifact: renderPartial as never,
            discardResumeArtifact: vi.fn(() => Promise.resolve()) as never,
          },
        },
        {
          profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
          job,
          level,
        },
      ),
    ).rejects.toMatchObject({ status: 404 });
  },
);
