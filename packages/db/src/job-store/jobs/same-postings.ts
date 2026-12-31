import type { JobStage, SourcePostingDate } from "@nestor/contracts";

import {
  observedApplicationApplyTarget,
  observedApplicationTargetsForJob,
  readAllObservedJobUrls,
} from "../postings/observed-apply-urls";
import {
  listingPath,
  postingNumber,
  postingNumberGroups,
} from "../postings/posting-numbers";
import {
  compatibleRequisitionEmployer,
  extractUrlRequisitionId,
  namesEmployerRequisition,
  requisitionKeyPrefix,
} from "../postings/requisition-ids";
import {
  extractSourcePostingDatesFromJob,
  mergeSourcePostingDates,
  selectAuthoritativePostedAtMs,
} from "../postings/source-posting-dates";
import {
  effectiveSubmittedLedgerOutcomes,
  parseCanonicalJobId,
} from "../sends/effective-ledger-outcomes";
import { sentPages, sentThrough } from "../sends/sent-postings";
import type { Statements } from "../shared/statements";
import { isSpecificApplyUrl, normalizeUrl, boardOf } from "../postings/urls";
import { rolePrefix } from "../postings/employer-names";
import { extractAuthoritativeSendUrl } from "../postings/recorded-urls";
import {
  employerApplyTarget,
  isBoardRedirect,
  isEmployerOrAtsListingUrl,
  recordApplyTarget,
  sameApplyPosting,
  sendRevealsPosting,
} from "../postings/apply-targets";
import { savedPostingFacts } from "./posting-facts";
import {
  dropMisreadRequisitionKeys,
  samePostingCandidates,
  requisitionConflicts,
  savedRequisitionsConflict,
} from "./posting-matches";
import type { SamePostingMerge, SamePostingMergeReport } from "../shared/store";
import { isNonPostingApplyUrl } from "../postings/non-posting-urls";

/**
 * The requisition ID a listing or form URL names for its employer: one read
 * from the employer's own site or ATS tenant, a careers UUID, an explicit ATS
 * parameter, or a form the listing applies on. A third-party board's own
 * number is not the employer's.
 */
function employerRequisitionId(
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

/** Strictly preserves applied > resume > shortlisted > found > hidden. */
function progress(stage: JobStage, hideOwner: string | null): number {
  switch (stage) {
    case "applied":
      return 5;
    case "resume":
      return 4;
    case "shortlisted":
      return 3;
    case "found":
      return 2;
    case "hidden":
      return hideOwner === "person" || hideOwner === null ? 1 : 0;
  }
}

/** Tables that reference jobs, with the column and whether it holds one row per job. */
function jobReferences(
  sql: Statements,
): { table: string; column: string; onePerJob: boolean }[] {
  const tables = (
    sql(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    ).all() as { name: string }[]
  ).map((row) => row.name);
  const references: { table: string; column: string; onePerJob: boolean }[] =
    [];
  for (const table of tables) {
    const keys = sql(
      "SELECT [table] AS target, [from] AS column FROM pragma_foreign_key_list(?)",
    ).all(table) as { target: string; column: string }[];
    for (const key of keys) {
      if (key.target !== "jobs") continue;
      const unique = (
        sql(
          `SELECT il.name FROM pragma_index_list(?) il WHERE il."unique" = 1`,
        ).all(table) as { name: string }[]
      ).some((index) => {
        const columns = (
          sql("SELECT name FROM pragma_index_info(?)").all(index.name) as {
            name: string | null;
          }[]
        ).map((column) => column.name);
        return columns.length === 1 && columns[0] === key.column;
      });
      const primary = (
        sql("SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0").all(
          table,
        ) as { name: string; pk: number }[]
      ).map((column) => column.name);
      references.push({
        table,
        column: key.column,
        onePerJob:
          unique || (primary.length === 1 && primary[0] === key.column),
      });
    }
  }
  return references;
}

/**
 * Gives every saved job its employer-and-title key, then joins jobs that are
 * one posting seen on several boards, by the same rule a search uses when it
 * saves: same employer and title, no shared board, no different employer
 * apply target, and exactly one such earlier job. Every application,
 * tracker entry, resume, sighting and move moves to the kept job. A pair
 * where both jobs have their own record in a one-per-job table (two
 * applications, two tracker entries, two resumes) stays apart and is
 * reported. Safe to run again: merged jobs no longer exist.
 */
/**
 * The startup join of saved postings, pausing after each small piece of work.
 * It reads every saved job, which takes seconds on a large list, so the app
 * runs it a few milliseconds at a time (`runInSlices`). Each pause leaves the
 * saved jobs whole: a pair is joined within one piece.
 */
export function* samePostingMergeSteps(
  sql: Statements,
): Generator<undefined, SamePostingMergeReport> {
  const report: SamePostingMergeReport = {
    untangled: yield* untangleSteps(sql),
    merged: [],
    keptApart: [],
  };
  const addKey = sql(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const exists = sql("SELECT stage, hide_owner FROM jobs WHERE id = ?");
  let references: ReturnType<typeof jobReferences> | null = null;
  const apart = new Set<string>();
  const mergedInto = new Map<number, number>();
  const resolve = (id: number): number => {
    let current = id;
    while (mergedInto.has(current)) current = mergedInto.get(current)!;
    return current;
  };

  // Clear generic non-posting login/auth/error/blog apply_url values and drop
  // their junk job_keys, then rebuild legacy mixed-case url:/alias: job_keys
  // using canonical normalizeUrl and merge exact canonical-URL duplicate jobs.
  for (const row of sql(
    "SELECT id, apply_url FROM jobs WHERE apply_url IS NOT NULL",
  ).all() as { id: number; apply_url: string }[]) {
    yield;
    if (isNonPostingApplyUrl(row.apply_url)) {
      sql("UPDATE jobs SET apply_url = NULL WHERE id = ?").run(row.id);
    }
  }
  for (const row of sql(
    "SELECT job_id, url, apply_url FROM job_sightings WHERE apply_url IS NOT NULL",
  ).all() as { job_id: number; url: string; apply_url: string }[]) {
    yield;
    if (isNonPostingApplyUrl(row.apply_url)) {
      sql(
        "UPDATE job_sightings SET apply_url = NULL WHERE job_id = ? AND url = ?",
      ).run(row.job_id, row.url);
    }
  }

  const allJobs = sql(
    "SELECT id, company, title, location, url, apply_url, stage, hide_owner FROM jobs ORDER BY id",
  ).all() as {
    id: number;
    company: string;
    title: string;
    location: string;
    url: string;
    apply_url: string | null;
    stage: JobStage;
    hide_owner: string | null;
  }[];
  const jobsById = new Map(allJobs.map((job) => [job.id, job]));
  const jobOwnUrlNorm = new Map(
    allJobs.map((job) => [job.id, normalizeUrl(job.url)]),
  );
  const jobUrlsForAlias = (first: number, second: number): string[] =>
    (
      sql(
        `SELECT url FROM jobs WHERE id IN (?, ?)
         UNION
         SELECT url FROM job_sightings WHERE job_id IN (?, ?)`,
      ).all(first, second, first, second) as { url: string }[]
    ).map((row) => row.url);

  for (const row of sql(
    `SELECT key, job_id FROM job_keys
     WHERE (key >= 'url:' AND key < 'url;') OR (key >= 'alias:' AND key < 'alias;')`,
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const prefix = row.key.startsWith("alias:") ? "alias:" : "url:";
    const raw = row.key.slice(prefix.length);
    const asUrl = /^https?:\/\//iu.test(raw) ? raw : `https://${raw}`;
    const norm = normalizeUrl(asUrl);
    if (isNonPostingApplyUrl(asUrl) && norm !== jobOwnUrlNorm.get(row.job_id)) {
      sql("DELETE FROM job_keys WHERE key = ? AND job_id = ?").run(
        row.key,
        row.job_id,
      );
      continue;
    }
    const rebuilt = `${prefix}${norm}`;
    if (rebuilt !== row.key) {
      sql("DELETE FROM job_keys WHERE key = ? AND job_id = ?").run(
        row.key,
        row.job_id,
      );
      addKey.run(rebuilt, row.job_id);
    }
  }

  const atsJobIds = new Set(
    (
      sql(
        `SELECT job_id FROM job_details
         WHERE instr(facts_json, 'atsProvider') > 0
           AND json_valid(facts_json)
           AND TRIM(COALESCE(json_extract(facts_json, '$.atsProvider'), '')) <> ''`,
      ).all() as { job_id: number }[]
    ).map((row) => row.job_id),
  );

  const canonicalGroups = new Map<
    string,
    Map<
      number,
      {
        viaListingUrl: boolean;
        recorded: boolean;
        viaObservedRuntime: boolean;
      }
    >
  >();
  const registerCanonical = (
    normUrl: string,
    jobId: number,
    viaListingUrl: boolean,
    recorded = false,
    viaObservedRuntime = false,
  ) => {
    let members = canonicalGroups.get(normUrl);
    if (!members) {
      members = new Map();
      canonicalGroups.set(normUrl, members);
    }
    const prev = members.get(jobId);
    members.set(jobId, {
      recorded: recorded || Boolean(prev?.recorded),
      viaListingUrl: (prev?.viaListingUrl ?? false) || viaListingUrl,
      viaObservedRuntime: prev
        ? prev.viaObservedRuntime && viaObservedRuntime
        : viaObservedRuntime,
    });
  };
  for (const job of allJobs) {
    yield;
    registerCanonical(normalizeUrl(job.url), job.id, true);
    const target = observedApplicationApplyTarget(
      job.url,
      job.company,
      job.apply_url,
      atsJobIds.has(job.id),
    );
    if (target) registerCanonical(target, job.id, false);
  }
  for (const sighting of sql(
    "SELECT job_id, url, apply_url FROM job_sightings ORDER BY job_id, url",
  ).all() as { job_id: number; url: string; apply_url: string | null }[]) {
    yield;
    const job = jobsById.get(sighting.job_id);
    if (!job) continue;
    registerCanonical(normalizeUrl(sighting.url), job.id, true);
    const target = observedApplicationApplyTarget(
      sighting.url,
      job.company,
      sighting.apply_url,
      atsJobIds.has(job.id),
    );
    if (target) registerCanonical(target, job.id, false);
  }

  // Link submitted applications missing a specific `apply_url` using ONLY their
  // authoritative send URL (confirmed/submitted send_outcomes destination,
  // final stepReceipt, or review_json.pageUrl) so already-sent postings merge
  // with active duplicates without absorbing unrelated intermediate visits.
  const registerRecordedSubmittedUrl = (
    jobId: number,
    authoritativeUrl: string | null,
  ) => {
    if (!authoritativeUrl) return;
    const job = jobsById.get(jobId);
    if (!job) return;
    const target = employerApplyTarget(job.url, authoritativeUrl);
    if (!target) return;
    registerCanonical(
      target,
      job.id,
      false,
      sendRevealsPosting(sql, job.id, target),
    );
    if (!job.apply_url || !isSpecificApplyUrl(job.apply_url)) {
      sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
        authoritativeUrl,
        job.id,
      );
      job.apply_url = authoritativeUrl;
    }
  };
  for (const row of sql(
    `SELECT a.job_id, a.submission_outcome_json AS outcome_json,
            d.execution_json, d.review_json
     FROM applications a
     LEFT JOIN application_details d ON d.application_id = a.id
     WHERE a.state = 'submitted' OR a.submitted_at IS NOT NULL
     ORDER BY a.id`,
  ).all() as {
    job_id: number;
    outcome_json: string | null;
    execution_json: string | null;
    review_json: string | null;
  }[]) {
    yield;
    registerRecordedSubmittedUrl(
      row.job_id,
      extractAuthoritativeSendUrl({
        executionJson: row.execution_json,
        reviewJson: row.review_json,
        outcomeJson: row.outcome_json,
      }),
    );
  }
  const submittedLedgerRows = effectiveSubmittedLedgerOutcomes(sql)
    .flatMap((row) => {
      const jobId = parseCanonicalJobId(row.jobId);
      return jobId !== null && jobsById.has(jobId)
        ? [{ jobId, outcomeJson: row.value }]
        : [];
    })
    .sort((left, right) => left.jobId - right.jobId);
  for (const row of submittedLedgerRows) {
    yield;
    registerRecordedSubmittedUrl(
      row.jobId,
      extractAuthoritativeSendUrl({ outcomeJson: row.outcomeJson }),
    );
  }

  // Link listings whose followed redirect URL was also saved as a separate job.
  const followedCanonicalUrls = new Set<string>();
  for (const row of sql(
    `SELECT job_id, json_extract(facts_json, '$.applyLinkFollowedUrl') AS followed_url
     FROM job_details
     WHERE instr(facts_json, 'applyLinkFollowedUrl') > 0
       AND json_valid(facts_json)
       AND json_extract(facts_json, '$.applyLinkFollowedUrl') IS NOT NULL
     ORDER BY job_id`,
  ).all() as { job_id: number; followed_url: string }[]) {
    yield;
    const job = jobsById.get(row.job_id);
    if (!job || !row.followed_url || isNonPostingApplyUrl(row.followed_url))
      continue;
    const norm = normalizeUrl(row.followed_url);
    if (!norm) continue;
    followedCanonicalUrls.add(norm);
    registerCanonical(norm, job.id, false);
  }

  // Link applications (including pending/needs_you/stopped) that reached a
  // specific apply form at runtime via replay.lastUrl, blocker.url, or review
  // pageUrl. Keep separately owned resumes/applications apart while indexing
  // the discovered apply destination in job_keys for both current and future rows.
  for (const { jobId, urls } of readAllObservedJobUrls(sql)) {
    yield;
    const job = jobsById.get(jobId);
    if (!job) continue;
    const hasAts = atsJobIds.has(job.id);
    for (const url of urls) {
      yield;
      const target = observedApplicationApplyTarget(
        job.url,
        job.company,
        url,
        hasAts,
      );
      if (target) registerCanonical(target, job.id, false, false, true);
    }
  }
  for (const [normUrl, members] of canonicalGroups) {
    yield;
    if (members.size < 2) {
      const soleId = members.keys().next().value;
      if (soleId !== undefined) {
        if (members.get(soleId)!.viaListingUrl)
          addKey.run(`url:${normUrl}`, resolve(soleId));
        else recordApplyTarget(sql, normUrl, resolve(soleId));
      }
      continue;
    }
    const ordered = [...members.entries()].sort((left, right) => {
      const leftJob = jobsById.get(left[0])!;
      const rightJob = jobsById.get(right[0])!;
      const stageDiff =
        progress(rightJob.stage, rightJob.hide_owner) -
        progress(leftJob.stage, leftJob.hide_owner);
      return stageDiff !== 0 ? stageDiff : left[0] - right[0];
    });
    // A shared form may have several independent groups of duplicates.
    const anchors: typeof ordered = [];
    for (const [otherId, otherInfo] of ordered) {
      yield;
      const conflict = requisitionConflicts(sql);
      const anchor = anchors.find(
        ([id, info]) =>
          !conflict(resolve(id), resolve(otherId)) &&
          ((info.viaListingUrl && otherInfo.viaListingUrl) ||
            sameApplyPosting(
              jobsById.get(resolve(id))!,
              jobsById.get(resolve(otherId))!,
              normUrl,
              info.recorded || otherInfo.recorded,
            )),
      );
      if (!anchor) {
        anchors.push([otherId, otherInfo]);
        continue;
      }
      const [anchorId, anchorInfo] = anchor;
      const left = resolve(anchorId);
      const right = resolve(otherId);
      if (left === right || !exists.get(left) || !exists.get(right)) continue;
      const [first, second] = left < right ? [left, right] : [right, left];
      const pair = `${first}:${second}`;
      if (apart.has(pair)) continue;
      const aliasUrls = followedCanonicalUrls.has(normUrl)
        ? jobUrlsForAlias(first, second)
        : [];
      references ??= jobReferences(sql);
      const result = mergePair(sql, references, first, second, {
        allowResumeOverlap: !(
          anchorInfo.viaObservedRuntime || otherInfo.viaObservedRuntime
        ),
      });
      if ("tables" in result) {
        apart.add(pair);
        report.keptApart.push({ ids: [first, second], tables: result.tables });
      } else {
        mergedInto.set(result.merged, result.kept);
        for (const url of aliasUrls)
          addKey.run(`alias:${normalizeUrl(url)}`, result.kept);
        report.merged.push(result);
      }
    }
    for (const [id, info] of ordered) {
      yield;
      const survivor = resolve(id);
      if (info.viaListingUrl) addKey.run(`url:${normUrl}`, survivor);
      else recordApplyTarget(sql, normUrl, survivor);
    }
  }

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
      references ??= jobReferences(sql);
      const result = mergePair(sql, references, first, second);
      if ("tables" in result) {
        apart.add(pair);
        report.keptApart.push({ ids: [first, second], tables: result.tables });
      } else {
        mergedInto.set(result.merged, result.kept);
        report.merged.push(result);
      }
    }
  }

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
        references ??= jobReferences(sql);
        const result = mergePair(sql, references, first, second, {
          allowResumeOverlap: true,
        });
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

  // Pre-existing redirect duplicates: a listing card read whose source URL
  // matched an earlier job's key but was saved as a separate job under its
  // redirected canonical URL.
  const redirectLinks = sql(
    `SELECT DISTINCT k.job_id AS first_id, e.job_id AS second_id, e.url AS card_url
     FROM listing_card_evidence e
     JOIN job_keys k ON k.key = 'url:' || e.url
     WHERE e.job_id <> k.job_id
     ORDER BY min(k.job_id, e.job_id), max(k.job_id, e.job_id)`,
  ).all() as { first_id: number; second_id: number; card_url: string }[];
  for (const link of redirectLinks) {
    yield;
    const left = resolve(link.first_id);
    const right = resolve(link.second_id);
    if (left === right || !exists.get(left) || !exists.get(right)) continue;
    if (savedRequisitionsConflict(sql, left, right)) continue;
    const [first, second] = left < right ? [left, right] : [right, left];
    const pair = `${first}:${second}`;
    if (apart.has(pair)) continue;
    const urls = (
      sql(
        `SELECT url FROM jobs WHERE id IN (?, ?)
         UNION
         SELECT url FROM job_sightings WHERE job_id IN (?, ?)`,
      ).all(first, second, first, second) as { url: string }[]
    ).map((row) => row.url);
    references ??= jobReferences(sql);
    const result = mergePair(sql, references, first, second);
    if ("tables" in result) {
      apart.add(pair);
      report.keptApart.push({ ids: [first, second], tables: result.tables });
    } else {
      mergedInto.set(result.merged, result.kept);
      addKey.run(`alias:${link.card_url}`, result.kept);
      for (const url of urls)
        addKey.run(`alias:${normalizeUrl(url)}`, result.kept);
      report.merged.push(result);
    }
  }
  // Ensure every surviving job carries a normalized legal-form role key so
  // aliases such as "Proxify" and "Proxify AB" land in one role group.
  // Jobs just untangled had corrupted metadata; wait for their own page read.
  const untangledIds = new Set(report.untangled.map((entry) => entry.id));
  const existingRoleKeys = new Map<number, string[]>();
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'role:' AND key < 'role;'",
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const keys = existingRoleKeys.get(row.job_id) ?? [];
    keys.push(row.key);
    existingRoleKeys.set(row.job_id, keys);
  }
  for (const job of sql(
    "SELECT id, company, title FROM jobs ORDER BY id",
  ).all() as { id: number; company: string; title: string }[]) {
    yield;
    if (untangledIds.has(job.id)) continue;
    const prefix = rolePrefix(job.company, job.title);
    const currentKeys = existingRoleKeys.get(job.id) ?? [];
    if (!prefix) {
      if (currentKeys.length) {
        sql(
          "DELETE FROM job_keys WHERE job_id = ? AND key >= 'role:' AND key < 'role;'",
        ).run(job.id);
      }
      continue;
    }
    const hasNormalized = currentKeys.some((key) => key.startsWith(prefix));
    const hasStale = currentKeys.some((key) => !key.startsWith(prefix));
    if (hasStale) {
      sql(
        "DELETE FROM job_keys WHERE job_id = ? AND key >= 'role:' AND key < 'role;'",
      ).run(job.id);
      addKey.run(`${prefix}${job.id}`, job.id);
    } else if (!hasNormalized) {
      addKey.run(`${prefix}${job.id}`, job.id);
    }
  }
  const groups = new Map<string, number[]>();
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'role:' AND key < 'role;' ORDER BY key",
  ).all() as { key: string; job_id: number }[]) {
    yield;
    const prefix = row.key.slice(0, row.key.lastIndexOf("|") + 1);
    const ids = groups.get(prefix) ?? [];
    if (!ids.includes(row.job_id)) ids.push(row.job_id);
    groups.set(prefix, ids);
  }
  for (const [prefix, ids] of groups) {
    yield;
    if (ids.length < 2) continue;
    // Cross-board collapse for distinct-board sightings sharing normalized
    // employer+title. Same-board or shared generic-portal postings without
    // posting-level evidence stay distinct.
    const surviving = [
      ...new Set(ids.map(resolve).filter((id) => Boolean(exists.get(id)))),
    ].sort((a, b) => a - b);
    if (surviving.length < 2) continue;
    for (const id of surviving) {
      yield;
      if (!exists.get(id)) continue;
      const own = savedPostingFacts(sql, id);
      // Only earlier jobs: a later one meets this job from its own turn.
      const candidates = samePostingCandidates(sql, prefix, own, id).filter(
        (other) => other < id,
      );
      if (candidates.length !== 1) continue;
      const other = candidates[0]!;
      const pair = `${other}:${id}`;
      if (apart.has(pair)) continue;
      references ??= jobReferences(sql);
      const result = mergePair(sql, references, other, id);
      if ("tables" in result) {
        apart.add(pair);
        report.keptApart.push({ ids: [other, id], tables: result.tables });
      } else {
        mergedInto.set(result.merged, result.kept);
        report.merged.push(result);
      }
    }
  }
  if (report.merged.length > 0) {
    sql(
      "UPDATE job_stage_counts SET n = (SELECT COUNT(*) FROM jobs WHERE jobs.stage = job_stage_counts.stage)",
    ).run();
    sql(
      "UPDATE tracker_counts SET n = (SELECT COUNT(*) FROM tracker WHERE tracker.status = tracker_counts.status AND tracker.archived_at IS NULL)",
    ).run();
  }
  return report;
}

/**
 * Joins two saved jobs found to be one posting, by the same rule as the
 * startup merge. Returns the kept job, or null when each has its own
 * application, tracker entry or resume and they stay apart.
 */
export function joinSavedJobs(
  sql: Statements,
  left: number,
  right: number,
): number | null {
  if (savedRequisitionsConflict(sql, left, right)) return null;
  const result = mergePair(
    sql,
    jobReferences(sql),
    Math.min(left, right),
    Math.max(left, right),
  );
  return "kept" in result ? result.kept : null;
}

function mergePair(
  sql: Statements,
  references: ReturnType<typeof jobReferences>,
  first: number,
  second: number,
  options: { allowResumeOverlap?: boolean } = {},
): SamePostingMerge | { tables: string[] } {
  const owned = (table: string, column: string, id: number) =>
    Boolean(
      sql(`SELECT 1 FROM "${table}" WHERE "${column}" = ? LIMIT 1`).get(id),
    );
  const hasSendOutcome = (id: number) =>
    Boolean(
      sql("SELECT 1 FROM send_outcomes WHERE job_id = ? LIMIT 1").get(
        String(id),
      ),
    );
  // The listing body, fit and other per-job derivations follow the kept job.
  const derived = new Set(["job_details"]);
  const records = references.filter(
    (reference) => reference.onePerJob && !derived.has(reference.table),
  );
  const both = records
    .filter(
      (reference) =>
        owned(reference.table, reference.column, first) &&
        owned(reference.table, reference.column, second),
    )
    .map((reference) => reference.table);
  if (hasSendOutcome(first) && hasSendOutcome(second)) {
    both.push("send_outcomes");
  }
  if (
    both.length &&
    !(options.allowResumeOverlap && both.every((table) => table === "resumes"))
  ) {
    return { tables: both };
  }
  const rank = (id: number) => {
    const row = sql("SELECT stage, hide_owner FROM jobs WHERE id = ?").get(
      id,
    ) as { stage: JobStage; hide_owner: string | null };
    const records_ = records.filter((reference) =>
      owned(reference.table, reference.column, id),
    ).length;
    return (
      (hasSendOutcome(id) ? 1000 : 0) +
      progress(row.stage, row.hide_owner) * 100 +
      records_ * 10
    );
  };
  const [kept, merged] =
    rank(second) > rank(first) ? [second, first] : [first, second];
  // Shared destinations and requisition keys include the owner in the key.
  // Release the old suffix before SQLite can reuse the deleted job's ID.
  for (const { key } of sql(
    `SELECT key FROM job_keys WHERE job_id=?
       AND ((key >= 'apply:' AND key < 'apply;') OR (key >= 'req:' AND key < 'req;'))`,
  ).all(merged) as { key: string }[]) {
    sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)").run(
      key.slice(0, key.lastIndexOf("|") + 1) + kept,
      kept,
    );
    sql("DELETE FROM job_keys WHERE key=?").run(key);
  }
  // Preserve per-source posting dates across both merged rows and ensure
  // employer ATS publication date beats board date.
  const dateRowStmt = sql(
    `SELECT j.url, j.company, j.source_label, j.posted_at, d.facts_json
     FROM jobs j JOIN job_details d ON d.job_id = j.id
     WHERE j.id = ?`,
  );
  const readSourceDates = (id: number): SourcePostingDate[] => {
    const row = dateRowStmt.get(id) as
      | {
          url: string;
          company: string;
          source_label: string;
          posted_at: number;
          facts_json: string;
        }
      | undefined;
    if (!row) return [];
    let facts: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.facts_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        facts = parsed as Record<string, unknown>;
      }
    } catch {
      facts = {};
    }
    return extractSourcePostingDatesFromJob({
      url: row.url,
      company: row.company,
      sourceId: row.source_label,
      sourceLabel: row.source_label,
      postedAt:
        row.posted_at > 0 ? new Date(row.posted_at).toISOString() : null,
      facts: {
        atsProvider:
          typeof facts.atsProvider === "string" ? facts.atsProvider : null,
        employerPosting:
          facts.employerPosting && typeof facts.employerPosting === "object"
            ? (facts.employerPosting as { pageUrl: string; postedAt?: string })
            : undefined,
        sourcePostingDates: Array.isArray(facts.sourcePostingDates)
          ? (facts.sourcePostingDates as SourcePostingDate[])
          : undefined,
      },
      isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
    });
  };
  const mergedDates = mergeSourcePostingDates({
    existing: readSourceDates(kept),
    incoming: readSourceDates(merged),
    normalizeUrl,
    now: Date.now(),
    repostMinAdvanceMs: 7 * 24 * 60 * 60 * 1000,
    repostMaxFutureSkewMs: 24 * 60 * 60 * 1000,
  });
  const bestPostedAt = selectAuthoritativePostedAtMs(mergedDates);
  for (const { table, column } of references)
    sql(
      `UPDATE OR IGNORE "${table}" SET "${column}" = ? WHERE "${column}" = ?`,
    ).run(kept, merged);
  sql(
    `UPDATE jobs SET
       found_at = min(found_at, (SELECT found_at FROM jobs WHERE id = ?)),
       seen_at = max(seen_at, (SELECT seen_at FROM jobs WHERE id = ?)),
       posted_at = CASE WHEN ? > 0 THEN ? ELSE posted_at END,
       apply_url = coalesce(apply_url, (SELECT apply_url FROM jobs WHERE id = ?)),
       source_count = (SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?)
     WHERE id = ?`,
  ).run(merged, merged, bestPostedAt, bestPostedAt, merged, kept, kept);
  if (mergedDates.length > 0) {
    sql(
      "UPDATE job_details SET facts_json = json_set(facts_json, '$.sourcePostingDates', json(?)) WHERE job_id = ?",
    ).run(JSON.stringify(mergedDates), kept);
  }
  // What could not move is a repeat of the kept job's own row.
  sql("DELETE FROM jobs WHERE id = ?").run(merged);
  return { kept, merged };
}

/**
 * One listing on a board, across its hosts, its tracking parameters and the
 * sections it is filed under: We Work Remotely serves one posting at
 * /listings/<name> and /remote-jobs/<name>.
 */
function listingOf(url: string): string {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
    return `${boardOf(url)}/${name.toLowerCase()}`;
  } catch {
    return url.toLowerCase();
  }
}

/**
 * Lets a job go of listings that were joined to it by mistake. A board's own
 * page that many listings carry as their apply link (a help article, an
 * account sign-up) and a board number that repeats across employers once
 * joined every such listing into one job, and the next full read of any of
 * them rewrote that job's facts. A job is tangled when its own board holds
 * another listing, or another board holds several, that neither its own
 * listing (its first URL, which is never rewritten) nor its employer's
 * application form ties to it. A tangled job keeps only those tied listings.
 * The rest are let go with their keys and remembered cards, and its own
 * card is forgotten too, so the next search reads each listing again and
 * saves or joins it by the current rules; reading its own page restores the
 * job's facts. Jobs whose listings are one per board are left alone.
 */
function* untangleSteps(
  sql: Statements,
): Generator<undefined, { id: number; released: number }[]> {
  const report: { id: number; released: number }[] = [];
  const jobs = sql(
    `SELECT j.id, j.company, j.url, j.apply_url FROM jobs j
     WHERE (SELECT count(*) FROM job_sightings s WHERE s.job_id = j.id) > 1`,
  ).all() as {
    id: number;
    company: string;
    url: string;
    apply_url: string | null;
  }[];
  for (const job of jobs) {
    yield;
    const sightings = sql(
      "SELECT url, apply_url FROM job_sightings WHERE job_id = ?",
    ).all(job.id) as { url: string; apply_url: string | null }[];
    const own = listingOf(job.url);
    const targets = new Set<string>();
    // Its facts and apply link may have been rewritten; its own listing's
    // sightings keep the link that listing gave.
    for (const row of sightings.filter((s) => listingOf(s.url) === own)) {
      const target = employerApplyTarget(row.url, row.apply_url);
      if (target) targets.add(target);
    }
    // The posting its application was sent through ties a listing too, when
    // the listing that was applied to stored no link to it.
    const sent = sentPages(sql, job.id);
    const observed = observedApplicationTargetsForJob(
      sql,
      job.id,
      job.url,
      job.company,
    );
    // Proven redirect/card URL aliases of this job stay tied across restarts.
    const aliases = new Set(
      (
        sql(
          "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'alias:' AND key < 'alias;'",
        ).all(job.id) as { key: string }[]
      ).map((row) => row.key.slice("alias:".length)),
    );
    // A board keeps the posting number it reported as this job's ID when the
    // employer retitles the posting, so its other addresses carry it too.
    const ownPath = listingPath(normalizeUrl(job.url));
    const numbers = ownPath
      ? (
          sql(
            "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'id:' AND key < 'id;'",
          ).all(job.id) as { key: string }[]
        )
          .map(({ key }) => key.slice(key.indexOf(":", 3) + 1))
          .filter((id) => postingNumber(id) === id && ownPath.tokens.has(id))
      : [];
    const carriesNumber = (url: string) => {
      const path = numbers.length ? listingPath(normalizeUrl(url)) : null;
      return (
        path !== null &&
        path.parent === ownPath?.parent &&
        numbers.some((number) => path.tokens.has(number))
      );
    };
    // Only the employer's own numbers tie a listing: another board can
    // number a different employer's posting the same way.
    const reqOf = (url: string | null, trusted: boolean) =>
      employerRequisitionId(url, job.company, trusted);
    const formReqOf = (row: { url: string; apply_url: string | null }) =>
      reqOf(
        row.apply_url,
        employerApplyTarget(row.url, row.apply_url) !== null,
      );
    const ownReqIds = new Set<string>();
    const ownUrlReq = reqOf(job.url, false);
    if (ownUrlReq) ownReqIds.add(ownUrlReq);
    for (const row of sightings.filter((s) => listingOf(s.url) === own)) {
      const req = formReqOf(row);
      if (req) ownReqIds.add(req);
    }
    const carriesOwnReqId = (row: {
      url: string;
      apply_url: string | null;
    }) => {
      if (!ownReqIds.size) return false;
      const u = reqOf(row.url, false);
      if (u && ownReqIds.has(u)) return true;
      const a = formReqOf(row);
      return Boolean(a && ownReqIds.has(a));
    };
    const tied = (row: { url: string; apply_url: string | null }) => {
      if (listingOf(row.url) === own) return true;
      if (aliases.has(normalizeUrl(row.url))) return true;
      if (carriesNumber(row.url)) return true;
      if (carriesOwnReqId(row)) return true;
      const target = employerApplyTarget(row.url, row.apply_url);
      if (
        target !== null &&
        (targets.has(target) ||
          sentThrough(sent, target) ||
          observed.includes(target))
      ) {
        return true;
      }
      return observed.includes(normalizeUrl(row.url));
    };
    const listings = new Map<string, Set<string>>();
    for (const row of sightings) {
      const board = boardOf(row.url);
      const seen = listings.get(board) ?? new Set<string>();
      seen.add(listingOf(row.url));
      listings.set(board, seen);
    }
    const loose = sightings.filter((row) => !tied(row));
    const tangled = loose.some((row) => {
      const board = boardOf(row.url);
      return board === boardOf(job.url) || listings.get(board)!.size > 1;
    });
    if (!tangled) continue;
    const kept = sightings.filter(tied);
    for (const row of loose)
      sql("DELETE FROM job_sightings WHERE job_id = ? AND url = ?").run(
        job.id,
        row.url,
      );
    // Its keys came partly from listings that were never this job's, and
    // partly from shared board pages no key is made from any more. It keeps
    // the keys of its own listings and employer forms; its own page gives
    // back the rest when it is read again.
    sql(
      `DELETE FROM job_keys WHERE job_id = ? AND (key >= 'id:' AND key < 'id;'
         OR key >= 'apply:' AND key < 'apply;'
         OR key >= 'req:' AND key < 'req;'
         OR key >= 'url:' AND key < 'url;' OR key >= 'facts:' AND key < 'facts;'
         OR key >= 'role:' AND key < 'role;')`,
    ).run(job.id);
    const addKey = sql(
      "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
    );
    addKey.run(`url:${normalizeUrl(job.url)}`, job.id);
    for (const reqId of ownReqIds)
      addKey.run(`${requisitionKeyPrefix(reqId)}${job.id}`, job.id);
    for (const row of kept) {
      addKey.run(`url:${normalizeUrl(row.url)}`, job.id);
      const target = employerApplyTarget(row.url, row.apply_url);
      if (target) recordApplyTarget(sql, target, job.id);
    }
    for (const obs of observed) recordApplyTarget(sql, obs, job.id);
    sql("DELETE FROM listing_card_evidence WHERE job_id = ?").run(job.id);
    if (!kept.some((row) => row.apply_url === job.apply_url))
      sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
        kept.find((row) => listingOf(row.url) === own)?.apply_url ?? null,
        job.id,
      );
    sql(
      "UPDATE jobs SET source_count = (SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?) WHERE id = ?",
    ).run(job.id, job.id);
    report.push({ id: job.id, released: loose.length });
  }
  return report;
}
