import type { JobStore } from "../../../shared/store";
import { currentRevision } from "../saved/answer-facts-snapshot";

/**
 * Records the model's review of `revision`: every considered form is current
 * with it, and the forms it named read their facts again.
 */
export function recordFactsRecheck(
  store: JobStore,
  revision: number,
  considered: readonly number[],
  reopen: readonly number[],
): number[] {
  return store.transaction(() => {
    const { changed_at } = currentRevision(store);
    const named = new Set(reopen);
    const ids = JSON.stringify(considered.filter((id) => named.has(id)));
    const reopened = (
      store
        .sql(
          `UPDATE applications SET answer_recheck_at=?, answer_recheck_revision=?
           WHERE id IN (SELECT value FROM json_each(?)) AND state='needs_you'
             AND answer_recheck_at IS NULL AND max(facts_revision, facts_triaged) < ?
           RETURNING id, job_id`,
        )
        .all(changed_at, revision, ids, revision) as {
        id: number;
        job_id: number;
      }[]
    ).sort((a, b) => a.id - b.id);
    store
      .sql(
        `UPDATE applications SET facts_triaged=?
         WHERE id IN (SELECT value FROM json_each(?)) AND facts_triaged < ?`,
      )
      .run(revision, JSON.stringify(considered), revision);
    // Keep only the facts some unfinished form read or was last reviewed on, and the current ones.
    store
      .sql(
        `DELETE FROM application_facts_snapshot
         WHERE revision < (SELECT revision FROM application_facts_revision WHERE id=1)
           AND revision NOT IN (
             SELECT facts_revision FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
             UNION
             SELECT facts_triaged FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
               AND facts_triaged > 0
             UNION
             SELECT answer_recheck_revision FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
               AND answer_recheck_revision IS NOT NULL
           )`,
      )
      .run();
    if (reopened.length)
      store.notify({
        cause: "application",
        stages: [],
        ids: reopened.map((row) => row.job_id),
        searchId: null,
      });
    return reopened.map((row) => row.id);
  });
}

/**
 * Undoing a change of facts withdraws the reopenings its review made for
 * forms that have not read it yet; they are reviewed again with the restored
 * facts, which for them usually means nothing changed. The transaction
 * recording the undo advances the revision once for all restored facts.
 */
export function withdrawFactsRecheck(store: JobStore, fromRevision: number) {
  store
    .sql(
      `UPDATE applications SET answer_recheck_at=NULL, answer_recheck_revision=NULL
       WHERE answer_recheck_revision >= ? AND state='needs_you'`,
    )
    .run(fromRevision);
}
