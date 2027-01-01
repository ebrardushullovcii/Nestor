import { reusableAnswerCountry } from "@nestor/contracts";
import type { Task } from "../../cards/task";
import {
  type Link,
  waitingApplications,
  waitsOnItem,
} from "../../cards/card-queries";
import { type NeedsYouBulkDeps } from "../../workbench/workbench-context";
import type { createAnswerJournal } from "./answer-journal";
import type { createWorkbenchLinks } from "../../workbench/workbench-links";
import type { createReusableAnswerWrites } from "../reuse/reusable-answer-writes";
import type { createAnswerRechecks } from "../reuse/answer-rechecks";
import type { Journal } from "../../workbench/journal";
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
        { key: task.answer_key, country, siteOrigin: task.site_origin },
        question,
        answer,
      );
    }
    let queued = resolve(task, answer);
    if (reuse) queued += deps.resolveExactMatches(task, answer, resolve);
    const rechecking = reuse
      ? recheckLinked(entry, {
          keys: [{ ...task, country }],
          taskIds: [task.id],
          siteOrigin: task.site_origin,
          crossSiteExactKey: !eligibility,
        })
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
