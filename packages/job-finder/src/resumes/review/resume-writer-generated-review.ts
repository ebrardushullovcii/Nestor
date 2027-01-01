import type { TailoredResumeDraft } from "@nestor/ai-providers";
import type { ResumeDraft } from "@nestor/contracts";

import type { RecordWriterCitation } from "./resume-writer-review-citation";

export function recordGeneratedSections(
  written: TailoredResumeDraft,
  draft: ResumeDraft,
  record: RecordWriterCitation,
) {
  const coreSkillSourcesByKey = new Map(
    (written.coreSkillSources ?? []).map((source) => [
      source.text.trim().toLowerCase(),
      source,
    ]),
  );
  const additionalSkillSourcesByKey = new Map(
    (written.additionalSkillSources ?? []).map((source) => [
      source.text.trim().toLowerCase(),
      source,
    ]),
  );
  for (const section of draft.sections) {
    if (section.kind === "summary") {
      record(`${section.id}:text`, section.text, written.summarySource);
    }
    if (
      (section.kind === "skills" || section.kind === "keywords") &&
      section.id !== "section_languages"
    ) {
      recordSkillSources(
        section,
        written,
        { coreSkillSourcesByKey, additionalSkillSourcesByKey },
        record,
      );
      continue;
    }
    if (section.kind !== "experience" && section.kind !== "projects") continue;
    for (const entry of section.entries) {
      const original =
        section.kind === "experience"
          ? written.experienceEntries.find(
              (item) => item.profileRecordId === entry.profileRecordId,
            )
          : written.projectEntries.find(
              (item) => item.profileRecordId === entry.profileRecordId,
            );
      if (!original) continue;
      record(
        `${entry.id}:summary`,
        entry.summary,
        original.summarySource,
        "outcomeSource" in original ? original.outcomeSource : undefined,
      );
      // The writer's selected lines are first. Hidden originals follow them.
      entry.bullets.forEach((bullet, index) => {
        if (index >= original.bullets.length) return;
        record(
          bullet.id,
          bullet.text,
          ...(original.bulletSources?.filter(
            (source) => source.text === original.bullets[index],
          ) ?? []),
        );
      });
    }
  }
}

type SkillSources = Map<
  string,
  NonNullable<TailoredResumeDraft["coreSkillSources"]>[number]
>;

function recordSkillSources(
  section: ResumeDraft["sections"][number],
  written: TailoredResumeDraft,
  {
    coreSkillSourcesByKey,
    additionalSkillSourcesByKey,
  }: {
    coreSkillSourcesByKey: SkillSources;
    additionalSkillSourcesByKey: SkillSources;
  },
  record: RecordWriterCitation,
) {
  const isAdditional = section.id === "section_additional_skills";
  const preLocalized = isAdditional
    ? written.additionalSkills
    : written.coreSkills;
  const primarySources = isAdditional
    ? additionalSkillSourcesByKey
    : coreSkillSourcesByKey;
  const fallbackSources = isAdditional
    ? coreSkillSourcesByKey
    : additionalSkillSourcesByKey;
  section.bullets.forEach((bullet, index) => {
    if (!bullet.included) return;
    const preLocalizedKey = preLocalized[index]?.trim().toLowerCase();
    const currentKey = bullet.text.trim().toLowerCase();
    const matched =
      (preLocalizedKey ? primarySources.get(preLocalizedKey) : undefined) ??
      primarySources.get(currentKey) ??
      (preLocalizedKey ? fallbackSources.get(preLocalizedKey) : undefined) ??
      fallbackSources.get(currentKey);
    if (matched) {
      record(bullet.id, bullet.text, matched);
    }
  });
}
