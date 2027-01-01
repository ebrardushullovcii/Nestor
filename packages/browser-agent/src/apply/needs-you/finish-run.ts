import { traceOurs } from "@nestor/core/run-trace";
import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import type {
  ApplicationAttemptQuestion,
  ApplyPersonRequest,
} from "@nestor/contracts";
import { validateNeedsYouQuestionLinks } from "../needs-you-finish-validation";
import {
  askAboutField,
  askAboutGroup,
  askInWords,
  askOnPage,
  questionFacts,
} from "./build-questions";
import type { ApplyRun } from "../run/apply-run";
import { resolveHandedControl } from "./handed-controls";

/**
 * Preserves an explicit needsPerson handoff even if forPerson arrives empty,
 * so a verification or on-page handoff never silently degrades into failed.
 */
export function resolveFinishForPerson(
  forPerson: readonly ApplyPersonRequest[],
  needsPerson: boolean,
  reason: string,
): ApplyPersonRequest[] {
  if (forPerson.length > 0) return [...forPerson];
  if (!needsPerson) return [];
  return [
    {
      onPage: "other",
      instructions:
        reason.trim() || "Complete the remaining step on the open page.",
    },
  ];
}

export function finish(
  run: ApplyRun,
  reason: string,
  stuck = false,
  forPerson: ApplyPersonRequest[] = [],
  needsPersonRequested = false,
  finishSettledQuestionIds?: readonly number[],
): AgentLoopToolOutcome {
  const effectiveForPerson = resolveFinishForPerson(
    forPerson,
    needsPersonRequested,
    reason,
  );
  const asked = collectRequests(run, effectiveForPerson, reason);
  if ("refused" in asked)
    return { kind: "ok", status: "failed", content: asked.refused };
  const { questions, pagePauses } = asked;
  const linkError = validateNeedsYouQuestionLinks(
    questions,
    run.config.openNeedsYouQuestions,
    finishSettledQuestionIds,
  );
  if (linkError)
    return {
      kind: "ok",
      status: "failed",
      content: linkError,
    };
  run.pauses.push(...pagePauses);
  if (questions.length) {
    const pause = {
      code: "question_needs_you" as const,
      summary: reason,
      question: questions[0] ?? null,
      questions,
      blocker: null,
    };
    run.pauses.push(pause);
    traceOurs(
      "packages/browser-agent/src/apply/needs-you/finish-run.ts:finish",
      "asked_person",
      JSON.stringify(pause),
    );
  }
  return {
    kind: "finish",
    finish: {
      reason,
      stuck,
      needsPerson: needsPersonRequested || effectiveForPerson.length > 0,
      data: { forPerson: effectiveForPerson },
    },
  };
}

/** What the person has to answer, and what they have to do on the page itself. */
function collectRequests(
  run: ApplyRun,
  forPerson: readonly ApplyPersonRequest[],
  reason: string,
):
  | { questions: ApplicationAttemptQuestion[]; pagePauses: ApplyRun["pauses"] }
  | { refused: string } {
  const questions: ApplicationAttemptQuestion[] = [];
  const pagePauses: ApplyRun["pauses"] = [];
  for (const [index, item] of forPerson.entries()) {
    const facts = questionFacts(item);
    if (typeof item !== "string" && "refs" in item) {
      const group = askAboutGroup(run, item, facts);
      if ("refused" in group) return group;
      questions.push(group.question);
      continue;
    }
    const resolved = resolveHandedControl(run, item);
    const found = resolved.control;
    const options = found && run.handedOptions.get(found.ref);
    const control = found && options ? { ...found, options } : found;
    if (typeof item !== "string" && "ref" in item && !control)
      return {
        refused:
          "The question ref is stale or missing. Observe the form again.",
      };
    const handoff = typeof item !== "string" && "onPage" in item ? item : null;
    if (
      handoff ||
      control?.credentialRole === "password" ||
      control?.credentialRole === "one_time_code"
    )
      pagePauses.push(askOnPage(handoff, control?.credentialRole));
    else if (control)
      questions.push(
        askAboutField(run, {
          control,
          askedAs: resolved.prompt,
          reason,
          facts,
        }),
      );
    else if (typeof item === "string")
      questions.push(askInWords(run, index, item));
  }
  return { questions, pagePauses };
}
