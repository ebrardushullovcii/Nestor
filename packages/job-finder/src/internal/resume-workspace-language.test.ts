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
  });
});
