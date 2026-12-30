import type { CandidateProfile, ProfileOverview } from "@nestor/contracts";

export type ResumeBaseProfile = CandidateProfile | ProfileOverview;

/**
 * Matches `packages/job-finder/src/resumes/resume-change-diff.ts` without
 * crossing the renderer import boundary.
 */
export const TAILOR_REASON_PREFIX = "tailor_reason:";
export const TAILOR_BASE_PREFIX = "tailor_base:";
export const TAILOR_REWRITE_NOTE_SOURCE_ID = "tailor_rewrite_note";
export const TAILOR_APPLIED_NOTE_SOURCE_ID = "tailor_applied_note";

export interface TextFieldDiff {
  before: string;
  after: string;
  reason: string | null;
}

export interface SummaryDiff extends TextFieldDiff {
  sectionId: string;
}

export interface EntryBulletDiff {
  kind: "edited" | "added" | "hidden";
  sectionId: string;
  entryId: string;
  bulletId: string;
  before: string;
  after: string;
  reason: string | null;
}

export interface EntryDiffGroup {
  sectionId: string;
  sectionLabel: string;
  entryId: string;
  title: string;
  subtitle: string | null;
  hidden: boolean;
  hiddenReason: string | null;
  summaryChange: TextFieldDiff | null;
  bulletChanges: EntryBulletDiff[];
}

export interface SkillsDiff {
  sectionId: string;
  visibleSkills: string[];
  addedSkills: string[];
  trimmedSkills: string[];
  reordered: boolean;
  reason: string | null;
}

export interface ResumeBaseDiff {
  appliedNote: string | null;
  headline: TextFieldDiff | null;
  summary: SummaryDiff | null;
  entries: EntryDiffGroup[];
  skills: SkillsDiff | null;
  totalChanges: number;
}
