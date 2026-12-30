import { isLanguageSkillsSection } from "./resume-diff-profile";
import type { ResumeDraft, ResumeDraftBullet } from "@nestor/contracts";

import { TAILOR_REWRITE_NOTE_SOURCE_ID } from "./resume-diff-types";
export function updateHeadlineInDraft(
  draft: ResumeDraft,
  nextHeadline: string,
): ResumeDraft {
  return {
    ...draft,
    identity: {
      fullName: draft.identity?.fullName ?? null,
      email: draft.identity?.email ?? null,
      phone: draft.identity?.phone ?? null,
      location: draft.identity?.location ?? null,
      portfolioUrl: draft.identity?.portfolioUrl ?? null,
      linkedinUrl: draft.identity?.linkedinUrl ?? null,
      githubUrl: draft.identity?.githubUrl ?? null,
      personalWebsiteUrl: draft.identity?.personalWebsiteUrl ?? null,
      additionalLinks: draft.identity?.additionalLinks ?? [],
      ...draft.identity,
      headline: nextHeadline.trim() || null,
    },
  };
}

export function updateSummaryInDraft(
  draft: ResumeDraft,
  sectionId: string,
  nextSummary: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id === sectionId
        ? { ...section, text: nextSummary.trim() || null }
        : section,
    ),
  };
}

export function updateEntrySummaryInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  nextSummary: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id === entryId
                ? { ...entry, summary: nextSummary.trim() || null }
                : entry,
            ),
          },
    ),
  };
}

export function setEntryIncludedInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  included: boolean,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            included: included || section.included,
            entries: section.entries.map((entry) =>
              entry.id === entryId ? { ...entry, included } : entry,
            ),
          },
    ),
  };
}

export function updateBulletTextInDraft(
  draft: ResumeDraft,
  {
    sectionId,
    entryId,
    bulletId,
  }: { sectionId: string; entryId: string; bulletId: string },
  nextText: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    bullets: entry.bullets.map((bullet) =>
                      bullet.id === bulletId
                        ? { ...bullet, text: nextText.trim() }
                        : bullet,
                    ),
                  },
            ),
          },
    ),
  };
}

export function setBulletIncludedInDraft(
  draft: ResumeDraft,
  {
    sectionId,
    entryId,
    bulletId,
  }: { sectionId: string; entryId: string; bulletId: string },
  included: boolean,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    bullets: entry.bullets.map((bullet) =>
                      bullet.id === bulletId ? { ...bullet, included } : bullet,
                    ),
                  },
            ),
          },
    ),
  };
}

export function removeSkillFromDraft(
  draft: ResumeDraft,
  sectionId: string,
  skillText: string,
): ResumeDraft {
  const key = skillText.trim().toLowerCase();
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      const isSkillGroup =
        section.id === sectionId ||
        ((section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section));
      if (!isSkillGroup || section.locked) return section;
      return {
        ...section,
        bullets: section.bullets.map((bullet) =>
          !bullet.locked && bullet.text.trim().toLowerCase() === key
            ? { ...bullet, included: false }
            : bullet,
        ),
      };
    }),
  };
}

export function restoreSkillInDraft(
  draft: ResumeDraft,
  sectionId: string,
  skillText: string,
): ResumeDraft {
  const clean = skillText.trim();
  if (!clean) return draft;
  const key = clean.toLowerCase();
  const existingSection = draft.sections.find(
    (section) =>
      (section.id === sectionId ||
        ((section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section))) &&
      section.bullets.some(
        (bullet) => bullet.text.trim().toLowerCase() === key,
      ),
  );
  if (existingSection) {
    return {
      ...draft,
      sections: draft.sections.map((section) => {
        if (section.id !== existingSection.id) return section;
        return {
          ...section,
          included: true,
          bullets: section.bullets.map((bullet) =>
            bullet.text.trim().toLowerCase() === key
              ? { ...bullet, included: true }
              : bullet,
          ),
        };
      }),
    };
  }
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      if (section.id !== sectionId) return section;
      const nextBullet: ResumeDraftBullet = {
        id: `skill_restored_${Date.now().toString(36)}_${section.bullets.length}`,
        text: clean,
        origin: "user_edited",
        included: true,
        locked: false,
        sourceRefs: [],
        lastGeneratedContentHash: null,
        updatedAt: new Date().toISOString(),
      };
      return {
        ...section,
        included: true,
        bullets: [...section.bullets, nextBullet],
      };
    }),
  };
}

/**
 * Persists a candidate's direct `Regenerate with note` instruction inside the
 * draft before calling `save_resume` + `rewrite_resume`.
 */
export function attachUserRewriteNoteToDraft(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  const trimmed = note.trim();
  if (!trimmed || draft.sections.length === 0) return draft;
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const cleaned = section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      );
      if (index !== 0) return { ...section, sourceRefs: cleaned };
      return {
        ...section,
        sourceRefs: [
          ...cleaned,
          {
            id: `meta:${TAILOR_REWRITE_NOTE_SOURCE_ID}`,
            sourceKind: "job",
            sourceId: TAILOR_REWRITE_NOTE_SOURCE_ID,
            snippet: trimmed,
          },
        ],
      };
    }),
  };
}
