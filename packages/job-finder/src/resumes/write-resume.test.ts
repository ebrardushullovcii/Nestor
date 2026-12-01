import {
  completeTailoredResumeDraft,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  JobDetailSchema,
  ResumeTemplateDefinitionSchema,
  type CandidateProfile,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import { isPlausibleAggressiveHeadline, writeResume } from "./write-resume";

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

describe("aggressive headline policy", () => {
  it.each([
    ["Backend Engineer", "Principal Frontend Engineer", 12, false],
    ["Software Engineer", "Software Developer", 6, true],
    ["Lifecycle Marketing Manager", "Marketing Manager", 9, true],
    ["Instructional Designer", "Teacher", 8, true],
    ["Senior Software Engineer", "Software Engineer", 6, true],
    [
      "Senior AI Data & Analytics Engineer II",
      "Principal Frontend Engineer",
      15,
      true,
    ],
    ["Senior Software Engineer", "Software Engineer", 2, false],
    ["Engineering Manager", "Senior Software Engineer", 10, true],
    ["Director of Engineering", "Engineering Manager", 12, false],
    ["Registered Nurse", "Teacher", 10, false],
    ["Director Registered Nurse", "Teacher", 10, false],
    ["Director Data Analyst", "Data Science Student", 1, false],
    ["Junior Marketing Coordinator", "Marketing Director", 17, false],
    ["Backend Engineer", "Warehouse Operations Manager", 10, false],
  ])("%s for a %s (%i years) is %s", (target, ownTitle, years, expected) => {
    expect(
      isPlausibleAggressiveHeadline(
        target,
        profileWith(ownTitle, [ownTitle], years),
      ),
    ).toBe(expected);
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

    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const payload = JSON.parse(messages[1]!.content) as {
        pageCount?: number;
        fields: Array<{ id: string; text: string }>;
      };
      const isTighteningPass = typeof payload.pageCount === "number";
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
        const draft = completeTailoredResumeDraft(
          {
            summary: profile.summary,
            recommendedTemplateId: template.id,
            languagePresentation: {
              language: "German",
              listingLanguage: "German",
              translations: [
                { id: "section_skills:label", text: "Kenntnisse" },
                { id: "experience_exp_1:title", text: "Senior Produktentwickler" },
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
