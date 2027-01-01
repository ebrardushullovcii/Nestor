import {
  canonicalJobSiteUrl,
  type FoundJob,
  type JobStage,
  type SavedJob,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { ms, type LegacyWorkspace } from "./legacy-workspace-source";

export function stage(status: SavedJob["status"]): JobStage {
  if (
    [
      "submitted",
      "assessment",
      "interview",
      "offer",
      "rejected",
      "withdrawn",
    ].includes(status)
  )
    return "applied";
  if (status === "archived") return "hidden";
  return status === "discovered" ? "found" : "shortlisted";
}

/** Job sites and their instructions; returns each old id's new one. */
export function importJobSites(
  store: JobStore,
  { goals, instructions }: LegacyWorkspace,
): Map<string, number> {
  const siteIds = new Map<string, number>();
  for (const target of goals?.discovery?.targets ?? []) {
    const url = canonicalJobSiteUrl(target.startingUrl);
    store
      .sql(
        `INSERT OR IGNORE INTO job_sites(label,url,enabled,lane,custom_instructions,instruction_status,validated_instruction_id,draft_instruction_id,last_debug_run_id,last_verified_at,stale_reason)
          VALUES(?,?,?,'auto',?,?,?,?,?,?,?)`,
      )
      .run(
        target.label,
        url,
        Number(target.enabled),
        target.customInstructions,
        target.instructionStatus,
        target.validatedInstructionId,
        target.draftInstructionId,
        target.lastDebugRunId,
        target.lastVerifiedAt,
        target.staleReason,
      );
    siteIds.set(
      target.id,
      Number(store.sql("SELECT id FROM job_sites WHERE url=?").get(url)!.id),
    );
  }
  for (const artifact of instructions) {
    const siteId = siteIds.get(artifact.targetId);
    if (siteId === undefined) continue;
    const next = { ...artifact, targetId: String(siteId) };
    store
      .sql(
        "INSERT OR IGNORE INTO site_instructions(id,target_id,updated_at,value) VALUES(?,?,?,?)",
      )
      .run(next.id, next.targetId, next.updatedAt, JSON.stringify(next));
  }
  return siteIds;
}

/** A saved job as a search would save it today. */
function foundJob(
  job: SavedJob,
  goals: LegacyWorkspace["goals"],
  siteIds: ReadonlyMap<string, number>,
): FoundJob {
  const origin =
    job.provenance.find((item) => item.listingUrl === job.canonicalUrl) ??
    job.provenance[0];
  const sourceId = origin?.targetId ?? job.source;
  return {
    title: job.title,
    company: job.company,
    location: job.location ?? "",
    workModes: job.workMode,
    url: job.canonicalUrl,
    applyUrl: job.applicationUrl,
    sourceId: String(siteIds.get(sourceId) ?? sourceId),
    sourceLabel:
      origin?.sourceLabel ??
      goals?.discovery?.targets.find((item) => item.id === sourceId)?.label ??
      job.source,
    // Old provider enums are shared by many boards; without a
    // source identity only the listing URL is a safe merge key.
    sourceJobId: origin ? job.sourceJobId : null,
    postedAt: job.postedAt,
    salaryText: job.salaryText,
    salaryMin: job.normalizedCompensation?.minAmount ?? null,
    salaryMax: job.normalizedCompensation?.maxAmount ?? null,
    salaryCurrency: job.normalizedCompensation?.currency ?? null,
    seniority: job.seniority,
    employmentType: job.employmentType,
    summary: job.summary,
    description: job.description,
    facts: {
      keySkills: job.keySkills,
      responsibilities: job.responsibilities,
      minimumQualifications: job.minimumQualifications,
      preferredQualifications: job.preferredQualifications,
      benefits: job.benefits,
      department: job.department,
      team: job.team,
      employerDomain: job.employerDomain,
      atsProvider: job.atsProvider,
    },
  };
}

/** Saved jobs with their stage and fit; returns each old id's new one. */
export function importJobs(
  store: JobStore,
  { goals, jobs }: LegacyWorkspace,
  siteIds: ReadonlyMap<string, number>,
): Map<string, number> {
  const ids = new Map<string, number>();
  for (const job of jobs) {
    const {
      added,
      ids: [id],
    } = store.saveFoundJobs({
      searchId: null,
      jobs: [foundJob(job, goals, siteIds)],
    });
    if (id === undefined)
      throw new Error("An older saved job could not be imported.");
    ids.set(job.id, id);
    store
      .sql("INSERT INTO legacy_workspace_jobs(old_id,job_id) VALUES(?,?)")
      .run(job.id, id);
    // Existing current-store jobs keep their decisions and fit.
    if (
      !store.sql("SELECT 1 FROM job_keys WHERE key=?").get(`legacy:${job.id}`)
    ) {
      const newlyAdded = added.includes(id);
      if (newlyAdded) {
        store
          .sql(
            "UPDATE jobs SET stage=?,stage_at=?,found_at=?,seen_at=? WHERE id=?",
          )
          .run(
            stage(job.status),
            ms(job.shortlistedAt ?? job.discoveredAt),
            ms(job.firstSeenAt ?? job.discoveredAt),
            ms(job.lastSeenAt ?? job.discoveredAt),
            id,
          );
        store.setFit([
          {
            id,
            score: job.matchAssessment.score,
            summary: job.matchAssessment.recommendationRationale,
            reasons: job.matchAssessment.reasons,
            gaps: job.matchAssessment.gaps,
          },
        ]);
      }
      store
        .sql("INSERT OR IGNORE INTO job_keys(key,job_id) VALUES(?,?)")
        .run(`legacy:${job.id}`, id);
    }
  }
  return ids;
}
