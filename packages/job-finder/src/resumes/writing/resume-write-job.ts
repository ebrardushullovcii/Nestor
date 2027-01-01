import {
  type CandidateProfile,
  hasProfileSetupPlaceholderValue,
} from "@nestor/contracts";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import { extractUserRewriteNoteFromDraft } from "../review/resume-rewrite-note";

/** Identity alone cannot ground a replacement for an existing tailored draft. */
export function hasResumeWriterEvidence(profile: CandidateProfile): boolean {
  return Boolean(
    profile.baseResume.textContent?.trim() ||
    profile.baseResume.storagePath ||
    (profile.headline?.trim() &&
      !hasProfileSetupPlaceholderValue("headline", profile.headline)) ||
    (profile.summary?.trim() &&
      !hasProfileSetupPlaceholderValue("summary", profile.summary)) ||
    profile.skills.length ||
    profile.experiences.some(
      (record) =>
        !record.isDraft &&
        (record.title?.trim() ||
          record.companyName?.trim() ||
          record.achievements.length),
    ) ||
    profile.education.some(
      (record) =>
        !record.isDraft && (record.schoolName?.trim() || record.degree?.trim()),
    ) ||
    profile.projects.length,
  );
}

export const requireJob = (store: JobStore, jobId: number) => {
  const job = store.getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} is no longer saved.`);
  return job;
};

// A failed or interrupted write may retain the preceding draft for Undo.
// Its pending instruction belongs to the level that requested the edit.
export function pendingNoteForLevel(current: ReturnType<ResumeStore["get"]>) {
  if (
    current?.state !== "ready" &&
    current?.previousLevel &&
    current.previousLevel !== current.level
  )
    return null;
  return extractUserRewriteNoteFromDraft(current?.draft);
}
