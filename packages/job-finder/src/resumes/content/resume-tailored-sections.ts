import type { TailoredSectionInput } from "./resume-tailored-records";
import type {
  CandidateProfile,
  SavedJob,
  ResumeDraftOrigin,
  ResumeDraftSourceRef,
  ResumeDraftSection,
} from "@nestor/contracts";
import {
  type TailoredResumeDraft,
  filterCandidateFacingResumeKeywords,
} from "@nestor/ai-providers";
import {
  uniqueStrings,
  normalizeText,
} from "../../shared/job-finder-text-and-ids";
import {
  buildProfileSummarySourceRefs,
  buildProfileSkillSourceRefs,
} from "../review/resume-draft-evidence";
import { buildListingSkillJobRef } from "../review/resume-listing-skill-evidence";
import {
  resolveCoverageMetadataByRecordId,
  appendTailoredExperience,
} from "./resume-tailored-experience";
import {
  createSection,
  createSourceRef,
} from "../editing/resume-workspace-primitives";
import {
  appendTailoredProjects,
  appendTailoredEducation,
  appendTailoredCertifications,
} from "./resume-tailored-records";
import { stampGeneratedSectionBulletHashes } from "./resume-generated-bullets";
import { joinCompact } from "./resume-entry-format";

/**
 * The writer's own skill lists are what the resume shows. The person's other
 * saved skills stay on the draft, hidden, for them to show again; showing
 * them after the writer's list printed one skill twice under two spellings.
 */
function buildCoreAndAdditionalSkills(
  profile: Pick<CandidateProfile, "skills" | "skillGroups"> | null | undefined,
  draft: Pick<TailoredResumeDraft, "coreSkills" | "additionalSkills">,
) {
  const coreSkills = uniqueStrings(draft.coreSkills);
  const listed = new Set(coreSkills.map((entry) => normalizeText(entry)));
  const additionalSkills = uniqueStrings(draft.additionalSkills).filter(
    (skill) => !listed.has(normalizeText(skill)),
  );
  for (const skill of additionalSkills) listed.add(normalizeText(skill));
  return {
    coreSkills,
    additionalSkills,
    hiddenSkills: uniqueStrings([
      ...(profile?.skills ?? []),
      ...(profile?.skillGroups.coreSkills ?? []),
      ...(profile?.skillGroups.tools ?? []),
      ...(profile?.skillGroups.languagesAndFrameworks ?? []),
    ]).filter((skill) => !listed.has(normalizeText(skill))),
  };
}

export function buildDraftSectionsFromStructuredTailoredDraft(input: {
  createdAt: string;
  draft: TailoredResumeDraft;
  job: SavedJob;
  origin: ResumeDraftOrigin;
  profile: CandidateProfile | undefined;
  sharedRefs: readonly ResumeDraftSourceRef[];
  importedResumeEvidenceRefs?: readonly ResumeDraftSourceRef[];
}): ResumeDraftSection[] {
  const {
    createdAt,
    draft,
    job,
    origin,
    profile,
    sharedRefs,
    importedResumeEvidenceRefs = [],
  } = input;
  const summarySourceRefs = [
    ...sharedRefs,
    ...importedResumeEvidenceRefs,
    ...buildProfileSummarySourceRefs(profile),
  ];
  const profileSkillRefs = buildProfileSkillSourceRefs(profile);
  const skillSourceRefs = [
    ...sharedRefs,
    ...[...profileSkillRefs.values()].flat(),
  ];
  const skillBulletRefs = (skill: string) =>
    profileSkillRefs.get(skill.toLowerCase()) ??
    sharedRefs.map((ref) =>
      ref.sourceKind === "job" ? buildListingSkillJobRef(job, skill, ref) : ref,
    );
  const draftSkills = buildCoreAndAdditionalSkills(profile, draft);
  const candidateFacingTargetedKeywords = filterCandidateFacingResumeKeywords(
    draft.targetedKeywords,
  );
  const coverageMetadataByRecordId = resolveCoverageMetadataByRecordId(draft);
  const sections: ResumeDraftSection[] = [];

  sections.push(
    createSection({
      id: "section_summary",
      kind: "summary",
      label: "Summary",
      // The person's own summary stands in for one the generator did not
      // write. Basics promises generated resumes start from it.
      text: draft.summary?.trim() ? draft.summary : (profile?.summary ?? null),
      // A target role, preferred location, or tool list describes the search
      // request, not the candidate. Keep thin generations visibly thin until
      // grounded evidence is available instead of turning those fields into
      // candidate claims.
      bullets: [],
      updatedAt: createdAt,
      origin,
      sortOrder: 0,
      sourceRefs: summarySourceRefs,
    }),
  );

  const sectionInput = {
    draft,
    profile,
    createdAt,
    origin,
    sharedRefs,
    sections,
  };
  appendTailoredExperience({ ...sectionInput, coverageMetadataByRecordId });

  if (draftSkills.coreSkills.length > 0) {
    sections.push(
      createSection({
        id: "section_skills",
        kind: "skills",
        label: "Core Skills",
        bullets: draftSkills.coreSkills,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: skillSourceRefs,
        bulletSourceRefs: skillBulletRefs,
      }),
    );
  }

  appendTailoredProjects(sectionInput);

  appendTailoredEducation(sectionInput);

  appendTailoredCertifications(sectionInput);

  const { additionalSkills, hiddenSkills } = draftSkills;
  if (additionalSkills.length + hiddenSkills.length > 0) {
    const section = createSection({
      id: "section_additional_skills",
      kind: "skills",
      label: "Additional Skills",
      bullets: [...additionalSkills, ...hiddenSkills],
      updatedAt: createdAt,
      origin,
      sortOrder: sections.length,
      sourceRefs: skillSourceRefs,
      bulletSourceRefs: skillBulletRefs,
    });
    const shown = new Set(additionalSkills);
    sections.push({
      ...section,
      ...(additionalSkills.length ? {} : { included: false }),
      bullets: section.bullets.map((bullet) =>
        shown.has(bullet.text) ? bullet : { ...bullet, included: false },
      ),
    });
  }

  appendTailoredLanguages(sectionInput);

  if (candidateFacingTargetedKeywords.length > 0) {
    sections.push({
      ...createSection({
        id: "section_keywords",
        kind: "keywords",
        label: "Targeted Keywords",
        bullets: candidateFacingTargetedKeywords,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: sharedRefs,
      }),
      included: false,
    });
  }

  return stampGeneratedSectionBulletHashes(
    sections.filter(
      (section) =>
        Boolean(section.text) ||
        section.bullets.length > 0 ||
        section.entries.length > 0,
    ),
  );
}

function appendTailoredLanguages({
  draft,
  profile,
  createdAt,
  origin,
  sharedRefs,
  sections,
}: TailoredSectionInput) {
  const languageRefs = new Map<string, ResumeDraftSourceRef>();
  for (const language of profile?.spokenLanguages ?? []) {
    const text = joinCompact([language.language, language.proficiency], " — ");
    if (text && !languageRefs.has(text))
      languageRefs.set(
        text,
        createSourceRef("profile", `language:${language.id}`, text),
      );
  }
  const languages = profile?.spokenLanguages.length
    ? [...languageRefs.keys()]
    : draft.languages;
  if (languages.length > 0) {
    const languageSection = createSection({
      id: "section_languages",
      kind: "skills",
      label: "Languages",
      bullets: languages,
      updatedAt: createdAt,
      origin,
      sortOrder: sections.length,
      sourceRefs: sharedRefs,
      bulletSourceRefs: (text) => {
        const ref = languageRefs.get(text);
        return ref ? [ref] : sharedRefs;
      },
    });
    sections.push(languageSection);
  }
}
