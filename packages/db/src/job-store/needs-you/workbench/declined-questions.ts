import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  cleanFormQuestionPrompt,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { advanceApplicationFacts } from "../answers/reuse/answer-recheck";
import { createProfileStore } from "../../profile/profile-store";
import type { JobStore } from "../../shared/store";
import type { Task } from "../cards/task";
import type { createJournal } from "./journal";
import { sanitizePromptForCompanies } from "../employers/employer-prompts";
import { perApplicationTask, taskLinkedCompanies } from "../cards/card-queries";
import {
  type NeedsYouBulkDeps,
  STANDING_FACTS,
  DECLINED_FACT_PREFIX,
  DECLINED_FACT_RULE,
} from "./workbench-context";
import type { createAnswerReuseTargets } from "../answers/reuse/answer-reuse-targets";
import type { createAnswerJournal } from "../answers/saved/answer-journal";
import type { Journal } from "./journal";
import { ensureFactsSnapshot } from "../answers/saved/answer-facts-snapshot";
export function createDeclinedQuestions(context: {
  store: JobStore;
  deps: NeedsYouBulkDeps;
  sameAnswerGroupSiblings: ReturnType<
    typeof createAnswerReuseTargets
  >["sameAnswerGroupSiblings"];
  journal: ReturnType<typeof createJournal>;
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
}) {
  const { store, deps, sameAnswerGroupSiblings, journal, captureTasks } =
    context;

  /**
   * Keeps "don't ask me this again" as the person's standing instruction in
   * Profile, one line per question, so every later form's model reads it.
   * How a later form handles the field stays that model's decision.
   */
  function saveDeclined(entry: Journal, tasks: readonly Task[]) {
    entry.capture("profile", { id: 1 });
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const lines = new Map<string, string>();
    const companiesByTask = taskLinkedCompanies(
      store,
      tasks.map((task) => task.id),
    );
    for (const task of tasks) {
      const safePrompt = sanitizePromptForCompanies(
        task.prompt,
        companiesByTask.get(task.id) ?? [],
        [],
      );
      const question = cleanFormQuestionPrompt(safePrompt) || safePrompt;
      const head = `${DECLINED_FACT_PREFIX} "${question}"`;
      lines.set(head, `${head}. ${DECLINED_FACT_RULE}`);
    }
    const profile = createProfileStore(store);
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    const heads = [...lines.keys()];
    // One line per question: declining again replaces the older line.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter(
            (line) => !heads.some((head) => line.startsWith(head)),
          ),
          ...lines.values(),
        ],
      },
    });
  }

  /**
   * The person chose not to answer: the question closes for every waiting
   * form (and the questions the model linked to the same fact), the choice
   * is kept in Profile for later forms, and forms with nothing else open
   * continue. Nothing is sent by this; one Undo restores all of it.
   */
  function decline(
    input: NeedsYouTriageCommandInput<"decline_needs_you">,
  ): NeedsYouTriageCommandOutput<"decline_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.decline_needs_you.input.parse(input);
    return store.transaction(() => {
      const chosen = [...new Set(taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task &&
            task.kind === "question" &&
            task.resolved_at === null &&
            task.input !== "file" &&
            !perApplicationTask(task),
        );
      if (!chosen.length)
        throw new Error("These questions were already answered or closed.");
      const all = [...chosen, ...sameAnswerGroupSiblings(chosen)];
      // The facts waiting forms hold before this choice, for their review.
      ensureFactsSnapshot(store);
      const entry = journal.begin();
      captureTasks(
        entry,
        all.map((task) => task.id),
      );
      entry.capture("application_facts_revision", { id: 1 });
      saveDeclined(entry, all);
      let declined = 0;
      let queued = 0;
      for (const task of all) {
        if (deps.get(task.id)?.resolved_at !== null) continue;
        queued += deps.resolve(task, null);
        declined++;
      }
      // Other waiting forms read the new instruction once the edits settle.
      advanceApplicationFacts(store);
      deps.changed();
      return { declined, queued, undoId: entry.finish("decline") };
    });
  }
  return { decline };
}
