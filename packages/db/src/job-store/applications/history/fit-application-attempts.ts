import type { MutableFitHistory } from "./fit-company-history-context";
import { normalizeEmployerKey } from "@nestor/contracts";
import { applicationHistoryUrls } from "./application-history";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/dates";
import { compactFitEvidenceText } from "./fit-evidence";
import { mergeRecordedUrls } from "../../sends/ledger/posting-outcome-evidence";
import {
  type FitCompanyHistoryContext,
  parseFitOutcomeJson,
} from "./fit-company-history-context";

export function readFitApplicationAttempts(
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
    | "markRepresentedLedgerKey"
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
    markRepresentedLedgerKey,
    registerKnownUrls,
    settledIdempotencyKeys,
    settledPreflightIds,
  } = context;
  const historyUrls = applicationHistoryUrls(store);
  const rows = store
    .sql(
      `SELECT a.id, a.job_id, j.company, j.title, j.url, j.apply_url,
              a.state, a.disposition, a.posting_closed, a.submitted_at, a.updated_at,
              a.error, a.submission_outcome_json,
              COALESCE(h.revision, 0) AS journal_revision
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN temp.history_journals h ON h.id = a.id
       WHERE a.state IN ('submitted', 'stopped', 'failed', 'uncertain', 'needs_you')
          OR a.submitted_at IS NOT NULL
          OR a.disposition IS NOT NULL
          OR a.posting_closed = 1
          OR a.submission_outcome_json IS NOT NULL
       ORDER BY a.updated_at DESC, a.id DESC`,
    )
    .all() as {
    id: number;
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    state: string;
    disposition: string | null;
    posting_closed: number;
    submitted_at: number | null;
    updated_at: number;
    error: string | null;
    submission_outcome_json: string | null;
    journal_revision: number;
  }[];

  const matchingRows: Array<{ row: (typeof rows)[number]; name: string }> = [];
  for (const row of rows) {
    const name = normalizeEmployerKey(row.company);
    if (!matchesCompany(name)) continue;
    matchingRows.push({ row, name });
  }
  if (matchingRows.length > 0) {
    historyUrls.prefetch(matchingRows.map((entry) => entry.row));
  }

  for (const { row, name } of matchingRows) {
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = registerKnownUrls(row.job_id, safeUrl, safeApplyUrl);
    const parsedOutcome = parseFitOutcomeJson(row.submission_outcome_json);
    if (parsedOutcome && parsedOutcome.outcome !== "outcome_uncertain") {
      if (parsedOutcome.idempotencyKey) {
        settledIdempotencyKeys.add(parsedOutcome.idempotencyKey);
      } else if (parsedOutcome.preflightId) {
        settledPreflightIds.add(parsedOutcome.preflightId);
      }
    }
    const recordedUrls = mergeRecordedUrls(undefined, historyUrls(row), known);
    const reason = row.error?.trim() ? compactFitEvidenceText(row.error) : null;
    const sent =
      row.state === "submitted" ||
      row.submitted_at !== null ||
      parsedOutcome?.outcome === "submitted";
    const hasStopReason =
      !sent && row.state === "stopped" && row.posting_closed === 0 && !!reason;
    const hasRecordedOutcome =
      !sent &&
      !hasStopReason &&
      (row.posting_closed === 1 ||
        row.state === "failed" ||
        row.state === "uncertain" ||
        row.disposition !== null ||
        (row.state === "needs_you" && !!reason) ||
        parsedOutcome !== null);
    if (!sent && !hasStopReason && !hasRecordedOutcome) continue;

    const facts = getFacts(name);
    const posting = {
      company: row.company,
      title: row.title,
      ...(safeUrl ? { url: safeUrl } : {}),
      applyUrl: safeApplyUrl,
      ...(recordedUrls ? { recordedUrls } : {}),
    };
    if (sent) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry = {
        ...posting,
        submittedAt:
          row.submitted_at !== null
            ? toIso(row.submitted_at)
            : (parsedOutcome?.verifiedAt ?? parsedOutcome?.attemptedAt ?? null),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.priorSends.push(entry);
      if (!sendByJobId.has(row.job_id)) sendByJobId.set(row.job_id, entry);
    } else if (hasStopReason && reason) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry = {
        ...posting,
        updatedAt: toIso(row.updated_at),
        reason,
        ...(row.disposition ? { disposition: row.disposition } : {}),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.priorStops.push(entry);
      if (!stopByJobId.has(row.job_id)) stopByJobId.set(row.job_id, entry);
    } else if (hasRecordedOutcome) {
      markRepresentedLedgerKey(row.job_id, parsedOutcome);
      const entry: MutableFitHistory["recordedOutcomes"][number] = {
        ...posting,
        state:
          row.posting_closed === 1 ? "closed" : (row.disposition ?? row.state),
        ...(row.disposition ? { disposition: row.disposition } : {}),
        ...(row.posting_closed === 1 ? { postingClosed: true } : {}),
        updatedAt: toIso(row.updated_at),
        ...(reason ? { reason } : {}),
        ...(parsedOutcome?.summaries.length
          ? { evidence: parsedOutcome.summaries }
          : {}),
      };
      facts.recordedOutcomes.push(entry);
      if (!outcomeByJobId.has(row.job_id))
        outcomeByJobId.set(row.job_id, entry);
    }
  }
}
