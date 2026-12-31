import { randomUUID } from "node:crypto";
import { type JobStage, type ResumeChangeResult } from "@nestor/contracts";
import { profileDataDirectory } from "../documents/profile-folder";
import { rebaseApplicationResumeArtifacts } from "../documents/rebase-application-rows";
import { rebaseResumeTablePaths } from "../documents/rebase-resume-rows";
import {
  compactStoredPreviousJson,
  compactStoredResumeDraftJson,
} from "../documents/resume-source-refs";
import type { JobStore } from "../shared/store";

import type {
  ResumeRow,
  StageStamp,
  ResumeWriteLease,
} from "./resume-store-types";
import { iso, toStoredResume } from "./resume-row";
export function resumeContext(store: JobStore) {
  const { sql } = store;
  const dataDir = profileDataDirectory(store);
  const toStored = (row: ResumeRow) => toStoredResume(sql, row, dataDir);
  rebaseResumeTablePaths(store);
  rebaseApplicationResumeArtifacts(store);
  let waiting = providerWaits.get(store);
  if (!waiting) {
    waiting = new Set();
    providerWaits.set(store, waiting);
  }
  const providerWaiting = waiting;
  let leases = activeWriteLeases.get(store);
  if (!leases) {
    leases = new Map();
    activeWriteLeases.set(store, leases);
  }
  const activeLeases = leases;
  const clearLease = (jobId: number, lease?: ResumeWriteLease) => {
    if (!lease) {
      activeLeases.delete(jobId);
      return;
    }
    if (!lease.token || activeLeases.get(jobId) === lease.token) {
      activeLeases.delete(jobId);
    }
  };
  const leaseMatchesRow = (
    row: ResumeRow | undefined,
    lease?: ResumeWriteLease,
  ): boolean => {
    if (!row || row.state !== "writing") return false;
    if (!lease) return true;
    return row.level === lease.level && iso(row.updated_at) === lease.updatedAt;
  };
  const nextStamp = (previous?: number | null) =>
    Math.max(Date.now(), (previous ?? 0) + 1);
  const read = (jobId: number) =>
    sql(
      `SELECT r.*, f.sha256 AS pdf_sha256 FROM resumes r LEFT JOIN resume_pdf_assets f ON f.job_id = r.job_id AND f.path = r.pdf_path AND f.approved_at = r.approved_at WHERE r.job_id = ?`,
    ).get(jobId) as ResumeRow | undefined;
  const stageStamp = (jobId: number) =>
    sql("SELECT stage, stage_at FROM jobs WHERE id = ?").get(jobId) as
      | StageStamp
      | undefined;
  const stageOf = (jobId: number) => stageStamp(jobId)?.stage ?? null;
  const moveMarker = (jobId: number) =>
    (
      sql("SELECT MAX(move_id) AS id FROM job_move_items WHERE job_id = ?").get(
        jobId,
      ) as { id: number | null }
    ).id ?? 0;
  const changed = (jobId: number, stages: JobStage[] = ["shortlisted"]) =>
    store.notify({ cause: "resume", stages, ids: [jobId], searchId: null });
  const require = (jobId: number) => {
    const row = read(jobId);
    if (!row) throw new Error(`Job ${jobId} has no resume yet.`);
    return row;
  };
  /** An approved job goes back to Shortlisted when its resume changes. */
  const unapprove = (jobId: number, now: number): JobStage[] => {
    if (stageOf(jobId) !== "resume") return ["shortlisted"];
    sql("UPDATE jobs SET stage = 'shortlisted', stage_at = ? WHERE id = ?").run(
      now,
      jobId,
    );
    return ["shortlisted", "resume"];
  };

  const recordChange = (
    before: ResumeRow,
    beforeStage: StageStamp,
  ): ResumeChangeResult => {
    const after = require(before.job_id);
    const undoId = randomUUID();
    const afterStage = stageStamp(before.job_id)!;
    const compactedBefore: ResumeRow = {
      ...before,
      draft_json: before.draft_json
        ? compactStoredResumeDraftJson(sql, before.draft_json)
        : null,
      previous_json: compactStoredPreviousJson(sql, before.previous_json),
    };
    sql(`INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      undoId,
      before.job_id,
      JSON.stringify(compactedBefore),
      beforeStage.stage,
      beforeStage.stage_at,
      afterStage.stage,
      afterStage.stage_at,
      moveMarker(before.job_id),
      after.updated_at,
    );
    return { ...toStored(after), undoId };
  };
  return {
    store,
    sql,
    dataDir,
    toStored,
    waiting,
    providerWaiting,
    activeLeases,
    clearLease,
    leaseMatchesRow,
    nextStamp,
    read,
    stageStamp,
    stageOf,
    moveMarker,
    changed,
    require,
    unapprove,
    recordChange,
  };
}
export type ResumeContext = ReturnType<typeof resumeContext>;

export const providerWaits = new WeakMap<JobStore, Set<number>>();

export const activeWriteLeases = new WeakMap<JobStore, Map<number, string>>();
