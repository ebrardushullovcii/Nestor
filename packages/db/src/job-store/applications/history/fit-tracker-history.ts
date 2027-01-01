import { normalizeEmployerKey } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/dates";
import { sanitizeTrackerEventForFit } from "./fit-evidence";
import { uniqueFitStrings } from "../../sends/ledger/posting-outcome-evidence";
import { type FitCompanyHistoryContext } from "./fit-company-history-context";

export function readFitTrackerHistory(
  store: JobStore,
  context: Pick<
    FitCompanyHistoryContext,
    | "matchesCompany"
    | "getFacts"
    | "safePostingUrl"
    | "safeApplyPostingUrl"
    | "sendByJobId"
  >,
) {
  const {
    matchesCompany,
    getFacts,
    safePostingUrl,
    safeApplyPostingUrl,
    sendByJobId,
  } = context;
  // Include recorded tracker outcomes (e.g. applied without an application row,
  // rejected, interview, offer, withdrawn, replied, assessment, or dated employer events).
  const trackerRows = store
    .sql(
      `SELECT t.job_id, j.company, j.title, j.url, j.apply_url,
              t.status, t.status_at, t.applied_at
       FROM tracker t
       JOIN jobs j ON j.id = t.job_id
       WHERE t.status IN ('applied', 'interview', 'interviewing', 'offer', 'rejected', 'withdrawn', 'replied', 'assessment', 'no_reply')
          OR EXISTS (SELECT 1 FROM tracker_events e WHERE e.job_id = t.job_id)
       ORDER BY t.status_at DESC, t.job_id DESC`,
    )
    .all() as {
    job_id: number;
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    status: string;
    status_at: number;
    applied_at: number | null;
  }[];

  const matchingTrackerRows = trackerRows.filter((row) =>
    matchesCompany(normalizeEmployerKey(row.company)),
  );
  const trackerEventsByJobId = new Map<
    number,
    Array<{ kind: string; title: string; body: string | null }>
  >();
  if (matchingTrackerRows.length > 0) {
    const trackerJobIds = [
      ...new Set(matchingTrackerRows.map((row) => row.job_id)),
    ];
    const allTrackerEvents = store
      .sql(
        `SELECT job_id, kind, title, body
         FROM tracker_events
         WHERE job_id IN (SELECT value FROM json_each(?))
         ORDER BY at DESC, id DESC`,
      )
      .all(JSON.stringify(trackerJobIds)) as {
      job_id: number;
      kind: string;
      title: string;
      body: string | null;
    }[];
    for (const ev of allTrackerEvents) {
      const list = trackerEventsByJobId.get(ev.job_id);
      if (list) list.push(ev);
      else trackerEventsByJobId.set(ev.job_id, [ev]);
    }
  }

  for (const row of matchingTrackerRows) {
    const name = normalizeEmployerKey(row.company);
    const events = (trackerEventsByJobId.get(row.job_id) ?? [])
      .map(sanitizeTrackerEventForFit)
      .filter(Boolean);
    const facts = getFacts(name);
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    if (row.status === "applied") {
      if (!sendByJobId.has(row.job_id)) {
        const entry = {
          company: row.company,
          title: row.title,
          ...(safeUrl ? { url: safeUrl } : {}),
          applyUrl: safeApplyUrl,
          submittedAt: row.applied_at === null ? null : toIso(row.applied_at),
          ...(events.length ? { evidence: uniqueFitStrings(events) } : {}),
        };
        facts.priorSends.push(entry);
        sendByJobId.set(row.job_id, entry);
      } else if (events.length) {
        const existing = sendByJobId.get(row.job_id)!;
        existing.evidence = uniqueFitStrings([
          ...(existing.evidence ?? []),
          ...events,
        ]);
      }
      continue;
    }
    if (
      row.status === "rejected" ||
      row.status === "interview" ||
      row.status === "interviewing" ||
      row.status === "offer" ||
      row.status === "withdrawn" ||
      row.status === "replied" ||
      row.status === "assessment" ||
      row.status === "no_reply" ||
      events.length > 0
    ) {
      facts.recordedOutcomes.push({
        company: row.company,
        title: row.title,
        ...(safeUrl ? { url: safeUrl } : {}),
        applyUrl: safeApplyUrl,
        state: `tracker:${row.status}`,
        updatedAt: toIso(row.status_at),
        ...(row.applied_at !== null
          ? { submittedAt: toIso(row.applied_at) }
          : {}),
        ...(events.length ? { evidence: uniqueFitStrings(events) } : {}),
      });
    }
  }
}
