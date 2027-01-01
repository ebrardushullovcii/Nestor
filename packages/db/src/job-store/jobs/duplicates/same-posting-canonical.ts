import type { StatementSync } from "node:sqlite";
import {
  observedApplicationApplyTarget,
  readAllObservedJobUrls,
} from "../../postings/observed-apply-urls";
import {
  effectiveSubmittedLedgerOutcomes,
  parseCanonicalJobId,
} from "../../sends/ledger/effective-ledger-outcomes";
import type { Statements } from "../../shared/statements";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";
import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { extractAuthoritativeSendUrl } from "../../postings/recorded-urls";
import {
  employerApplyTarget,
  recordApplyTarget,
  sameApplyPosting,
  sendRevealsPosting,
} from "../../postings/apply-targets";
import { requisitionConflicts } from "./posting-matches";
import type { SamePostingMergeReport } from "../../shared/store";
import {
  progress,
  jobReferences,
  mergePair,
  type MergeReferenceState,
  type MergeListing,
} from "./same-posting-pair";

export function* mergeCanonicalGroups(input: {
  canonicalGroups: Map<
    string,
    Map<
      number,
      { viaListingUrl: boolean; recorded: boolean; viaObservedRuntime: boolean }
    >
  >;
  addKey: StatementSync;
  resolve: (id: number) => number;
  sql: Statements;
  jobsById: Map<number, MergeListing>;
  exists: StatementSync;
  apart: Set<string>;
  followedCanonicalUrls: Set<string>;
  jobUrlsForAlias: (first: number, second: number) => string[];
  mergeState: MergeReferenceState;
  report: SamePostingMergeReport;
  mergedInto: Map<number, number>;
}) {
  const {
    canonicalGroups,
    addKey,
    resolve,
    sql,
    jobsById,
    exists,
    apart,
    followedCanonicalUrls,
    jobUrlsForAlias,
    report,
    mergedInto,
  } = input;
  const { mergeState } = input;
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
      mergeState.references ??= jobReferences(sql);
      const result = mergePair(
        sql,
        mergeState.references,
        first,
        second,
        !(anchorInfo.viaObservedRuntime || otherInfo.viaObservedRuntime),
      );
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
}

export function* indexObservedTargets(input: {
  sql: Statements;
  jobsById: Map<number, MergeListing>;
  atsJobIds: Set<number>;
  registerCanonical: (
    normUrl: string,
    jobId: number,
    viaListingUrl: boolean,
    options?: { recorded?: boolean; viaObservedRuntime?: boolean },
  ) => void;
}) {
  const { sql, jobsById, atsJobIds, registerCanonical } = input;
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
      if (target)
        registerCanonical(target, job.id, false, {
          recorded: false,
          viaObservedRuntime: true,
        });
    }
  }
}

export function* indexRecordedTargets(
  jobsById: Map<number, MergeListing>,
  registerCanonical: (
    normUrl: string,
    jobId: number,
    viaListingUrl: boolean,
    options?: { recorded?: boolean; viaObservedRuntime?: boolean },
  ) => void,
  sql: Statements,
) {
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
    registerCanonical(target, job.id, false, {
      recorded: sendRevealsPosting(sql, job.id, target),
    });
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

  return { followedCanonicalUrls };
}

export function* indexCanonicalListings(
  sql: Statements,
  allJobs: MergeListing[],
  jobsById: Map<number, MergeListing>,
) {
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
    { recorded = false, viaObservedRuntime = false } = {},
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

  return { canonicalGroups, registerCanonical, atsJobIds };
}

export function* rebuildListingKeys(
  sql: Statements,
  jobOwnUrlNorm: Map<number, string>,
  addKey: StatementSync,
) {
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
}

export function* clearNonPostingLinks(sql: Statements) {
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
}
