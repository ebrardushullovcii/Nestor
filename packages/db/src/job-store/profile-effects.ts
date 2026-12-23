import type { JobStore } from "./job-store";
import {
  buildResumeRenderHeader,
  ResumeDraftIdentitySchema,
  type ProfileRecord,
  type ProfileRecordCollection,
  type ResumeRenderProfile,
} from "@nestor/contracts";

export const PROFILE_RESUME_STALE_REASON =
  "Profile details changed after approval and the resume needs a fresh review.";
export const SETTINGS_RESUME_STALE_REASON =
  "Resume settings changed after approval and the resume needs a fresh review.";

/**
 * Non-header Profile scalar fields that actually feed resume writing or
 * grounding. Header/contact fields are checked separately via
 * `resumeRenderHeaderChanged`; non-rendered fields such as `backupPhone`,
 * `secondaryEmail`, address/birth/timezone, and `workEligibility.*` stay out.
 */
export const RESUME_WRITER_SCALAR_FIELDS: ReadonlySet<string> = new Set([
  "summary",
  "yearsExperience",
  "professionalSummary.shortValueProposition",
  "professionalSummary.fullSummary",
  "professionalSummary.leadershipSummary",
  "professionalSummary.domainFocusSummary",
  "narrative.professionalStory",
  "narrative.nextChapterSummary",
  "narrative.careerTransitionSummary",
]);

/**
 * Profile list fields that actually feed resume writing or grounding.
 * `applicationIdentity.preferredLinkIds` is checked via `resumeRenderHeaderChanged`;
 * `citizenshipCountries` and `workEligibility.*` stay out.
 */
export const RESUME_WRITER_LIST_FIELDS: ReadonlySet<string> = new Set([
  "targetRoles",
  "locations",
  "skills",
  "skillGroups.coreSkills",
  "skillGroups.tools",
  "skillGroups.languagesAndFrameworks",
  "skillGroups.softSkills",
  "skillGroups.highlightedSkills",
  "professionalSummary.careerThemes",
  "professionalSummary.strengths",
  "narrative.differentiators",
  "narrative.motivationThemes",
]);

/** Whether the rendered resume header (name, headline, location, contact items) changed. */
export function resumeRenderHeaderChanged(
  before: ResumeRenderProfile,
  after: ResumeRenderProfile,
): boolean {
  return (
    JSON.stringify(buildResumeRenderHeader(before, { identity: null })) !==
    JSON.stringify(buildResumeRenderHeader(after, { identity: null }))
  );
}

/**
 * Projects one profile record down to only the fields that feed rendered or
 * written resumes. Returns `null` for unfinished draft records (`isDraft: true`)
 * and for `links` (which are compared through `resumeRenderHeaderChanged`).
 */
export function projectResumeRecord(record: ProfileRecord): unknown {
  switch (record.collection) {
    case "experiences": {
      const value = record.record;
      if (value.isDraft) return null;
      return {
        companyName: value.companyName,
        title: value.title,
        employmentType: value.employmentType,
        location: value.location,
        workMode: value.workMode,
        startDate: value.startDate,
        endDate: value.endDate,
        isCurrent: value.isCurrent,
        summary: value.summary,
        achievements: value.achievements,
        skills: value.skills,
        domainTags: value.domainTags,
        peopleManagementScope: value.peopleManagementScope,
        ownershipScope: value.ownershipScope,
      };
    }
    case "education": {
      const value = record.record;
      if (value.isDraft) return null;
      return {
        schoolName: value.schoolName,
        degree: value.degree,
        fieldOfStudy: value.fieldOfStudy,
        location: value.location,
        startDate: value.startDate,
        endDate: value.endDate,
        summary: value.summary,
      };
    }
    case "certifications": {
      const value = record.record;
      if (value.isDraft) return null;
      return {
        name: value.name,
        issuer: value.issuer,
        issueDate: value.issueDate,
        expiryDate: value.expiryDate,
      };
    }
    case "links":
      return null;
    case "projects": {
      const value = record.record;
      return {
        name: value.name,
        projectType: value.projectType,
        role: value.role,
        summary: value.summary,
        outcome: value.outcome,
        skills: value.skills,
        projectUrl: value.projectUrl,
        repositoryUrl: value.repositoryUrl,
        caseStudyUrl: value.caseStudyUrl,
      };
    }
    case "spokenLanguages": {
      const value = record.record;
      return {
        language: value.language,
        proficiency: value.proficiency,
      };
    }
    case "proofBank": {
      const value = record.record;
      return {
        title: value.title,
        claim: value.claim,
        heroMetric: value.heroMetric,
        supportingContext: value.supportingContext,
        experienceId: value.experienceId,
        employerName: value.employerName,
        roleTitle: value.roleTitle,
        projectIds: value.projectIds,
      };
    }
  }
}

/** Projects an ordered collection to its active resume-relevant entries. */
export function projectResumeRecordCollection(
  kind: ProfileRecordCollection,
  records: readonly ProfileRecord[],
): unknown[] {
  if (kind === "links") return [];
  return records
    .map((entry) => projectResumeRecord(entry))
    .filter((projected) => projected !== null);
}

/**
 * The rules below pass a sent job by: its resume stays as it went out. If the
 * send turns out not to have gone, that resume is as out of date as any
 * other, so it is marked to be written again then (`resumes_once_unsent`).
 */
function markSentResumes(
  store: JobStore,
  which: string,
  jobIds?: readonly number[],
): void {
  if (jobIds?.length === 0) return;
  store
    .sql(
      `UPDATE resumes SET rewrite_if_unsent = 1
       WHERE rewrite_if_unsent = 0 AND (${which})
         AND (? IS NULL OR job_id IN (SELECT value FROM json_each(?)))
         AND EXISTS (SELECT 1 FROM applications a WHERE a.job_id = resumes.job_id AND a.state = 'submitted')`,
    )
    .run(
      jobIds ? JSON.stringify(jobIds) : null,
      jobIds ? JSON.stringify(jobIds) : null,
    );
}

/** Runs inside the fact write, so no Apply reader can observe new facts with old approval. */
export function invalidateProfileResumes(
  store: JobStore,
  reason = PROFILE_RESUME_STALE_REASON,
  changedIds?: readonly number[],
): void {
  if (changedIds?.length === 0) return;
  if (changedIds === undefined)
    markSentResumes(store, "approved_at IS NOT NULL OR draft_json IS NOT NULL");
  const rows = store
    .sql(
      `SELECT r.job_id FROM resumes r JOIN jobs j ON j.id=r.job_id
 WHERE j.stage IN ('shortlisted','resume')
 AND (? IS NULL OR r.job_id IN (SELECT value FROM json_each(?)))
 AND (r.state='writing' OR r.approved_at IS NOT NULL OR (r.draft_json IS NOT NULL AND json_extract(r.draft_json,'$.staleReason') IS NOT ?))
 AND NOT EXISTS(SELECT 1 FROM applications a WHERE a.job_id=j.id AND a.state='submitted')`,
    )
    .all(
      changedIds ? JSON.stringify(changedIds) : null,
      changedIds ? JSON.stringify(changedIds) : null,
      reason,
    ) as { job_id: number }[];
  if (!rows.length) return;
  const now = Date.now(),
    ids = JSON.stringify(rows.map((row) => row.job_id));
  store
    .sql(
      `UPDATE resumes SET approved_at=NULL,pdf_path=NULL,previous_json=NULL,state='queued',error=NULL,updated_at=CASE WHEN ?>updated_at THEN ? ELSE updated_at+1 END,
 draft_json=CASE WHEN draft_json IS NULL THEN NULL ELSE json_set(draft_json,'$.status','stale','$.staleReason',?,'$.approvedAt',NULL,'$.approvedExportId',NULL,'$.updatedAt',?) END
 WHERE job_id IN (SELECT value FROM json_each(?))`,
    )
    .run(now, now, reason, new Date(now).toISOString(), ids);
  // Not the person's move, so the job keeps its date. A later one would say
  // that they picked it again after Apply skipped it (REAPPROVED_AFTER_STOP).
  store
    .sql(
      `UPDATE jobs SET stage='shortlisted' WHERE stage='resume' AND id IN (SELECT value FROM json_each(?))`,
    )
    .run(ids);
  store.notify({
    cause: "resume",
    stages: ["shortlisted", "resume"],
    ids: rows.map((row) => row.job_id),
    searchId: null,
  });
}

/** Unreviewed drafts still refresh from new facts, including in-flight writing. */
export function invalidateUnapprovedProfileResumes(store: JobStore): void {
  markSentResumes(
    store,
    "level <> 'original' AND approved_at IS NULL AND draft_json IS NOT NULL",
  );
  const rows = store
    .sql(
      `SELECT r.job_id FROM resumes r JOIN jobs j ON j.id=r.job_id
    WHERE j.stage IN ('shortlisted','resume') AND r.level<>'original' AND r.approved_at IS NULL`,
    )
    .all() as { job_id: number }[];
  invalidateProfileResumes(
    store,
    PROFILE_RESUME_STALE_REASON,
    rows.map((row) => row.job_id),
  );
}

/** Draft sections and explicit identity values are snapshots, not live Profile bindings. */
export function invalidateChangedProfileResumes(
  store: JobStore,
  before: ResumeRenderProfile,
  after: ResumeRenderProfile,
): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const rows = store
    .sql(
      `SELECT * FROM (
      SELECT r.job_id,j.stage,json_extract(r.draft_json,'$.identity') AS identity_json,
        EXISTS(SELECT 1 FROM applications a WHERE a.job_id=j.id AND a.state='submitted') AS sent
      FROM resumes r JOIN jobs j ON j.id=r.job_id
      WHERE r.level<>'original' AND r.approved_at IS NOT NULL
    ) WHERE sent=1 OR stage IN ('shortlisted','resume')`,
    )
    .all() as {
    job_id: number;
    identity_json: string | null;
    sent: 0 | 1;
  }[];
  const changed = rows
    .filter((row) => {
      const draft = {
        identity: ResumeDraftIdentitySchema.nullable().parse(
          row.identity_json ? JSON.parse(row.identity_json) : null,
        ),
      };
      return (
        JSON.stringify(buildResumeRenderHeader(before, draft)) !==
        JSON.stringify(buildResumeRenderHeader(after, draft))
      );
    });
  const idsOf = (sent: 0 | 1) =>
    changed.filter((row) => row.sent === sent).map((row) => row.job_id);
  markSentResumes(store, "approved_at IS NOT NULL", idsOf(1));
  invalidateProfileResumes(store, PROFILE_RESUME_STALE_REASON, idsOf(0));
}

export function applySettingsResumeEffects(
  store: JobStore,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): void {
  if (
    before.resumeFormat !== after.resumeFormat ||
    before.fontPreset !== after.fontPreset
  )
    invalidateProfileResumes(store, SETTINGS_RESUME_STALE_REASON);
  if (before.resumeApplicationMode === after.resumeApplicationMode) return;
  const tailoring = store
    .sql("SELECT tailoring_mode AS mode FROM profile_goals WHERE id=1")
    .get()?.mode;
  const level =
    before.resumeApplicationMode === "original_resume"
      ? "original"
      : tailoring === "conservative"
        ? "light"
        : tailoring === "aggressive"
          ? "aggressive"
          : "tailored";
  const rows = store
    .sql(
      `INSERT INTO resumes(job_id,level,state,updated_at)
 SELECT id,?,'queued',? FROM jobs WHERE stage IN ('shortlisted','resume')
 ON CONFLICT(job_id) DO NOTHING RETURNING job_id`,
    )
    .all(level, Date.now()) as { job_id: number }[];
  if (rows.length)
    store.notify({
      cause: "resume",
      stages: ["shortlisted", "resume"],
      ids: rows.map((row) => row.job_id),
      searchId: null,
    });
}
