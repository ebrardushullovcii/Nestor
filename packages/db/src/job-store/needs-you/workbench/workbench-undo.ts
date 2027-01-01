import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { advanceApplicationFacts } from "../answers/reuse/answer-recheck";
import type { JobStore } from "../../shared/store";
import type { createJournal } from "./journal";
import { type NeedsYouBulkDeps } from "./workbench-context";

export function createWorkbenchUndo(context: {
  store: JobStore;
  journal: ReturnType<typeof createJournal>;
  deps: NeedsYouBulkDeps;
  sql: JobStore["sql"];
}) {
  const { store, journal, deps, sql } = context;

  function undo(
    input: NeedsYouTriageCommandInput<"undo_needs_you_bulk">,
  ): NeedsYouTriageCommandOutput<"undo_needs_you_bulk"> {
    const { undoId } =
      NEEDS_YOU_TRIAGE_COMMANDS.undo_needs_you_bulk.input.parse(input);
    return store.transaction(() => {
      const { changed, skipped, tables, alreadyResumed } = journal.undo(undoId);
      // savedAnswersChanged records the restored revision itself.
      if (tables.has("form_answers")) deps.savedAnswersChanged();
      else if (tables.has("application_facts_revision"))
        advanceApplicationFacts(store);
      if (tables.has("profile_settings"))
        store.notify({
          cause: "settings",
          stages: [],
          ids: [],
          searchId: null,
        });
      if (tables.has("profile") || tables.has("profile_items"))
        store.notify(
          { cause: "profile", stages: [], ids: [], searchId: null },
          // The journal already recorded this change of facts.
          tables.has("application_facts_revision")
            ? { profileSetupOnly: true }
            : undefined,
        );
      if (changed) deps.changed();
      return {
        changed,
        skipped,
        ...(alreadyResumed ? { alreadyResumed } : {}),
      };
    });
  }

  /** Undo of one employer answer change, and of nothing else. */
  function undoEmployerAnswerChange(undoId: number) {
    const entry = sql(
      "SELECT action FROM needs_you_bulk_undo WHERE id = ?",
    ).get(undoId) as { action: string } | undefined;
    if (entry && entry.action !== "employer_answer")
      throw new Error("That Undo is not for an answer kept to one employer.");
    if (!entry) return { changed: 0, skipped: 0 };
    const { changed, skipped } = undo({ undoId });
    return { changed, skipped };
  }
  return { undo, undoEmployerAnswerChange };
}
