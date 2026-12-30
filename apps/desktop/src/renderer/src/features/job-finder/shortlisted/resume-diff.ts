import type { ResumeDraft } from "@nestor/contracts";

import {
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  type ResumeBaseDiff,
  type ResumeBaseProfile,
  type TextFieldDiff,
  type SummaryDiff,
} from "./resume-diff-types";
import {
  findRefSnippet,
  normalizeCompare,
  resolveProfileHeadline,
  resolveProfileSummary,
} from "./resume-diff-profile";
import { compareResumeEntries } from "./resume-diff-entries";
import { compareResumeSkills } from "./resume-diff-skills";
const NULL_PROFILE_KEY: object = {};
const diffCache = new WeakMap<ResumeDraft, WeakMap<object, ResumeBaseDiff>>();

export const EMPTY_RESUME_BASE_DIFF: ResumeBaseDiff = {
  appliedNote: null,
  headline: null,
  summary: null,
  entries: [],
  skills: null,
  totalChanges: 0,
};

/**
 * Deterministically computes what changed between the candidate's base profile
 * and a tailored resume draft, pairing every change with its concise 1-line
 * reason when recorded in `draft.sections[*].sourceRefs`.
 */
export function computeResumeBaseDiff(
  draft: ResumeDraft | null | undefined,
  baseProfile?: ResumeBaseProfile | null,
): ResumeBaseDiff {
  if (!draft) return EMPTY_RESUME_BASE_DIFF;
  const profileKey = baseProfile ?? NULL_PROFILE_KEY;
  const cached = diffCache.get(draft)?.get(profileKey);
  if (cached) return cached;
  const computed = computeResumeBaseDiffUncached(draft, baseProfile);
  let byProfile = diffCache.get(draft);
  if (!byProfile) {
    byProfile = new WeakMap<object, ResumeBaseDiff>();
    diffCache.set(draft, byProfile);
  }
  byProfile.set(profileKey, computed);
  return computed;
}
function computeResumeBaseDiffUncached(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): ResumeBaseDiff {
  const appliedNote = findAppliedNote(draft);
  const headline = compareHeadline(draft, baseProfile);
  const summary = compareSummary(draft, baseProfile);
  const entries = compareResumeEntries(draft, baseProfile);
  const skills = compareResumeSkills(draft, baseProfile);
  const skillChanges = skills
    ? skills.addedSkills.length + skills.trimmedSkills.length > 0
      ? skills.addedSkills.length + skills.trimmedSkills.length
      : skills.reordered
        ? 1
        : 0
    : 0;

  const totalChanges =
    (headline ? 1 : 0) +
    (summary ? 1 : 0) +
    entries.reduce(
      (sum, group) =>
        sum +
        (group.hidden ? 1 : 0) +
        (group.summaryChange ? 1 : 0) +
        group.bulletChanges.length,
      0,
    ) +
    skillChanges;

  return {
    appliedNote,
    headline,
    summary,
    entries,
    skills,
    totalChanges,
  };
}
function findAppliedNote(draft: ResumeDraft): string | null {
  let appliedNote: string | null = null;
  for (const section of draft.sections) {
    const note = findRefSnippet(
      section.sourceRefs,
      TAILOR_APPLIED_NOTE_SOURCE_ID,
    );
    if (note) {
      appliedNote = note;
      break;
    }
  }

  return appliedNote;
}

function compareHeadline(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): TextFieldDiff | null {
  const firstRefs = draft.sections.flatMap((section) => section.sourceRefs);
  const tailoredHeadline = draft.identity?.headline?.trim() ?? "";
  const baseHeadline =
    findRefSnippet(firstRefs, `${TAILOR_BASE_PREFIX}headline`) ??
    resolveProfileHeadline(baseProfile);
  const headlineReason = findRefSnippet(
    firstRefs,
    `${TAILOR_REASON_PREFIX}headline`,
  );
  const headline: TextFieldDiff | null =
    draft.identity &&
    (baseHeadline
      ? normalizeCompare(tailoredHeadline) !== normalizeCompare(baseHeadline)
      : Boolean(tailoredHeadline && headlineReason))
      ? {
          before: baseHeadline,
          after: tailoredHeadline,
          reason: headlineReason,
        }
      : null;
  return headline;
}

function compareSummary(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): SummaryDiff | null {
  let summary: SummaryDiff | null = null;
  const summarySection = draft.sections.find(
    (section) => section.kind === "summary",
  );
  if (summarySection) {
    const after = summarySection.text?.trim() ?? "";
    const before =
      findRefSnippet(
        summarySection.sourceRefs,
        `${TAILOR_BASE_PREFIX}summary`,
      ) ?? resolveProfileSummary(baseProfile);
    const reason = findRefSnippet(
      summarySection.sourceRefs,
      `${TAILOR_REASON_PREFIX}summary`,
    );
    if (
      before
        ? normalizeCompare(after) !== normalizeCompare(before)
        : Boolean(after && reason)
    ) {
      summary = {
        sectionId: summarySection.id,
        before,
        after,
        reason,
      };
    }
  }

  return summary;
}
