import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
} from "@nestor/contracts";
import { APPLICATION_NOT_ARCHIVED } from "../../../status/status";
import type { JobStore } from "../../../shared/store";
import { type Task } from "../../cards/task";

export function createWaitingTarget(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  function uniqueWaitingTarget(
    task: Task,
    prompt: string,
    answer: string,
  ): boolean {
    const targets =
      sql(`SELECT n.application_id,n.field_key,n.task_id,t.prompt FROM application_needs_you n
      JOIN needs_you t ON t.id=n.task_id JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      WHERE a.state IN ('needs_you','failed') AND ${APPLICATION_NOT_ARCHIVED} AND t.resolved_at IS NULL AND t.reuse_prompt=1 AND n.application_id IN
        (SELECT application_id FROM application_needs_you WHERE task_id=?)`).all(
        task.id,
      ) as {
        application_id: number;
        field_key: string;
        task_id: number;
        prompt: string;
      }[];
    for (const applicationId of new Set(
      targets.map((target) => target.application_id),
    )) {
      const sameApplication = targets.filter(
        (target) => target.application_id === applicationId,
      );
      const exact = sameApplication.filter(
        (target) =>
          normalizeFormQuestionPrompt(target.prompt) ===
          normalizeFormQuestionPrompt(prompt),
      );
      const matches = exact.length
        ? exact
        : sameApplication.filter((target) =>
            savedQuestionMatches(prompt, target.prompt, answer),
          );
      if (matches.length !== 1 || matches[0]?.task_id !== task.id) return false;
    }
    return true;
  }
  return { uniqueWaitingTarget };
}
