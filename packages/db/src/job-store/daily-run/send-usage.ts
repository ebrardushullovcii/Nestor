import {
  NO_DAILY_RUN_HELD_SLOTS,
  type DailyRunHeldSlots,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import {
  effectiveLedgerOutcomes,
  parseCanonicalJobId,
} from "../sends/ledger/effective-ledger-outcomes";

const HELD_RANK: Record<keyof DailyRunHeldSlots, number> = {
  uncertain: 3,
  sending: 2,
  review: 1,
  filling: 0,
};

/** How much of the day's sends are used, with the sends nobody confirmed yet. */
export function createDailySendUsage(store: JobStore) {
  const { sql } = store;

  const hasAppUncertainSend = (jobId: number): boolean =>
    Boolean(
      sql(
        `SELECT 1 FROM applications
         WHERE job_id = ?
           AND (
             state = 'uncertain'
             OR (
               submitted_at IS NULL
               AND submission_outcome_json IS NOT NULL
               AND json_valid(submission_outcome_json)
               AND json_extract(submission_outcome_json, '$.outcome') = 'outcome_uncertain'
             )
           )
         LIMIT 1`,
      ).get(jobId),
    );

  // State broadcasts and both wave checks share the same effective receipts.
  // The posting index tracks ledger writes, rollbacks and other connections.
  let ledger:
    | {
        version: string;
        unsettled: Set<string>;
        sentOrUnsettled: Set<string>;
        confirmedAt: Map<number, number>;
        /** When each unsettled send was attempted or armed. */
        unsettledAt: Map<number, number>;
        /** Jobs whose effective receipt is uncertain, not only armed. */
        uncertainIds: Set<number>;
      }
    | undefined;

  const readLedger = () => {
    const { version } = sql(
      `SELECT revision || ':' || data_version AS version
       FROM temp.sent_posting_revision, pragma_data_version`,
    ).get() as { version: string };
    if (ledger?.version === version) return ledger;
    const unsettled = new Set<string>();
    const sentOrUnsettled = new Set<string>();
    const confirmedAt = new Map<number, number>();
    const unsettledAt = new Map<number, number>();
    const uncertainIds = new Set<number>();
    const noteUnsettled = (jobId: string, iso: unknown) => {
      unsettled.add(jobId);
      const id = parseCanonicalJobId(jobId);
      const at = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
      if (id !== null && Number.isFinite(at))
        unsettledAt.set(id, Math.max(at, unsettledAt.get(id) ?? -Infinity));
      return id;
    };
    for (const entry of effectiveLedgerOutcomes(store.sql)) {
      if (entry.outcome === "outcome_uncertain") {
        const receipt = JSON.parse(entry.value) as { attemptedAt?: unknown };
        const id = noteUnsettled(entry.jobId, receipt.attemptedAt);
        if (id !== null) uncertainIds.add(id);
      }
      if (entry.outcome !== "submitted") continue;
      // An undated legacy receipt still excludes this posting from intake.
      sentOrUnsettled.add(entry.jobId);
      const id = parseCanonicalJobId(entry.jobId);
      if (id === null) continue;
      const receipt = JSON.parse(entry.value) as {
        verifiedAt?: string | null;
        attemptedAt?: string;
      };
      const at =
        entry.confirmedAtMs ??
        Date.parse(receipt.verifiedAt ?? receipt.attemptedAt ?? "");
      if (at > (confirmedAt.get(id) ?? -Infinity)) confirmedAt.set(id, at);
    }
    for (const row of sql(
      `SELECT json_extract(value, '$.jobId') AS jobId,
              COALESCE(json_extract(value, '$.armedAt'), json_extract(value, '$.createdAt')) AS at
       FROM send_keys
       WHERE json_valid(value) AND json_extract(value, '$.status') = 'armed'`,
    ).all() as { jobId: string; at: unknown }[]) {
      noteUnsettled(row.jobId, row.at);
    }
    for (const id of unsettled) sentOrUnsettled.add(id);
    ledger = {
      version,
      unsettled,
      sentOrUnsettled,
      confirmedAt,
      unsettledAt,
      uncertainIds,
    };
    return ledger;
  };

  // A confirmed receipt may precede its application projection. Count each
  // job once, including while that projection still says it is in flight.
  // Sends count on the day they were made, not the day they were confirmed.
  // A send in progress, or one attempted today whose outcome is still
  // uncertain, may already have reached the employer, so it holds a slot.
  // A fill-only form any Daily run started today is filling or waiting for
  // the person, so it holds a slot across runs and restarts. Manual forms and
  // forms from an earlier day's run hold none until they are actually sent.
  // Each held job is reported once, under its most send-like kind.
  const classifySendUsage = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ) => {
    const { confirmedAt, unsettledAt, uncertainIds } = readLedger();
    const confirmed = new Set<number>();
    for (const [id, at] of confirmedAt) {
      if (at >= dayStart) confirmed.add(id);
    }
    const inFlight = new Map<number, keyof DailyRunHeldSlots>();
    const hold = (id: number, kind: keyof DailyRunHeldSlots) => {
      const prev = inFlight.get(id);
      if (prev === undefined || HELD_RANK[kind] > HELD_RANK[prev])
        inFlight.set(id, kind);
    };
    for (const [id, at] of unsettledAt) {
      if (at >= dayStart)
        hold(id, uncertainIds.has(id) ? "uncertain" : "sending");
    }
    // The application projection can show an uncertain send before or
    // without its ledger receipt.
    for (const row of sql(
      `SELECT job_id, json_extract(submission_outcome_json, '$.attemptedAt') AS at
       FROM applications
       WHERE submitted_at IS NULL
         AND submission_outcome_json IS NOT NULL AND json_valid(submission_outcome_json)
         AND json_extract(submission_outcome_json, '$.outcome') = 'outcome_uncertain'`,
    ).all() as { job_id: number; at: unknown }[]) {
      if (typeof row.at === "string" && Date.parse(row.at) >= dayStart)
        hold(row.job_id, "uncertain");
    }
    for (const row of sql(
      `SELECT a.job_id, a.state FROM applications a
       WHERE (a.state = 'submitted' AND a.submitted_at >= ?)
          OR a.state = 'submitting'
          OR (a.mode = 'autonomous_submit' AND a.state IN ('queued', 'running'))
          OR (a.state = 'ready' AND a.job_id IN (SELECT value FROM json_each(?)))
          OR (a.mode <> 'autonomous_submit'
              AND a.state IN ('queued', 'running', 'ready')
              AND a.posting_closed = 0 AND a.disposition IS NULL
              AND EXISTS (
                SELECT 1 FROM daily_run_applications d
                JOIN daily_run_cycles c ON c.id = d.cycle_id
                WHERE d.application_id = a.id AND c.started_at >= ?))`,
    ).all(dayStart, JSON.stringify(includePrepared), dayStart) as {
      job_id: number;
      state: string;
    }[]) {
      if (row.state === "submitted") confirmed.add(row.job_id);
      else
        hold(
          row.job_id,
          row.state === "submitting"
            ? "sending"
            : row.state === "ready"
              ? "review"
              : "filling",
        );
    }
    for (const id of confirmed) inFlight.delete(id);
    return { confirmed, inFlight };
  };

  const sendUsageSince = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ) => {
    const { confirmed, inFlight } = classifySendUsage(
      dayStart,
      includePrepared,
    );
    return { confirmed: confirmed.size, inFlight: inFlight.size };
  };

  /** The same usage as sendUsageSince, with held slots broken down by kind. */
  const dailySendUsage = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ): { sent: number; held: DailyRunHeldSlots } => {
    const { confirmed, inFlight } = classifySendUsage(
      dayStart,
      includePrepared,
    );
    const held = { ...NO_DAILY_RUN_HELD_SLOTS };
    for (const kind of inFlight.values()) held[kind] += 1;
    return { sent: confirmed.size, held };
  };

  return {
    readLedger,
    sendUsageSince,
    dailySendUsage,

    /** Confirmed sends recorded since the given local-day start (ADR 0079 #6). */
    countConfirmedSendsSince(startOfLocalDayMs: number): number {
      return sendUsageSince(startOfLocalDayMs).confirmed;
    },

    /**
     * Returns true when this job has an unsettled `outcome_uncertain` send
     * in either `applications` or the durable send ledger (`send_outcomes`/`send_keys`).
     * Hard invariant: never auto-requeue or replay uncertain sends.
     */
    hasUnsettledUncertainSend(jobId: number): boolean {
      if (hasAppUncertainSend(jobId)) return true;
      return readLedger().unsettled.has(String(jobId));
    },
  };
}
