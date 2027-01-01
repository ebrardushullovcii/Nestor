import type { ApplicationContext } from "../preparation/application-context";
export function preparationAccess(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    /** Admit one access retry only after the watcher excludes a person-held page. */
    recheckAccess(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=? AND access_recheck=1
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) changed([getApplication(id)!.jobId]);
        return !!result.changes;
      });
    },

    /**
     * The person pressed Check again on a sign-in they finished: the next run
     * re-enters this application from its own address with GET, under the
     * same sign-in item. A site that still asks stops it there again.
     */
    retryAccessForPerson(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=?
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) {
          sql(
            "UPDATE applications SET quiet_needs_you = 0, daily_run_owned = 0 WHERE id = ? AND attempt = ?",
          ).run(id, attempt);
          changed([getApplication(id)!.jobId]);
        }
        return !!result.changes;
      });
    },
  };
}
