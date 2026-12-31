import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import type { createJournal } from "./needs-you-journal";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";

export function createParkedItems(context: {
  store: JobStore;
  journal: ReturnType<typeof createJournal>;
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
}) {
  const { store, journal, sql, deps } = context;

  function park(
    input: NeedsYouTriageCommandInput<"park_needs_you">,
  ): NeedsYouTriageCommandOutput<"park_needs_you"> {
    const { taskIds, parked } =
      NEEDS_YOU_TRIAGE_COMMANDS.park_needs_you.input.parse(input);
    return store.transaction(() => {
      const entry = journal.begin();
      entry.captureWhere(
        "needs_you",
        "id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(taskIds)],
      );
      const result = sql(
        `UPDATE needs_you SET parked_at = ? WHERE id IN (SELECT value FROM json_each(?))
         AND resolved_at IS NULL AND parked_at IS ${parked ? "" : "NOT "}NULL`,
      ).run(parked ? Date.now() : null, JSON.stringify(taskIds));
      if (result.changes) deps.changed();
      return {
        changed: Number(result.changes),
        undoId: entry.finish(parked ? "park" : "unpark"),
      };
    });
  }
  return { park };
}
