import { type ApplicationRow } from "@nestor/contracts";
import { ensureFactsSnapshot } from "../../needs-you/answers/saved/answer-facts-snapshot";
import type { ApplicationContext } from "../preparation/application-context";
export function personSendFlags(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    /**
     * The person pressed Send on a Ready form (or the sidebar sent one, with
     * its call ID). This starts the next attempt now, as claimNext would,
     * and marks it as the person's send: that run is told to send the form
     * they reviewed, on its retained page. A sidebar call ID that already
     * started one never starts another.
     */
    claimPersonSend(
      id: number,
      attempt: number,
      callId: string | null,
    ): ApplicationRow | null {
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const row =
          sql(`UPDATE applications SET state='running', attempt=attempt+1,
          person_send=1, review_refill=0, send_request=COALESCE(?, send_request),
          error=NULL, updated_at=?, facts_revision=(SELECT revision FROM application_facts_revision WHERE id=1),
          answer_recheck_at=NULL, answer_recheck_revision=NULL
          WHERE id=? AND attempt=? AND submitted_at IS NULL
          AND (? IS NULL OR COALESCE(send_request,'')<>?)
          AND (state='ready' OR (state='uncertain' AND ? IS NOT NULL))
          RETURNING id, job_id`).get(
            callId,
            Date.now(),
            id,
            attempt,
            callId,
            callId,
            callId,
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

    /** True while this application's run is the one the person's Send started. */
    isPersonSend(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND person_send = 1",
      ).get(id);
    },

    /** True when queued by an unattended wave (Daily run) that must not steal focus on Needs you. */
    isQuietNeedsYou(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND quiet_needs_you = 1",
      ).get(id);
    },

    /** True when queued directly from an untouched Daily run shortlist. */
    isDailyRunOwned(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND daily_run_owned = 1",
      ).get(id);
    },

    /** True when the person explicitly confirmed applying to this specific job despite a hard eligibility conflict. */
    isEligibilityConflictConfirmed(id: number): boolean {
      return !!sql(
        "SELECT 1 FROM applications WHERE id = ? AND eligibility_conflict_confirmed = 1",
      ).get(id);
    },

    /** Records a one-time confirmation for this specific application only. */
    confirmEligibilityConflict(id: number): void {
      store.transaction(() => {
        sql(
          "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
        ).run(id);
      });
    },
  };
}
