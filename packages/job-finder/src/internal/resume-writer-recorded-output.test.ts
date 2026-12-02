import { describe, expect, test } from "vitest";
import { CandidateProfileSchema } from "@nestor/contracts";
import { completeTailoredResumeDraft } from "@nestor/ai-providers";
import { createSeed } from "../profile-service.test-support";
import { buildResumeDraftFromTailoredDraft } from "./resume-workspace-helpers";

const at = "2026-10-05T00:00:00.000Z";

describe("recorded synthetic writer responses", () => {
  test("R3-015/R3-097 preserves omitted source achievements, skill limits, qualifications and dates", () => {
    const seed = createSeed();
    const profile = CandidateProfileSchema.parse({
      ...seed.profile,
      skills: ["Articulate Rise (learning)", "Workday (basic)"],
      education: [
        {
          id: "ihk",
          schoolName: "Example College",
          degree: "Fachkraft für Lagerlogistik (IHK)",
          endDate: "2013",
        },
      ],
      certifications: [
        { id: "cert", name: "Example Certification", issueDate: "2017" },
        { id: "ils", name: "ILS renewed", issueDate: "2025" },
        { id: "course", name: "Clinical training", issueDate: "2019" },
      ],
      experiences: [
        {
          ...seed.profile.experiences[0]!,
          startDate: "2024",
          endDate: "2025",
          isCurrent: false,
          achievements: ["Designed the evaluation rubric for 120 learners."],
        },
      ],
    });
    // The recorded writer omitted all background and source achievement fields.
    const tailored = completeTailoredResumeDraft(
      {
        summary: {
          text: "Supported summary.",
          evidenceRefs: ["profile:summary"],
        },
        experienceEntries: [],
        educationEntries: [],
        certificationEntries: [],
      },
      {
        profile,
        job: seed.savedJobs[0]!,
        searchPreferences: {
          ...seed.searchPreferences,
          tailoringMode: "conservative",
        },
        settings: seed.settings,
        resumeText: profile.baseResume.textContent,
      },
    );
    const draft = buildResumeDraftFromTailoredDraft({
      job: seed.savedJobs[0]!,
      profile,
      draft: tailored,
      templateId: seed.settings.resumeTemplateId,
      createdAt: at,
      generationMethod: "ai",
    });
    const page = draft.sections
      .filter((section) => section.included)
      .flatMap((section) => [
        section.text,
        ...section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
        ...section.entries
          .filter((entry) => entry.included)
          .flatMap((entry) => [
            entry.title,
            entry.subtitle,
            entry.dateRange,
            entry.summary,
            ...entry.bullets
              .filter((bullet) => bullet.included)
              .map((bullet) => bullet.text),
          ]),
      ])
      .join("\n");
    for (const fact of [
      "Articulate Rise (learning)",
      "Workday (basic)",
      "Fachkraft für Lagerlogistik (IHK)",
      "2013",
      "2017",
      "2025",
      "2019",
      "120 learners",
    ])
      expect(page).toContain(fact);
  });
});
