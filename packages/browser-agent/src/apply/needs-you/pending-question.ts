import type { ApplicationAttemptQuestion } from "@nestor/contracts";
import { meaningHash, meaningTargetHash } from "../answers/answer-meaning";
import { normalizeSignal } from "../../page/control-classification";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyAnswer } from "../types";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

function questionIdFor(
  control: ApplyFormControl,
  jobId: string,
  siblings: readonly ApplyFormControl[] = [],
): string {
  const identity = (candidate: ApplyFormControl): string =>
    candidate.kind === "radio" && candidate.choiceGroupKey
      ? `radio|${candidate.choiceGroupKey}`
      : `${normalizeSignal(candidate.groupLabel)}|${normalizeSignal(candidate.label)}|${candidate.kind}`;
  const digest = (value: string): string => {
    let hash = 2166136261;
    for (const character of value) {
      hash ^= character.codePointAt(0) ?? 0;
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  };
  const semanticIdentity =
    control.kind === "radio"
      ? `${control.groupLabel || "choice"} ${control.kind}`
      : `${control.groupLabel} ${control.label} ${control.kind}`;
  const slug = semanticIdentity
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 60);
  const same = siblings.filter(
    (candidate) => identity(candidate) === identity(control),
  );
  const ordinal = same.findIndex((candidate) => candidate.ref === control.ref);
  const choiceSuffix =
    (control.kind === "radio" ||
      control.answerControlType === "multi_choice") &&
    control.choiceGroupKey
      ? `_${digest(control.choiceGroupKey)}`
      : "";
  const suffix =
    (control.repeatedQuestion
      ? `_repeat_${digest(control.repeatedQuestion.step)}`
      : "") +
    (choiceSuffix || (same.length > 1 && ordinal > 0 ? `_${ordinal + 1}` : ""));
  return `question_${jobId}_${slug || "field"}${suffix}`;
}

export function buildPendingQuestion(input: {
  control: ApplyFormControl;
  observation?: ApplyFormObservation;
  jobId: string;
  detectedAt: string;
  suggestion: ApplyAnswer | null;
  siblings?: readonly ApplyFormControl[];
  /** Why stored answers did not settle it, said beside the question. */
  reason?: string | null;
  askReason?: ApplicationAttemptQuestion["askReason"];
}): ApplicationAttemptQuestion {
  const { control, suggestion } = input;
  const note = input.reason?.trim() || null;
  const radioSiblings =
    control.kind === "radio" && control.choiceGroupKey
      ? (input.siblings ?? []).filter(
          (candidate) =>
            candidate.kind === "radio" &&
            candidate.choiceGroupKey === control.choiceGroupKey,
        )
      : [];
  const answerOptions =
    radioSiblings.length > 0
      ? radioSiblings.map((candidate) => candidate.label || candidate.value)
      : control.options;
  return {
    ...(input.observation?.url
      ? {
          currentFieldBinding: {
            pageUrl: input.observation.url,
            targetHash: meaningTargetHash(
              control,
              input.siblings ?? input.observation.controls,
            ),
            instructionsHash: meaningHash(
              input.observation.bodyTextForQuestions ??
                input.observation.bodyTextExcerpt ??
                "",
            ),
          },
        }
      : {}),
    id: questionIdFor(control, input.jobId, input.siblings ?? []),
    askReason:
      input.askReason ??
      (note
        ? {
            kind: "no_source",
            detail: note.slice(0, 4000),
          }
        : {
            kind: "no_source",
            detail:
              "No applicable saved answer or Profile fact answered this question.",
          }),
    prompt: questionPrompt(control),
    ...(control.repeatedQuestion ? { repeatedAtDifferentStep: true } : {}),
    kind: control.questionKind,
    answerControlType: control.answerControlType,
    ...(control.inputConstraints
      ? { inputConstraints: control.inputConstraints }
      : {}),
    isRequired: control.required,
    detectedAt: input.detectedAt,
    // A list's blank first choice is not an answer anyone could give.
    answerOptions: answerOptions.filter((option) => option.trim().length > 0),
    suggestedAnswers: suggestion
      ? [
          {
            id: `${questionIdFor(control, input.jobId, input.siblings ?? [])}_suggestion`,
            text: suggestion.value,
            sourceKind:
              suggestion.sourceKind === "answer_library"
                ? "user"
                : suggestion.sourceKind === "generated"
                  ? "prior_answer"
                  : "profile",
            sourceId: suggestion.sourceId,
            confidenceLabel: null,
            provenance: [
              {
                id: `${questionIdFor(control, input.jobId, input.siblings ?? [])}_source`,
                sourceKind:
                  suggestion.sourceKind === "answer_library"
                    ? "user"
                    : suggestion.sourceKind === "generated"
                      ? "prior_answer"
                      : "profile",
                sourceId: suggestion.sourceId,
                label: suggestion.provenanceLabel,
                snippet: null,
              },
            ],
          },
        ]
      : [],
    ...(note ? { note } : {}),
    submittedAnswer: null,
    status: "detected",
  };
}
