import type { ActiveFeedEvidence } from "@nestor/contracts";
import { normalizeUrl } from "./found-jobs";
import type { Statements } from "./statements";

export interface RecordActiveFeedReadInput {
  sourceId: string;
  liveUrls: ReadonlySet<string> | readonly string[];
  observedAt?: number;
}

export interface RecordActiveFeedReadResult {
  seenJobIds: number[];
  absentJobIds: number[];
  /** Jobs whose `absentFromLatestCompleteRead` status changed on this read. */
  changedJobIds: number[];
}

/**
 * Records factual sighting evidence from a complete active-only ATS feed read.
 * Present jobs advance their sighting `seen_at` and record `absentFromLatestCompleteRead: false`.
 * Previously sighted jobs absent from the latest complete read keep their prior
 * `lastSeenAt` and record `absentFromLatestCompleteRead: true` as evidence for
 * the fit/vetting models — NEVER auto-closing or hiding jobs in code (ADR 0079).
 */
export function recordActiveFeedRead(
  sql: Statements,
  input: RecordActiveFeedReadInput,
): RecordActiveFeedReadResult {
  const now = input.observedAt ?? Date.now();
  const observedAtIso = new Date(now).toISOString();
  const normalizedLive = new Set<string>();
  for (const raw of input.liveUrls) {
    const norm = normalizeUrl(raw);
    if (norm) normalizedLive.add(norm);
  }

  const rows = sql(
    `SELECT s.job_id, s.url, s.source_label, s.seen_at, d.facts_json
     FROM job_sightings s
     JOIN job_details d ON d.job_id = s.job_id
     WHERE s.source_id = ?
     ORDER BY s.job_id`,
  ).all(input.sourceId) as {
    job_id: number;
    url: string;
    source_label: string;
    seen_at: number;
    facts_json: string;
  }[];

  if (!rows.length) return { seenJobIds: [], absentJobIds: [], changedJobIds: [] };

  const byJob = new Map<
    number,
    {
      urls: string[];
      sourceLabel: string;
      maxSeenAt: number;
      factsJson: string;
    }
  >();
  for (const row of rows) {
    const entry = byJob.get(row.job_id);
    if (entry) {
      entry.urls.push(row.url);
      if (row.seen_at > entry.maxSeenAt) entry.maxSeenAt = row.seen_at;
    } else {
      byJob.set(row.job_id, {
        urls: [row.url],
        sourceLabel: row.source_label,
        maxSeenAt: row.seen_at,
        factsJson: row.facts_json,
      });
    }
  }

  const jobKeysStmt = sql(
    `SELECT key FROM job_keys
     WHERE job_id = ?
       AND ((key >= 'url:' AND key < 'url;') OR (key >= 'alias:' AND key < 'alias;'))`,
  );
  const touchSighting = sql(
    "UPDATE job_sightings SET seen_at = max(seen_at, ?) WHERE job_id = ? AND source_id = ?",
  );
  const touchJob = sql("UPDATE jobs SET seen_at = max(seen_at, ?) WHERE id = ?");
  const updateFacts = sql(
    "UPDATE job_details SET facts_json = json_set(facts_json, '$.activeFeedEvidence', json(?)) WHERE job_id = ?",
  );

  const seenJobIds: number[] = [];
  const absentJobIds: number[] = [];
  const changedJobIds: number[] = [];

  for (const [jobId, info] of byJob) {
    let present = info.urls.some((url) => normalizedLive.has(normalizeUrl(url)));
    if (!present) {
      const keys = jobKeysStmt.all(jobId) as { key: string }[];
      for (const { key } of keys) {
        const value = key.startsWith("alias:")
          ? key.slice("alias:".length)
          : key.slice("url:".length);
        if (normalizedLive.has(value)) {
          present = true;
          break;
        }
      }
    }

    let existingEvidence: ActiveFeedEvidence | undefined;
    try {
      const parsed: unknown = JSON.parse(info.factsJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const candidate = (parsed as Record<string, unknown>).activeFeedEvidence;
        if (candidate && typeof candidate === "object") {
          existingEvidence = candidate as ActiveFeedEvidence;
        }
      }
    } catch {
      existingEvidence = undefined;
    }

    const nextEvidence: ActiveFeedEvidence = present
      ? {
          sourceId: input.sourceId,
          sourceLabel: info.sourceLabel,
          lastSeenAt: observedAtIso,
          lastCompleteReadAt: observedAtIso,
          absentFromLatestCompleteRead: false,
        }
      : {
          sourceId: input.sourceId,
          sourceLabel: info.sourceLabel,
          lastSeenAt:
            existingEvidence?.sourceId === input.sourceId &&
            existingEvidence.lastSeenAt
              ? existingEvidence.lastSeenAt
              : new Date(info.maxSeenAt).toISOString(),
          lastCompleteReadAt: observedAtIso,
          absentFromLatestCompleteRead: true,
        };

    if (present) {
      touchSighting.run(now, jobId, input.sourceId);
      touchJob.run(now, jobId);
      seenJobIds.push(jobId);
    } else {
      absentJobIds.push(jobId);
    }

    const previouslyAbsent =
      existingEvidence?.sourceId === input.sourceId
        ? Boolean(existingEvidence.absentFromLatestCompleteRead)
        : false;
    if (previouslyAbsent !== nextEvidence.absentFromLatestCompleteRead) {
      changedJobIds.push(jobId);
    }

    if (JSON.stringify(existingEvidence) !== JSON.stringify(nextEvidence)) {
      updateFacts.run(JSON.stringify(nextEvidence), jobId);
    }
  }

  return { seenJobIds, absentJobIds, changedJobIds };
}
