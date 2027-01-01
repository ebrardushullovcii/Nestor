import type { MutableFitHistory } from "./fit-company-history-context";
import { normalizeEmployerKey } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/dates";
import { extractRecordedApplicationUrls } from "../../postings/recorded-urls";
import {
  effectiveLedgerOutcomes,
  parseCanonicalJobId,
} from "../../sends/ledger/effective-ledger-outcomes";
import {
  mergeRecordedUrls,
  uniqueFitStrings,
} from "../../sends/ledger/posting-outcome-evidence";
import {
  type FitCompanyHistoryContext,
  parseFitOutcomeJson,
} from "./fit-company-history-context";

export function readFitLedgerHistory(
  store: JobStore,
  context: Pick<
    FitCompanyHistoryContext,
    | "matchesCompany"
    | "getFacts"
    | "safePostingUrl"
    | "safeApplyPostingUrl"
    | "sendByJobId"
    | "stopByJobId"
    | "outcomeByJobId"
    | "isRepresentedLedgerKey"
    | "registerKnownUrls"
    | "settledIdempotencyKeys"
    | "settledPreflightIds"
  >,
) {
  const {
    matchesCompany,
    getFacts,
    safePostingUrl,
    safeApplyPostingUrl,
    sendByJobId,
    stopByJobId,
    outcomeByJobId,
    isRepresentedLedgerKey,
    registerKnownUrls,
    settledIdempotencyKeys,
    settledPreflightIds,
  } = context;
  // Include effective recorded send_outcomes (submitted, not_submitted, and
  // unresolved uncertain sends) for matching employers, skipping historical
  // revisions superseded in send_keys and stale uncertain rows.
  const effectiveOutcomes = effectiveLedgerOutcomes(store.sql);
  const ledgerJobIds = new Set<number>();
  for (const entry of effectiveOutcomes) {
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId !== null) ledgerJobIds.add(jobId);
  }
  const ledgerJobsById = new Map<
    number,
    {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }
  >();
  if (ledgerJobIds.size > 0) {
    const fetched = store
      .sql(
        `SELECT id, company, title, url, apply_url
         FROM jobs
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...ledgerJobIds])) as {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }[];
    for (const job of fetched) ledgerJobsById.set(job.id, job);
  }
  const ledgerRows = effectiveOutcomes.flatMap((entry) => {
    const jobId = parseCanonicalJobId(entry.jobId);
    if (jobId === null) return [];
    const job = ledgerJobsById.get(jobId);
    if (!job) return [];
    const name = normalizeEmployerKey(job.company);
    if (!matchesCompany(name)) return [];
    const parsed = parseFitOutcomeJson(entry.value);
    if (!parsed) return [];
    if (parsed.outcome !== "outcome_uncertain") {
      if (parsed.idempotencyKey) {
        settledIdempotencyKeys.add(parsed.idempotencyKey);
      } else if (parsed.preflightId) {
        settledPreflightIds.add(parsed.preflightId);
      }
    }
    return [
      {
        row: {
          job_id: job.id,
          company: job.company,
          title: job.title,
          url: job.url,
          apply_url: job.apply_url,
          outcome_json: entry.value,
        },
        name,
        parsed,
      },
    ];
  });

  const seenLedgerOutcomes = new Set<string>();
  for (const { row, name, parsed } of ledgerRows) {
    if (
      parsed.outcome === "outcome_uncertain" &&
      ((parsed.idempotencyKey &&
        settledIdempotencyKeys.has(parsed.idempotencyKey)) ||
        (!parsed.idempotencyKey &&
          parsed.preflightId &&
          settledPreflightIds.has(parsed.preflightId)))
    ) {
      continue;
    }
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = registerKnownUrls(row.job_id, safeUrl, safeApplyUrl);
    const extraUrls = extractRecordedApplicationUrls({
      outcomeJson: row.outcome_json,
    });
    const facts = getFacts(name);
    if (parsed.outcome === "submitted") {
      const existing = sendByJobId.get(row.job_id);
      if (existing) {
        const mergedUrls = mergeRecordedUrls(
          existing.recordedUrls,
          extraUrls,
          known,
        );
        if (mergedUrls) existing.recordedUrls = mergedUrls;
        if (parsed.summaries.length) {
          existing.evidence = uniqueFitStrings([
            ...(existing.evidence ?? []),
            ...parsed.summaries,
          ]);
        }
      } else {
        const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
        const entry = {
          company: row.company,
          title: row.title,
          ...(safeUrl ? { url: safeUrl } : {}),
          applyUrl: safeApplyUrl,
          ...(recordedUrls ? { recordedUrls } : {}),
          submittedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? null,
          ...(parsed.summaries.length ? { evidence: parsed.summaries } : {}),
        };
        facts.priorSends.push(entry);
        sendByJobId.set(row.job_id, entry);
      }
      continue;
    }
    const ledgerDedupKey = parsed.idempotencyKey
      ? `${row.job_id}|${parsed.outcome}|idem:${parsed.idempotencyKey}`
      : parsed.preflightId
        ? `${row.job_id}|${parsed.outcome}|pf:${parsed.preflightId}`
        : null;
    if (ledgerDedupKey) {
      if (seenLedgerOutcomes.has(ledgerDedupKey)) continue;
      seenLedgerOutcomes.add(ledgerDedupKey);
    }
    const existingEntry = isRepresentedLedgerKey(row.job_id, parsed)
      ? (outcomeByJobId.get(row.job_id) ?? stopByJobId.get(row.job_id))
      : undefined;
    if (existingEntry) {
      const mergedUrls = mergeRecordedUrls(
        existingEntry.recordedUrls,
        extraUrls,
        known,
      );
      if (mergedUrls) existingEntry.recordedUrls = mergedUrls;
      if (parsed.summaries.length) {
        existingEntry.evidence = uniqueFitStrings([
          ...(existingEntry.evidence ?? []),
          ...parsed.summaries,
        ]);
      }
    } else {
      const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
      const entry: MutableFitHistory["recordedOutcomes"][number] = {
        company: row.company,
        title: row.title,
        ...(safeUrl ? { url: safeUrl } : {}),
        applyUrl: safeApplyUrl,
        ...(recordedUrls ? { recordedUrls } : {}),
        state:
          parsed.outcome === "outcome_uncertain" ? "uncertain" : parsed.outcome,
        outcome: parsed.outcome,
        updatedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? toIso(Date.now()),
        ...(parsed.attemptedAt ? { attemptedAt: parsed.attemptedAt } : {}),
        ...(parsed.summaries.length ? { evidence: parsed.summaries } : {}),
      };
      facts.recordedOutcomes.push(entry);
    }
  }
}
