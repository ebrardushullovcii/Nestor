import { waitingQuestionKey, type WaitingQuestion } from "@nestor/contracts";
import {
  describeFailure,
  getJobFinderErrorDetail,
} from "../../shared/notices/describe-failure";

/** One role in the review, without internal numbers. */
export function reviewRole(row: WaitingQuestion) {
  return [row.title, row.company, row.location].filter(Boolean).join(" · ");
}

// Resolve only errors reported by the existing save path, against the
// exact batch submitted. Never present transport or validator text as copy.
export function reviewedAnswerError(
  reason: unknown,
  picked: WaitingQuestion[],
) {
  const detail = getJobFinderErrorDetail(reason);
  let row = picked.find(
    (item) =>
      detail ===
      `Choose a valid answer for reviewed question ${waitingQuestionKey(item)}.`,
  );
  let advice =
    row?.input === "number"
      ? "Enter a number"
      : "Choose from the form’s options";
  // The command schema reports a path in the submitted array, which may
  // leave out any number of unchecked roles.
  if (detail?.startsWith("[")) {
    try {
      const issues: unknown = JSON.parse(detail);
      if (Array.isArray(issues)) {
        const report = issues as { path?: unknown[]; code?: unknown }[];
        const issue = report.find(
          ({ path }) => path?.[0] === "answers" && path[2] === "answer",
        );
        const index = issue?.path?.[1];
        if (issue && typeof index === "number") {
          row = picked[index];
          advice =
            issue.code === "too_big"
              ? "Shorten this answer"
              : "Edit this answer";
        }
      }
    } catch {
      // Unrelated failures use the usual Job Finder description.
    }
  }
  if (!row)
    return describeFailure(reason, { action: "Save these answers" })
      .userMessage;
  return {
    key: waitingQuestionKey(row),
    message: `Nothing saved this time. ${advice} for “${row.prompt}” (${reviewRole(row)}) or uncheck this role.`,
  };
}
