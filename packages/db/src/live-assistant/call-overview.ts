import type { LiveCallNeed, LiveOverview } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import { toSession } from "./rows";

/** Older calls are history, not something still to do. */
const RECENT_DAYS = 14;
const SHOWN = 5;

/** Counts only: opening the landing page never reads a transcript. */
export function callOverview(database: DatabaseSync, select: string) {
  const month = database.prepare(`SELECT
    count(*) FILTER (WHERE job IS NOT NULL OR coalesce(interview,'general') <> 'general') interviews,
    coalesce(sum((julianday(ended_at)-julianday(started_at))*1440),0) minutes,
    (SELECT count(*) FROM turns t JOIN sessions c ON c.id=t.session_id
      WHERE t.status='done' AND c.started_at >= $since) answers
    FROM sessions WHERE ended_at IS NOT NULL AND started_at >= $since`);
  // One need per call, in the order they are dealt with.
  const attention = database.prepare(`SELECT * FROM (
    SELECT recent.*, CASE
      WHEN NOT EXISTS (SELECT 1 FROM summaries m
        WHERE m.session_id=recent.id AND length(trim(m.body))>0)
        THEN CASE recent.status WHEN 'interrupted' THEN 'cut-off' ELSE 'summary' END
      WHEN (recent.job IS NOT NULL OR coalesce(recent.interview,'general') <> 'general')
        AND NOT EXISTS (SELECT 1 FROM follow_ups f
          WHERE f.session_id=recent.id AND length(trim(f.body))>0)
        THEN 'follow-up' END need
    FROM (${select} WHERE s.ended_at IS NOT NULL AND s.started_at >= $since) recent
    WHERE recent.line_count > 0
  ) WHERE need IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT ${SHOWN}`);
  return (monthStart: string, now: number): LiveOverview => {
    const counts = month.get({ $since: monthStart });
    const since = new Date(now - RECENT_DAYS * 86_400_000).toISOString();
    return {
      month: {
        interviews: Number(counts?.interviews ?? 0),
        minutes: Math.round(Number(counts?.minutes ?? 0)),
        answers: Number(counts?.answers ?? 0),
      },
      attention: attention.all({ $since: since }).map((row) => ({
        call: toSession(row),
        need: String(row.need) as LiveCallNeed,
      })),
    };
  };
}
