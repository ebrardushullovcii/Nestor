import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import type { createJournal } from "./needs-you-journal";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { createWorkbenchTriage } from "./needs-you-workbench-triage";
import type { createAnswerJournal } from "./needs-you-answer-journal";
export function createClosedItems(context: {
  store: JobStore;
  triage: ReturnType<typeof createWorkbenchTriage>["triage"];
  journal: ReturnType<typeof createJournal>;
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
}) {
  const { store, triage, journal, captureTasks, sql, deps } = context;

  function archiveClosed(
    input: NeedsYouTriageCommandInput<"archive_closed_needs_you">,
  ): NeedsYouTriageCommandOutput<"archive_closed_needs_you"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.archive_closed_needs_you.input.parse(input);
    return store.transaction(() => {
      const { answerOnce, onPage, writeUpload, parked } = triage();
      const closed = new Set<number>();
      for (const group of answerOnce)
        if (group.closed) for (const id of group.taskIds) closed.add(id);
      for (const entry of [
        ...onPage.flatMap((group) => group.items),
        ...writeUpload,
        ...parked,
      ])
        if (entry.closed) closed.add(entry.task.id);
      const chosen = value.taskIds
        ? value.taskIds.filter((id) => closed.has(id))
        : [...closed];
      if (!chosen.length) return { archived: 0, undoId: null };
      const entry = journal.begin();
      captureTasks(entry, chosen);
      // Closed postings do not continue: the items close without queueing.
      const result =
        sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL`).run(Date.now(), JSON.stringify(chosen));
      sql(
        "DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify(chosen));
      deps.changed();
      return {
        archived: Number(result.changes),
        undoId: entry.finish("archive"),
      };
    });
  }
  return { archiveClosed };
}
