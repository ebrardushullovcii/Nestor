import type {
  CandidateProfile,
  ResumeDraft,
  ResumeDraftSection,
  ResumeDraftSourceRef,
  SavedJob,
} from "@nestor/contracts";

import {
  makeTailorRef,
  stripTailorMetadataRefs,
  uniqueCaseInsensitive,
  TAILOR_REASON_PREFIX,
  TAILOR_BASE_PREFIX,
  TAILOR_APPLIED_NOTE_SOURCE_ID,
} from "./content/resume-tailoring-metadata";

import {
  MAX_REASON_TERMS,
  normalizeCompare,
  buildTextChangeReason,
} from "./comparison/resume-wording-change-reason";
import { annotateEntry } from "./comparison/resume-entry-change-reasons";

function isLanguageSkillsSection(section: ResumeDraftSection): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      normalizeCompare(section.label).includes("language"))
  );
}

function collectPostingTerms(job: SavedJob): string[] {
  return uniqueCaseInsensitive([
    ...(job.keySkills ?? []),
    ...(job.keywordSignals?.map((signal) => signal.label) ?? []),
  ]).filter((term) => term.length >= 2 && term.length <= 40);
}

function collectBaseProfileSkills(
  profile: CandidateProfile,
  baseDraft?: ResumeDraft | null,
): string[] {
  const fromDraft =
    baseDraft?.sections
      .filter(
        (section) =>
          (section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section),
      )
      .flatMap((section) =>
        section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
      ) ?? [];
  return uniqueCaseInsensitive([
    ...profile.skills,
    ...profile.skillGroups.coreSkills,
    ...profile.skillGroups.tools,
    ...profile.skillGroups.languagesAndFrameworks,
    ...fromDraft,
  ]);
}

function resolveBaseProfileHeadline(profile: CandidateProfile): string {
  const own = profile.headline?.trim();
  if (own) return own;
  const current =
    profile.experiences.find((entry) => !entry.isDraft && entry.isCurrent) ??
    profile.experiences.find((entry) => !entry.isDraft);
  return current?.title?.trim() ?? "";
}

function resolveBaseProfileSummary(
  profile: CandidateProfile,
  baseDraft?: ResumeDraft | null,
): string {
  const draftSummary = baseDraft?.sections
    .find((section) => section.kind === "summary")
    ?.text?.trim();
  return (
    profile.summary?.trim() ||
    profile.professionalSummary.fullSummary?.trim() ||
    profile.professionalSummary.shortValueProposition?.trim() ||
    draftSummary ||
    ""
  );
}

/**
 * Annotates a freshly written draft with deterministic base-profile snapshots
 * and crisp 1-line per-edit change reasons across every mode identically
 * (Light, Tailored, Aggressive — ADR 0018 & ADR 0079 compliant, zero extra
 * model calls). Stored in `section/entry/bullet.sourceRefs` so it persists
 * directly inside `resumes.draft_json`.
 */
export function annotateDraftWithChangeReasons(input: {
  draft: ResumeDraft;
  baseDraft?: ResumeDraft | null;
  profile: CandidateProfile;
  job: SavedJob;
  rewriteNote?: string | null;
}): ResumeDraft {
  const { draft, baseDraft, profile, job } = input;
  const rewriteNote = input.rewriteNote?.trim();
  const postingTerms = collectPostingTerms(job);
  const roleTitle = job.title.trim() || "this role";
  const baseHeadline = resolveBaseProfileHeadline(profile);
  const tailoredHeadline = draft.identity?.headline?.trim() ?? "";
  const headlineChanged =
    Boolean(tailoredHeadline) &&
    normalizeCompare(tailoredHeadline) !== normalizeCompare(baseHeadline);
  const baseSummary = resolveBaseProfileSummary(profile, baseDraft);
  const baseSkills = collectBaseProfileSkills(profile, baseDraft);
  const baseSkillKeys = new Set(baseSkills.map((s) => s.toLowerCase()));

  const experienceById = new Map(
    profile.experiences.map((experience) => [experience.id, experience]),
  );
  const projectById = new Map(
    profile.projects.map((project) => [project.id, project]),
  );

  const allSkillsSections = draft.sections.filter(
    (section) =>
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section),
  );
  const allVisibleSkills = uniqueCaseInsensitive(
    allSkillsSections
      .filter((section) => section.included)
      .flatMap((section) =>
        section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
      ),
  );

  let skillsAnnotated = false;
  const sections = draft.sections.map((section, index): ResumeDraftSection => {
    const cleanRefs = stripTailorMetadataRefs(section.sourceRefs);
    const extraRefs: ResumeDraftSourceRef[] = [];

    if (index === 0) {
      if (rewriteNote) {
        extraRefs.push(
          makeTailorRef(TAILOR_APPLIED_NOTE_SOURCE_ID, rewriteNote),
        );
      }
      if (baseHeadline) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}headline`, baseHeadline),
        );
      }
      if (headlineChanged) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_REASON_PREFIX}headline`, "Headline changed."),
        );
      }
    }

    if (section.kind === "summary") {
      const tailoredSummary = section.text?.trim() ?? "";
      if (baseSummary) {
        extraRefs.push(
          makeTailorRef(`${TAILOR_BASE_PREFIX}summary`, baseSummary),
        );
      }
      if (
        tailoredSummary &&
        normalizeCompare(tailoredSummary) !== normalizeCompare(baseSummary)
      ) {
        extraRefs.push(
          makeTailorRef(
            `${TAILOR_REASON_PREFIX}summary`,
            buildTextChangeReason(tailoredSummary, postingTerms),
          ),
        );
      }
    }

    if (
      !skillsAnnotated &&
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section)
    ) {
      skillsAnnotated = true;
      appendSkillChangeReasons(extraRefs, {
        baseSkills,
        baseSkillKeys,
        allVisibleSkills,
        roleTitle,
      });
    }

    return {
      ...section,
      sourceRefs: [...cleanRefs, ...extraRefs],
      entries:
        section.kind === "experience" || section.kind === "projects"
          ? section.entries.map((entry) =>
              annotateEntry(entry, section.kind, {
                baseDraft,
                experienceById,
                projectById,
                postingTerms,
              }),
            )
          : section.entries,
    };
  });

  return {
    ...draft,
    sections,
  };
}

function appendSkillChangeReasons(
  extraRefs: ResumeDraftSourceRef[],
  {
    baseSkills,
    baseSkillKeys,
    allVisibleSkills,
    roleTitle,
  }: {
    baseSkills: string[];
    baseSkillKeys: Set<string>;
    allVisibleSkills: string[];
    roleTitle: string;
  },
) {
  const visibleSkills = allVisibleSkills;
  const visibleKeys = new Set(visibleSkills.map((s) => s.toLowerCase()));
  const added = visibleSkills.filter(
    (skill) => !baseSkillKeys.has(skill.toLowerCase()),
  );
  const trimmed = baseSkills.filter(
    (skill) => !visibleKeys.has(skill.toLowerCase()),
  );
  const reordered =
    added.length === 0 &&
    trimmed.length === 0 &&
    visibleSkills.some(
      (skill, idx) => baseSkills[idx]?.toLowerCase() !== skill.toLowerCase(),
    );
  if (baseSkills.length > 0) {
    extraRefs.push(
      makeTailorRef(`${TAILOR_BASE_PREFIX}skills`, JSON.stringify(baseSkills)),
    );
  }
  if (added.length > 0 || trimmed.length > 0 || reordered) {
    const parts: string[] = [];
    if (added.length > 0) {
      const shown = added.slice(0, MAX_REASON_TERMS).join(", ");
      const more =
        added.length > MAX_REASON_TERMS
          ? ` +${added.length - MAX_REASON_TERMS} more`
          : "";
      parts.push(`added ${shown}${more}`);
    } else if (reordered) {
      const top = visibleSkills.slice(0, MAX_REASON_TERMS).join(", ");
      parts.push(`moved ${top} to the front for ${roleTitle}`);
    }
    if (trimmed.length > 0) {
      parts.push(
        `trimmed ${trimmed.length} ${trimmed.length === 1 ? "skill" : "skills"}`,
      );
    }
    const sentence = parts.join(" and ");
    extraRefs.push(
      makeTailorRef(
        `${TAILOR_REASON_PREFIX}skills`,
        `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`,
      ),
    );
  }
}
