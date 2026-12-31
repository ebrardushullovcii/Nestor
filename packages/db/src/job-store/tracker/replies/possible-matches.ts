import { forgetPossibleMatches } from "./finding-events";
import type {
  ReplyCheckAmbiguous,
  ReplyCheckOutcome,
  ReplyCheckUpdateSummary,
  TrackerEventAtPrecision,
} from "@nestor/contracts";
import type { createRowUndo } from "../../shared/row-undo";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { replyEventTime, parseTimestamp } from "./reply-times";
import {
  computeReplyFingerprint,
  processedReplyRecord,
} from "./reply-fingerprints";
import {
  type ApplyReplyFindingsResult,
  type ReplyStoreDeps,
  applyReplyFindings,
} from "./apply-findings";

const ASSIGNED_TITLE: Record<ReplyCheckOutcome, string> = {
  replied: "Employer reply",
  assessment: "Assessment invitation",
  assessment_completed: "Assessment completed",
  interview: "Interview invitation",
  interview_rescheduled: "Interview rescheduled",
  offer: "Offer received",
  rejected: "Application rejected",
};

type StoredAmbiguousRow = {
  id: number;
  recorded_at: number;
  outcome: ReplyCheckOutcome | null;
  title: string | null;
  summary: string | null;
  at: number | null;
  at_precision: TrackerEventAtPrecision | null;
  at_day: string | null;
  due_at: number | null;
  place: string | null;
  keep_current_status: number;
};

/**
 * Keeps replies a check could not attribute to one role until the person
 * assigns or dismisses them. A reply already recorded, assigned or dismissed
 * for any of its roles is not kept again, and one already waiting is kept
 * once. Returns the reported replies that still await a role.
 */
export function recordAmbiguousReplies(
  store: JobStore,
  input: {
    items: readonly ReplyCheckAmbiguous[];
    timeZone?: string;
    now?: number;
  },
): ReplyCheckAmbiguous[] {
  const { sql } = store;
  const now = input.now ?? Date.now();
  return store.transaction(() => {
    const waiting: ReplyCheckAmbiguous[] = [];
    const groups = () => {
      const rows = sql(
        `SELECT a.id, a.outcome, c.job_id, c.fingerprint
         FROM tracker_reply_ambiguous a
         JOIN tracker_reply_candidates c ON c.message_index = a.id`,
      ).all() as {
        id: number;
        outcome: string | null;
        job_id: number;
        fingerprint: string | null;
      }[];
      const byId = new Map<
        number,
        { known: boolean; jobIds: number[]; fingerprints: string[] }
      >();
      for (const row of rows) {
        const group = byId.get(row.id) ?? {
          known: row.outcome !== null,
          jobIds: [],
          fingerprints: [],
        };
        group.jobIds.push(row.job_id);
        if (row.fingerprint) group.fingerprints.push(row.fingerprint);
        byId.set(row.id, group);
      }
      return byId;
    };
    const roleKey = (ids: readonly number[]) =>
      [...ids].sort((a, b) => a - b).join(",");
    for (const item of input.items) {
      const jobIds = [...new Set(item.candidateJobIds)].filter((jobId) =>
        sql("SELECT 1 FROM tracker WHERE job_id = ?").get(jobId),
      );
      if (!jobIds.length) continue;
      const pending = groups();
      const key = roleKey(jobIds);
      const facts =
        item.outcome && item.messageRef
          ? { outcome: item.outcome, messageRef: item.messageRef }
          : null;
      if (!facts) {
        // Without what it reported, the same roles name the same reply.
        if (
          [...pending.values()].some(
            (group) => !group.known && roleKey(group.jobIds) === key,
          )
        ) {
          waiting.push(item);
          continue;
        }
      } else {
        const lookups = jobIds.map((jobId) => ({
          jobId,
          outcome: facts.outcome,
          receivedAt: item.receivedAt ?? null,
          dueAt: item.dueAt ?? null,
          messageRef: facts.messageRef,
        }));
        if (
          lookups.some((lookup) =>
            processedReplyRecord(store, lookup, input.timeZone, "mailbox"),
          )
        ) {
          continue;
        }
        const fingerprints = lookups.map((lookup) =>
          computeReplyFingerprint(lookup, input.timeZone),
        );
        if (
          [...pending.values()].some((group) =>
            group.fingerprints.some((fingerprint) =>
              fingerprints.includes(fingerprint),
            ),
          )
        ) {
          waiting.push(item);
          continue;
        }
        // A reply kept before its content was stored is this one, now known.
        forgetPossibleMatches(
          store,
          [...pending]
            .filter(
              ([, group]) => !group.known && roleKey(group.jobIds) === key,
            )
            .map(([id]) => id),
        );
        const arrival = replyEventTime(
          { receivedAt: item.receivedAt ?? null, messageRef: facts.messageRef },
          input.timeZone,
          now,
        );
        const id = Number(
          sql(
            `INSERT INTO tracker_reply_ambiguous
             (recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            now,
            facts.outcome,
            item.title ?? null,
            item.summary ?? null,
            arrival.at,
            arrival.precision,
            arrival.day,
            parseTimestamp(item.dueAt),
            item.place ?? null,
            item.keepCurrentStatus ? 1 : 0,
          ).lastInsertRowid,
        );
        const insert = sql(
          "INSERT INTO tracker_reply_candidates (message_index, job_id, fingerprint) VALUES (?, ?, ?)",
        );
        jobIds.forEach((jobId, index) =>
          insert.run(id, jobId, fingerprints[index]!),
        );
        waiting.push(item);
        continue;
      }
      const id = Number(
        sql("INSERT INTO tracker_reply_ambiguous (recorded_at) VALUES (?)").run(
          now,
        ).lastInsertRowid,
      );
      const insert = sql(
        "INSERT INTO tracker_reply_candidates (message_index, job_id) VALUES (?, ?)",
      );
      for (const jobId of jobIds) insert.run(id, jobId);
      waiting.push(item);
    }
    sql(
      "DELETE FROM tracker_reply_ambiguous WHERE id NOT IN (SELECT message_index FROM tracker_reply_candidates)",
    ).run();
    return waiting;
  });
}

/**
 * Settles one unattributed reply. With a jobId, records it on that role like
 * any reply update (with Undo); with null, dismisses it. Either way every
 * candidate role's fingerprint is kept, so later checks never list it again.
 */
export function resolvePossibleMatch(
  store: JobStore,
  undo: ReturnType<typeof createRowUndo>,
  deps: ReplyStoreDeps,
  input: {
    id: number;
    jobId: number | null;
    now?: number;
    keepCurrentStatus?: boolean;
  },
): {
  resolved: boolean;
  update: ReplyCheckUpdateSummary | null;
  undoId: number | null;
  undoCount: number;
} {
  const { sql } = store;
  const now = input.now ?? Date.now();
  return store.transaction(() => {
    const item = sql("SELECT * FROM tracker_reply_ambiguous WHERE id = ?").get(
      input.id,
    ) as StoredAmbiguousRow | undefined;
    const candidates = sql(
      "SELECT job_id, fingerprint FROM tracker_reply_candidates WHERE message_index = ?",
    ).all(input.id) as { job_id: number; fingerprint: string | null }[];
    if (!item || !candidates.length) {
      return { resolved: false, update: null, undoId: null, undoCount: 0 };
    }
    let applied: ApplyReplyFindingsResult | null = null;
    if (input.jobId !== null) {
      const chosen = candidates.find(
        (candidate) => candidate.job_id === input.jobId,
      );
      if (!chosen) {
        throw new Error(
          "That role isn't one of this reply's possible matches.",
        );
      }
      if (!item.outcome || !chosen.fingerprint) {
        throw new Error(
          "Nestor didn't keep what this older reply said. Dismiss it, then log the reply on the right application.",
        );
      }
      const keepCurrentStatus =
        input.keepCurrentStatus ?? item.keep_current_status === 1;
      applied = applyReplyFindings(store, undo, deps, {
        now,
        findings: [
          {
            jobId: input.jobId,
            outcome: item.outcome,
            title: item.title ?? ASSIGNED_TITLE[item.outcome],
            summary: item.summary,
            receivedAt: null,
            dueAt: item.due_at === null ? null : toIso(item.due_at),
            place: item.place,
            rescheduleEventId: null,
            cancelEventIds: [],
            ...(keepCurrentStatus ? { keepCurrentStatus: true } : {}),
            assigned: {
              fingerprint: chosen.fingerprint,
              arrival:
                item.at === null
                  ? { at: now, precision: "unknown", day: null }
                  : {
                      at: item.at,
                      precision: item.at_precision,
                      day: item.at_day,
                    },
            },
          },
        ],
      });
      if (applied.undoId !== null) {
        sql(
          `INSERT INTO tracker_reply_assigned_undo (
             undo_id, ambiguous_id, recorded_at, outcome, title, summary,
             at, at_precision, at_day, due_at, place, keep_current_status, candidates_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          applied.undoId,
          item.id,
          item.recorded_at,
          item.outcome,
          item.title,
          item.summary,
          item.at,
          item.at_precision,
          item.at_day,
          item.due_at,
          item.place,
          item.keep_current_status ?? 0,
          JSON.stringify(
            candidates.map((candidate) => ({
              jobId: candidate.job_id,
              fingerprint: candidate.fingerprint,
            })),
          ),
        );
      }
    }
    // The person settled it, so the other roles must not receive it later.
    const dismiss = sql(
      `INSERT OR IGNORE INTO tracker_reply_dedupe (fingerprint, job_id, event_id, kind, recorded_at)
       VALUES (?, ?, NULL, 'dismissed', ?)`,
    );
    for (const candidate of candidates) {
      if (candidate.fingerprint && candidate.job_id !== input.jobId) {
        dismiss.run(candidate.fingerprint, candidate.job_id, now);
      }
    }
    forgetPossibleMatches(store, [input.id]);
    if (!applied?.updates.length)
      deps.changed(candidates.map((candidate) => candidate.job_id));
    return {
      resolved: true,
      update: applied?.updates[0] ?? null,
      undoId: applied?.undoId ?? null,
      undoCount: applied?.undoCount ?? 0,
    };
  });
}
