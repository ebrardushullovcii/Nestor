import { reusableAnswerCountry } from "@nestor/contracts";
import type { Task } from "./needs-you-task";
import {
  type Link,
  waitingApplications,
  waitsOnItem,
} from "./needs-you-card-queries";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { createAnswerJournal } from "./needs-you-answer-journal";
import type { createWorkbenchLinks } from "./needs-you-workbench-links";
import type { createReusableAnswerWrites } from "./needs-you-reusable-answer-writes";
import type { createAnswerRechecks } from "./needs-you-answer-rechecks";
import type { Journal } from "./needs-you-journal";
export function createSingleAnswer(context: {
  deps: NeedsYouBulkDeps;
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
  writeReusableAnswer: ReturnType<
    typeof createReusableAnswerWrites
  >["writeReusableAnswer"];
  recheckLinked: ReturnType<typeof createAnswerRechecks>["recheckLinked"];
}) {
  const { deps, captureTasks, openLinks, writeReusableAnswer, recheckLinked } =
    context;

  /** A single item keeps its own site and exact reuse rules. Record each
   * match as it resolves so one Undo also restores its queue and draft. */
  function answerQuestion(
    task: Task,
    answer: string,
    remember: boolean,
    entry: Journal | null = null,
  ) {
    const question = deps.toTask(task);
    const country = reusableAnswerCountry(question);
    const reuse =
      remember && task.answer_scope !== "employer" && country !== null;
    const eligibility = question.askReason?.eligibilityContext;
    let resolved = 0;
    const recipients: Link[] = [];
    let answerId: number | undefined;
    const resolve: NeedsYouBulkDeps["resolve"] = (row, text, origin) => {
      if (entry) {
        captureTasks(entry, [row.id]);
        recipients.push(...openLinks([row.id]).filter(waitsOnItem));
      }
      resolved++;
      return deps.resolve(row, text, origin, answerId);
    };
    if (reuse) {
      entry?.capture("application_facts_revision", { id: 1 });
      answerId = writeReusableAnswer(
        entry,
        task.answer_key,
        country,
        question,
        answer,
        task.site_origin,
      );
    }
    let queued = resolve(task, answer);
    if (reuse) queued += deps.resolveExactMatches(task, answer, resolve);
    const rechecking = reuse
      ? recheckLinked(
          entry,
          [{ ...task, country }],
          [task.id],
          task.site_origin,
          {
            crossSiteExactKey: !eligibility,
          },
        )
      : 0;
    return {
      resolved,
      queued,
      rechecking,
      recipients: waitingApplications(recipients),
    };
  }
  return { answerQuestion };
}
