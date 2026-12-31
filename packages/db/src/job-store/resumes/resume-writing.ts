import { randomUUID } from "node:crypto";
import { compactStoredResumeDraftJson } from "../documents/resume-source-refs";

import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
import { VERIFIED_LISTING_JSON, hasVerifiedListingMarker } from "./resume-row";
export function resumeWriting(
  context: Pick<
    ResumeContext,
    | "store"
    | "sql"
    | "toStored"
    | "providerWaiting"
    | "activeLeases"
    | "clearLease"
    | "leaseMatchesRow"
    | "nextStamp"
    | "read"
    | "stageOf"
    | "changed"
  >,
): Pick<
  ResumeStore,
  | "get"
  | "startWriting"
  | "startWritingLease"
  | "releaseWriteLease"
  | "markListingVerified"
  | "isListingVerified"
  | "finishWriting"
  | "setProviderWaiting"
> {
  const {
    store,
    sql,
    toStored,
    providerWaiting,
    activeLeases,
    clearLease,
    leaseMatchesRow,
    nextStamp,
    read,
    stageOf,
    changed,
  } = context;
  return {
    get(jobId) {
      const row = read(jobId);
      return row
        ? {
            ...toStored(row),
            ...(row.state === "writing" && providerWaiting.has(jobId)
              ? { providerWaiting: true }
              : {}),
          }
        : null;
    },

    startWriting(jobId, level) {
      return store.transaction(() => {
        if (stageOf(jobId) !== "shortlisted") return null;
        const row = read(jobId);
        // An Undo or a finished write since this was queued wins.
        if (row && row.state !== "queued") return null;
        const writing = row?.level ?? level;
        const listingVerified = hasVerifiedListingMarker(
          row?.posting_result_json ?? null,
        );
        const now = nextStamp(row?.updated_at);
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, recoverable_read) VALUES (?, ?, 'writing', ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET state = 'writing', error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at`,
        ).run(
          jobId,
          writing,
          now,
          listingVerified ? VERIFIED_LISTING_JSON : null,
        );
        changed(jobId);
        return writing;
      });
    },

    startWritingLease(jobId, level) {
      return store.transaction(() => {
        if (stageOf(jobId) !== "shortlisted") return null;
        const row = read(jobId);
        // An Undo or a finished write since this was queued wins.
        if (row && row.state !== "queued") return null;
        const writing = row?.level ?? level;
        const listingVerified = hasVerifiedListingMarker(
          row?.posting_result_json ?? null,
        );
        const now = nextStamp(row?.updated_at);
        const token = randomUUID();
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, recoverable_read) VALUES (?, ?, 'writing', ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET state = 'writing', error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at`,
        ).run(
          jobId,
          writing,
          now,
          listingVerified ? VERIFIED_LISTING_JSON : null,
        );
        activeLeases.set(jobId, token);
        changed(jobId);
        return {
          level: writing,
          updatedAt: new Date(now).toISOString(),
          token,
          listingVerified,
        };
      });
    },

    releaseWriteLease(jobId, lease) {
      clearLease(jobId, lease);
    },

    markListingVerified(jobId, lease) {
      return store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) return false;
        const result = sql(
          `UPDATE resumes SET posting_result_json = ?
           WHERE job_id = ? AND state = 'writing'`,
        ).run(VERIFIED_LISTING_JSON, jobId);
        return Number(result.changes) > 0;
      });
    },

    isListingVerified(jobId) {
      return hasVerifiedListingMarker(read(jobId)?.posting_result_json ?? null);
    },

    finishWriting(jobId, draft, lease) {
      return store.transaction(() => {
        const row = read(jobId);
        if (stageOf(jobId) !== "shortlisted" || !leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return false;
        }
        const now = nextStamp(row!.updated_at);
        sql(
          `UPDATE resumes SET state = 'ready', error = NULL, posting_result_json = NULL, recoverable_read = 0, draft_json = ?, approved_at = NULL, pdf_path = NULL, updated_at = ?
           WHERE job_id = ?`,
        ).run(
          draft ? compactStoredResumeDraftJson(sql, draft) : null,
          now,
          jobId,
        );
        clearLease(jobId, lease);
        changed(jobId);
        return true;
      });
    },

    setProviderWaiting(jobId, waiting) {
      const before = providerWaiting.has(jobId);
      if (waiting) providerWaiting.add(jobId);
      else providerWaiting.delete(jobId);
      if (before !== waiting) changed(jobId);
    },
  };
}
