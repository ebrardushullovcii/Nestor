import {
  type ApplicationModelWait,
  type ApplicationRow,
  type ApplicationAutomationMode,
} from "@nestor/contracts";
import { type Row, COLUMNS } from "../history/application-rows";
import type { ApplicationContext } from "./application-context";
export function applicationInstructions(
  context: Pick<ApplicationContext, "store" | "sql" | "modelWaits" | "toRows">,
) {
  const { store, sql, modelWaits, toRows } = context;
  return {
    instructionFor(
      id: number,
    ): { conversationId: string; mode: ApplicationAutomationMode } | null {
      const row = sql(
        "SELECT conversation_id, mode FROM application_instructions WHERE application_id = ?",
      ).get(id) as
        | { conversation_id: string; mode: ApplicationAutomationMode }
        | undefined;
      return row
        ? { conversationId: row.conversation_id, mode: row.mode }
        : null;
    },

    /**
     * What a running attempt's AI request waits on (null once the model
     * answers or the request ends). Memory only, so nothing is written.
     */
    setModelWait(
      id: number,
      attempt: number,
      wait: ApplicationModelWait | null,
    ): void {
      const current = modelWaits.get(id);
      if (current && current.attempt !== attempt && !wait) return;
      if (current?.attempt === attempt && current.wait === wait) return;
      if (!current && !wait) return;
      // A late provider event must not replace the next attempt's label.
      // Still release our own entry after the attempt ends or is removed.
      const row = sql(
        "SELECT job_id FROM applications WHERE id = ? AND attempt = ? AND state = 'running'",
      ).get(id, attempt) as { job_id: number } | undefined;
      if (!wait) modelWaits.delete(id);
      if (!row) return;
      if (wait) modelWaits.set(id, { attempt, wait });
      store.notify({
        cause: "application_progress",
        stages: [],
        ids: [row.job_id],
        searchId: null,
      });
    },

    forJobs(jobIds: readonly number[]): ApplicationRow[] {
      // A Daily run can span many UI pages. json_each uses one bound parameter.
      return toRows(
        sql(`SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE a.job_id IN (SELECT value FROM json_each(?))`).all(
          JSON.stringify(jobIds),
        ) as Row[],
      );
    },
  };
}
