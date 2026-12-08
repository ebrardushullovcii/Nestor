import type { JobFinderAiClient } from "@nestor/ai-providers";
import { describe, expect, it, vi } from "vitest";
import { createSeed } from "../test-fixtures";
import {
  tightenLocalizedResumeLanguage,
  writeResumeLanguage,
} from "./resume-workspace-language";
import { seedResumeDraft } from "./resume-workspace-structure";

describe("resume localization prompts", () => {
  it("instructs idiomatic target-language phrasing and concise first-pass page fit across modes", async () => {
    const seed = createSeed();
    const draft = seedResumeDraft({
      profile: seed.profile,
      job: seed.savedJobs[0]!,
      templateId: seed.settings.resumeTemplateId,
    });
    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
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
    });

    await writeResumeLanguage({
      aiClient: { chatWithTools },
      draft,
      job: seed.savedJobs[0]!,
      targetPageCount: 2,
    });

    const systemPrompt = chatWithTools.mock.calls[0]?.[0][0]?.content ?? "";
    const userPayload = JSON.parse(
      chatWithTools.mock.calls[0]?.[0][1]?.content ?? "{}",
    ) as { targetPageCount?: number };

    expect(systemPrompt).toContain("Hände-Entwicklung");
    expect(systemPrompt).toContain("praktische Entwicklung");
    expect(systemPrompt).toContain("in die 90er");
    expect(systemPrompt).toContain("Kundenzufriedenheit über 90 %");
    expect(systemPrompt).toMatch(/targetPageCount/i);
    expect(systemPrompt).toMatch(/first pass/i);
    expect(systemPrompt).toContain("Target page budget: 2 pages.");
    expect(userPayload.targetPageCount).toBe(2);

    await tightenLocalizedResumeLanguage({
      aiClient: { chatWithTools },
      draft,
      job: seed.savedJobs[0]!,
      pageCount: 3,
      targetPageCount: 2,
      lastPageLineCount: 4,
    });
    const tightenPrompt = chatWithTools.mock.calls[1]?.[0][0]?.content ?? "";
    expect(tightenPrompt).toContain("Hände-Entwicklung");
    expect(tightenPrompt).toContain("praktische Entwicklung");
    expect(tightenPrompt).toContain("Kundenzufriedenheit über 90 %");
    expect(tightenPrompt).toContain("Return ONLY the fields you shortened");
  });

  it("applies partial page-fit tightening updates without failing when unchanged fields are omitted, duplicated, fenced, or accompanied by unknown IDs", async () => {
    const seed = createSeed();
    const draft = {
      ...seedResumeDraft({
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        templateId: seed.settings.resumeTemplateId,
      }),
      writtenLanguage: "German",
      listingLanguage: "German",
    };
    const originalSkillsLabel = draft.sections.find(
      (section) => section.id === "section_skills",
    )?.label;

    const chatWithTools = vi
      .fn<NonNullable<JobFinderAiClient["chatWithTools"]>>()
      .mockResolvedValueOnce({
        content: [
          "```json",
          JSON.stringify({
            translations: [
              {
                id: "section_summary:text",
                text: "Zwischenfassung der Zusammenfassung.",
              },
              {
                id: "section_summary:text",
                text: "Kompakte Zusammenfassung für zwei Seiten.",
              },
              {
                id: "nonexistent_extra_field",
                text: "Should be ignored safely.",
              },
            ],
          }),
          "```",
        ].join("\n"),
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          language: "German",
          listingLanguage: "German",
          translations: [],
        }),
      });

    const first = await tightenLocalizedResumeLanguage({
      aiClient: { chatWithTools },
      draft,
      job: seed.savedJobs[0]!,
      pageCount: 3,
      targetPageCount: 2,
      lastPageLineCount: 3,
    });
    expect(first.changed).toBe(true);
    expect(
      first.draft.sections.find((section) => section.id === "section_summary")
        ?.text,
    ).toBe("Kompakte Zusammenfassung für zwei Seiten.");
    expect(
      first.draft.sections.find((section) => section.id === "section_skills")
        ?.label,
    ).toBe(originalSkillsLabel);
    expect(first.draft.writtenLanguage).toBe("German");

    const second = await tightenLocalizedResumeLanguage({
      aiClient: { chatWithTools },
      draft: first.draft,
      job: seed.savedJobs[0]!,
      pageCount: 3,
      targetPageCount: 2,
    });
    expect(second.changed).toBe(false);
    expect(second.draft).toBe(first.draft);
  });
});
