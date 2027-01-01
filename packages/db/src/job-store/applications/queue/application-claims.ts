import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type ApplicationRow,
} from "@nestor/contracts";
import {
  ensureFactsSnapshot,
  NOT_ELIGIBILITY_CONFLICT_CONFIRM,
} from "../../needs-you/answers/saved/answer-facts-snapshot";
import {
  HAS_OPEN_ACCESS_HANDOFF,
  HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM,
  HAS_PENDING_PERSONAL_WORK,
} from "../../needs-you/answers/reuse/answer-recheck";
import { HAS_APPLY_READY_RESUME } from "../../resumes/resumes";
import {
  type FactsRecheck,
  type ClaimableApplication,
  CLAIMABLE_APPLICATION,
  claimParameters,
  loadClaimableWorkCache,
  sortedUniqueNumericIds,
} from "./claimable-work";
import type { ApplicationContext } from "../preparation/application-context";
export function applicationClaims(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    hasClaimableWork(
      rejectedIds: ReadonlySet<number>,
      factsRecheck: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): boolean {
      const cache = loadClaimableWorkCache(store);
      const skipIds = sortedUniqueNumericIds(
        factsRecheck.activeIds,
        deferredIds,
      );
      const rejectedList =
        rejectedIds.size === 0 ? [] : sortedUniqueNumericIds(rejectedIds);
      const filterKey =
        skipIds.length === 0 && rejectedList.length === 0
          ? "|"
          : `${skipIds.join(",")}|${rejectedList.join(",")}`;
      let status = cache.claimableByFilter.get(filterKey);
      if (!status) {
        const skipJson = skipIds.length ? JSON.stringify(skipIds) : "[]";
        const rejectedJson = rejectedList.length
          ? JSON.stringify(rejectedList)
          : "[]";
        const alwaysClaimable =
          Boolean(
            sql(`SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id
              WHERE a.state = 'queued'
                AND ${HAS_APPLY_READY_RESUME}
                AND a.id NOT IN (SELECT value FROM json_each(?))
                AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))
              LIMIT 1`).get(
              skipJson,
              NESTOR_REQUEST_REJECTED_MESSAGE,
              rejectedJson,
            ),
          ) ||
          Boolean(
            sql(`SELECT 1 FROM application_details d
              CROSS JOIN applications a ON a.id = d.application_id
              JOIN jobs j ON j.id = a.job_id
              WHERE d.access_recheck = 2
                AND a.state = 'needs_you'
                AND ${HAS_APPLY_READY_RESUME}
                AND a.id NOT IN (SELECT value FROM json_each(?))
                AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))
              LIMIT 1`).get(
              skipJson,
              NESTOR_REQUEST_REJECTED_MESSAGE,
              rejectedJson,
            ),
          );
        let minAnswerRecheckAt: number | null = null;
        if (!alwaysClaimable) {
          const row = sql(`SELECT MIN(a.answer_recheck_at) AS min_at
            FROM applications a JOIN jobs j ON j.id = a.job_id
            WHERE a.state = 'needs_you'
              AND a.posting_closed = 0 AND a.disposition IS NULL AND a.submitted_at IS NULL
              AND a.answer_recheck_at IS NOT NULL
              AND NOT ${HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM}
              AND NOT ${HAS_OPEN_ACCESS_HANDOFF}
              AND EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
                WHERE n.application_id = a.id AND n.attempt = a.attempt
                  AND t.kind = 'question' AND t.input <> 'file'
                  AND t.resolved_at IS NULL AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
              AND NOT ${HAS_PENDING_PERSONAL_WORK}
              AND ${HAS_APPLY_READY_RESUME}
              AND a.id NOT IN (SELECT value FROM json_each(?))
              AND (a.error IS NOT ? OR a.id NOT IN (SELECT value FROM json_each(?)))`).get(
            skipJson,
            NESTOR_REQUEST_REJECTED_MESSAGE,
            rejectedJson,
          ) as { min_at: number | null } | undefined;
          minAnswerRecheckAt =
            typeof row?.min_at === "number" ? row.min_at : null;
        }
        status = { alwaysClaimable, minAnswerRecheckAt };
        if (cache.claimableByFilter.size >= 32) {
          cache.claimableByFilter.clear();
        }
        cache.claimableByFilter.set(filterKey, status);
      }
      return (
        status.alwaysClaimable ||
        (status.minAnswerRecheckAt !== null &&
          status.minAnswerRecheckAt <= factsRecheck.settledBy)
      );
    },

    /** In claim order, with exactly the same eligibility and exclusions as claimNext. */
    *claimableWork(
      rejectedIds: ReadonlySet<number>,
      factsRecheck: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): Iterable<ClaimableApplication> {
      yield* sql(`SELECT a.id, a.attempt, a.mode, a.state, a.queued_at AS queuedAt,
          a.queued_in_bulk AS queuedInBulk, a.person_send AS personSend,
          j.company, j.title, j.url, j.apply_url AS applyUrl
        FROM applications a JOIN jobs j ON j.id=a.job_id
        WHERE ${CLAIMABLE_APPLICATION} ORDER BY a.queued_at, a.id`).iterate(
        ...claimParameters(rejectedIds, factsRecheck, deferredIds),
      ) as Iterable<ClaimableApplication>;
    },

    /** Claims one queued row or a parked form due to be read again. */
    claimNext(
      excludedIds: ReadonlySet<number> = new Set(),
      factsRecheck?: FactsRecheck,
      deferredIds?: ReadonlySet<number>,
    ): ApplicationRow | null {
      return store.transaction(() => {
        // The facts this attempt reads, for telling it later what changed.
        ensureFactsSnapshot(store);
        const row = sql(
          `UPDATE applications SET state = 'running', attempt = attempt + 1, updated_at = ?,
           facts_revision = (SELECT revision FROM application_facts_revision WHERE id=1),
           answer_recheck_at = NULL, answer_recheck_revision = NULL,
           error = CASE WHEN error = ? THEN NULL ELSE error END
           WHERE id = (
             SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id
             WHERE ${CLAIMABLE_APPLICATION}
             ORDER BY a.queued_at, a.id LIMIT 1
           ) RETURNING id, job_id`,
        ).get(
          Date.now(),
          NESTOR_REQUEST_REJECTED_MESSAGE,
          ...claimParameters(excludedIds, factsRecheck, deferredIds),
        ) as { id: number; job_id: number } | undefined;
        if (!row) return null;
        const application = getApplication(row.id)!;
        sql(`UPDATE application_needs_you SET attempt=? WHERE application_id=? AND attempt=?
          AND task_id IN (SELECT id FROM needs_you WHERE kind<>'question' AND resolved_at IS NULL)`).run(
          application.attempt,
          row.id,
          application.attempt - 1,
        );
        changed([row.job_id]);
        return application;
      });
    },

    /**
     * True while a file this application needs is still open in Needs you,
     * from this attempt or an earlier one: a refused upload stays the
     * person's until they settle it, whatever a later run observed. With a
     * field key, only that field's file counts.
     */
    waitsOnFile(id: number, fieldKey: string | null = null): boolean {
      return !!sql(`SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
            WHERE n.application_id = ? AND t.kind = 'question'
              AND t.input = 'file' AND t.resolved_at IS NULL
              AND (? IS NULL OR n.field_key = ?)`).get(id, fieldKey, fieldKey);
    },
  };
}
