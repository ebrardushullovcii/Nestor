import type { SQLInputValue } from "node:sqlite";

import {
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidate,
  type ResumeImportRun,
} from "@nestor/contracts";

import type { JobFinderRepository } from "../../repository-types";
import { notifyProfileActivity } from "../profile/notices";
import type { JobStore } from "../shared/store";

/** A resume import's saved rows: the run, the documents it read and the facts it found. */
export function createImportRows(store: JobStore) {
  const runs = (where = "1", args: SQLInputValue[] = [], limit?: number) =>
    store
      .sql(
        `SELECT value FROM profile_import_runs WHERE ${where} ORDER BY started_at DESC,id ${limit !== undefined ? "LIMIT ?" : ""}`,
      )
      .all(
        ...args,
        ...(limit !== undefined ? [Math.max(0, Math.floor(limit))] : []),
      )
      .map((row) => ResumeImportRunSchema.parse(JSON.parse(String(row.value))));
  const documents = (where = "1", args: SQLInputValue[] = []) =>
    store
      .sql(
        `SELECT value FROM profile_import_documents WHERE ${where} ORDER BY created_at DESC,id`,
      )
      .all(...args)
      .map((row) =>
        ResumeDocumentBundleSchema.parse(JSON.parse(String(row.value))),
      );
  const candidates = (where = "1", args: SQLInputValue[] = []) =>
    store
      .sql(
        `SELECT value FROM profile_import_candidates WHERE ${where} ORDER BY created_at DESC,id`,
      )
      .all(...args)
      .map((row) =>
        ResumeImportFieldCandidateSchema.parse(JSON.parse(String(row.value))),
      );
  const writeRun = (input: ResumeImportRun) => {
    const row = ResumeImportRunSchema.parse(input);
    if (
      store
        .sql(
          `INSERT INTO profile_import_runs(id,source_resume_id,status,started_at,value) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET source_resume_id=excluded.source_resume_id,status=excluded.status,started_at=excluded.started_at,value=excluded.value WHERE value<>excluded.value`,
        )
        .run(
          row.id,
          row.sourceResumeId,
          row.status,
          row.startedAt,
          JSON.stringify(row),
        ).changes
    )
      notifyProfileActivity(store);
  };
  const writeDocument = (input: ResumeDocumentBundle) => {
    const row = ResumeDocumentBundleSchema.parse(input);
    if (
      store
        .sql(
          `INSERT INTO profile_import_documents(id,run_id,source_resume_id,created_at,value) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id,source_resume_id=excluded.source_resume_id,created_at=excluded.created_at,value=excluded.value WHERE value<>excluded.value`,
        )
        .run(
          row.id,
          row.runId,
          row.sourceResumeId,
          row.createdAt,
          JSON.stringify(row),
        ).changes
    )
      notifyProfileActivity(store);
  };
  const writeCandidate = (input: ResumeImportFieldCandidate) => {
    const row = ResumeImportFieldCandidateSchema.parse(input);
    if (
      store
        .sql(
          `INSERT INTO profile_import_candidates(id,run_id,resolution,created_at,value) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id,resolution=excluded.resolution,created_at=excluded.created_at,value=excluded.value WHERE value<>excluded.value`,
        )
        .run(
          row.id,
          row.runId,
          row.resolution,
          row.createdAt,
          JSON.stringify(row),
        ).changes
    )
      notifyProfileActivity(store);
  };
  const replace: JobFinderRepository["replaceResumeImportRunArtifacts"] extends (
    input: infer I,
  ) => unknown
    ? (input: I) => void
    : never = (input) => {
    const run = ResumeImportRunSchema.parse(input.run),
      bundles = ResumeDocumentBundleSchema.array().parse(input.documentBundles),
      fields = ResumeImportFieldCandidateSchema.array().parse(
        input.fieldCandidates,
      );
    if (
      bundles.some((row) => row.runId !== run.id) ||
      fields.some((row) => row.runId !== run.id)
    )
      throw new Error("Import artifacts must belong to their provided run.");
    writeRun(run);
    for (const [table, rows] of [
      ["profile_import_documents", bundles],
      ["profile_import_candidates", fields],
    ] as const) {
      if (
        store
          .sql(
            `DELETE FROM ${table} WHERE run_id=? AND id NOT IN (SELECT value FROM json_each(?))`,
          )
          .run(run.id, JSON.stringify(rows.map((row) => row.id))).changes
      )
        notifyProfileActivity(store);
    }
    for (const row of bundles) writeDocument(row);
    for (const row of fields) writeCandidate(row);
  };
  return { runs, documents, candidates, writeRun, replace };
}
