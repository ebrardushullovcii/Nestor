import type { StatementSync } from "node:sqlite";
import { postingNumberGroups } from "../../postings/posting-numbers";
import {
  compatibleRequisitionEmployer,
  extractUrlRequisitionId,
  namesEmployerRequisition,
  requisitionKeyPrefix,
} from "../../postings/requisition-ids";
import type { Statements } from "../../shared/statements";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";
import {
  employerApplyTarget,
  isBoardRedirect,
  isEmployerOrAtsListingUrl,
} from "../../postings/apply-targets";
import {
  dropMisreadRequisitionKeys,
  savedRequisitionsConflict,
} from "./posting-matches";
import type { SamePostingMergeReport } from "../../shared/store";
import {
  jobReferences,
  mergePair,
  type MergeReferenceState,
  type MergeListing,
} from "./same-posting-pair";

/**
 * The requisition ID a listing or form URL names for its employer: one read
 * from the employer's own site or ATS tenant, a careers UUID, an explicit ATS
 * parameter, or a form the listing applies on. A third-party board's own
 * number is not the employer's.
 */
export function employerRequisitionId(
  rawUrl: string | null | undefined,
  company: string,
  trustedEmployer: boolean,
): string | null {
  if (!rawUrl || isNonPostingApplyUrl(rawUrl)) return null;
  const extracted = extractUrlRequisitionId(rawUrl);
  return extracted &&
    namesEmployerRequisition(
      extracted,
      trustedEmployer || isEmployerOrAtsListingUrl(rawUrl, company),
    )
    ? extracted.id
    : null;
}

export function* mergeRequisitionGroups(input: {
  reqGroups: Map<string, Set<number>>;
  resolve: (id: number) => number;
  exists: StatementSync;
  jobsById: Map<number, MergeListing>;
  sql: Statements;
  apart: Set<string>;
  mergeState: MergeReferenceState;
  report: SamePostingMergeReport;
  mergedInto: Map<number, number>;
}) {
  const {
    reqGroups,
    resolve,
    exists,
    jobsById,
    sql,
    apart,
    report,
    mergedInto,
  } = input;
  const { mergeState } = input;
  for (const [reqId, rawMembers] of reqGroups) {
    yield;
    const members = [
      ...new Set(
        [...rawMembers].map(resolve).filter((id) => Boolean(exists.get(id))),
      ),
    ].sort((a, b) => a - b);
    if (members.length < 2) continue;
    for (let i = 0; i < members.length; i++) {
      yield;
      for (let j = i + 1; j < members.length; j++) {
        yield;
        const left = resolve(members[i]!);
        const right = resolve(members[j]!);
        if (left === right || !exists.get(left) || !exists.get(right)) continue;
        const leftJob = jobsById.get(left);
        const rightJob = jobsById.get(right);
        if (
          !leftJob ||
          !rightJob ||
          !compatibleRequisitionEmployer(
            leftJob.company,
            rightJob.company,
            reqId,
          )
        ) {
          continue;
        }
        if (savedRequisitionsConflict(sql, left, right)) continue;
        const [first, second] = left < right ? [left, right] : [right, left];
        const pair = `${first}:${second}`;
        if (apart.has(pair)) continue;
        mergeState.references ??= jobReferences(sql);
        const result = mergePair(
          sql,
          mergeState.references,
          first,
          second,
          true,
        );
        if ("tables" in result) {
          apart.add(pair);
          report.keptApart.push({
            ids: [first, second],
            tables: result.tables,
          });
        } else {
          mergedInto.set(result.merged, result.kept);
          report.merged.push(result);
        }
      }
    }
  }
}

export function* collectRequisitionGroups(input: {
  sql: Statements;
  exists: StatementSync;
  resolve: (id: number) => number;
  addKey: StatementSync;
  allJobs: MergeListing[];
  jobsById: Map<number, MergeListing>;
}) {
  const { sql, exists, resolve, addKey, allJobs, jobsById } = input;
  // Cross-domain exact requisition ID / UUID collapse across employer careers
  // pages and ATS boards (e.g. `linear.app/careers/<uuid>` vs `jobs.ashbyhq.com/linear/<uuid>`,
  // `vercel.com/careers/<slug>-<id>` vs `job-boards.greenhouse.io/vercel/jobs/<id>`,
  // `careers.nebius.com/?gh_jid=<id>` vs `boards.greenhouse.io/nebius/jobs/<id>`).
  // Keys an earlier reading of dates, codes and board redirects made.
  for (const { job_id } of sql(
    "SELECT DISTINCT job_id FROM job_keys WHERE key >= 'req:' AND key < 'req;'",
  ).all() as { job_id: number }[]) {
    yield;
    if (exists.get(job_id)) dropMisreadRequisitionKeys(sql, job_id);
  }
  const listingsByJob = new Map<number, string[]>();
  for (const row of sql(
    "SELECT job_id, url FROM job_sightings ORDER BY job_id",
  ).all() as { job_id: number; url: string }[]) {
    yield;
    const urls = listingsByJob.get(row.job_id) ?? [];
    urls.push(row.url);
    listingsByJob.set(row.job_id, urls);
  }
  const boardsByJob = new Map<number, string[]>();
  const boardListings = (job: { id: number; company: string; url: string }) => {
    let boards = boardsByJob.get(job.id);
    if (!boards) {
      boards = [job.url, ...(listingsByJob.get(job.id) ?? [])].filter(
        (url) => !isEmployerOrAtsListingUrl(url, job.company),
      );
      boardsByJob.set(job.id, boards);
    }
    return boards;
  };
  // The saved job's listing and application link can come from two boards.
  const formTrusted = (
    job: { id: number; company: string; url: string },
    listingUrl: string,
    applyUrl: string,
  ) =>
    employerApplyTarget(listingUrl, applyUrl) !== null &&
    !isBoardRedirect(applyUrl, boardListings(job));
  const reqGroups = new Map<string, Set<number>>();
  const registerReq = (reqId: string, jobId: number) => {
    const survivor = resolve(jobId);
    if (!exists.get(survivor)) return;
    addKey.run(`${requisitionKeyPrefix(reqId)}${survivor}`, survivor);
    let members = reqGroups.get(reqId);
    if (!members) {
      members = new Set();
      reqGroups.set(reqId, members);
    }
    members.add(survivor);
  };
  const collectUrlReq = (
    rawUrl: string | null | undefined,
    company: string,
    trustedEmployer: boolean,
    jobId: number,
  ) => {
    const id = employerRequisitionId(rawUrl, company, trustedEmployer);
    if (id) registerReq(id, jobId);
  };
  for (const job of allJobs) {
    yield;
    if (!exists.get(resolve(job.id))) continue;
    collectUrlReq(job.url, job.company, false, job.id);
    if (job.apply_url) {
      collectUrlReq(
        job.apply_url,
        job.company,
        formTrusted(job, job.url, job.apply_url),
        job.id,
      );
    }
  }
  for (const sighting of sql(
    "SELECT job_id, url, apply_url FROM job_sightings ORDER BY job_id, url",
  ).all() as { job_id: number; url: string; apply_url: string | null }[]) {
    yield;
    const job = jobsById.get(sighting.job_id);
    if (!job || !exists.get(resolve(job.id))) continue;
    collectUrlReq(sighting.url, job.company, false, job.id);
    if (sighting.apply_url) {
      collectUrlReq(
        sighting.apply_url,
        job.company,
        formTrusted(job, sighting.url, sighting.apply_url),
        job.id,
      );
    }
  }
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'req:' AND key < 'req;'",
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const sep = row.key.indexOf("|", 4);
    if (sep > 4) registerReq(row.key.slice(4, sep), row.job_id);
  }

  return { reqGroups };
}

export function* mergePostingNumberGroups(input: {
  sql: Statements;
  resolve: (id: number) => number;
  exists: StatementSync;
  apart: Set<string>;
  mergeState: MergeReferenceState;
  report: SamePostingMergeReport;
  mergedInto: Map<number, number>;
}) {
  const { sql, resolve, exists, apart, report, mergedInto } = input;
  const { mergeState } = input;
  // One board posting saved under several addresses: the board kept its
  // posting number while the employer retitled it, and only one of the
  // saved listings recorded that number.
  for (const group of postingNumberGroups(sql)) {
    yield;
    for (const otherId of group.others) {
      yield;
      const left = resolve(group.owner);
      const right = resolve(otherId);
      if (left === right || !exists.get(left) || !exists.get(right)) continue;
      if (savedRequisitionsConflict(sql, left, right)) continue;
      const [first, second] = left < right ? [left, right] : [right, left];
      const pair = `${first}:${second}`;
      if (apart.has(pair)) continue;
      mergeState.references ??= jobReferences(sql);
      const result = mergePair(sql, mergeState.references, first, second);
      if ("tables" in result) {
        apart.add(pair);
        report.keptApart.push({ ids: [first, second], tables: result.tables });
      } else {
        mergedInto.set(result.merged, result.kept);
        report.merged.push(result);
      }
    }
  }
}
