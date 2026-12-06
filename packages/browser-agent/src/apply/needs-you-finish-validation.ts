import type {
  ApplicationAttemptQuestion,
  NeedsYouTask,
} from "@nestor/contracts";
import type { ApplyAgentConfig } from "./types";

interface NeedsYouAnswerFormat {
  input: NeedsYouTask["input"];
  options: string[];
}

function answerFormatForQuestion(
  question: Pick<
    ApplicationAttemptQuestion,
    "answerControlType" | "answerOptions" | "inputConstraints"
  >,
): NeedsYouAnswerFormat {
  const options = [
    ...new Set(
      question.answerOptions.map((value) => value.trim()).filter(Boolean),
    ),
  ];
  const yesNo =
    question.answerControlType !== "multi_choice" &&
    options.length === 2 &&
    options.some((value) => /^yes$/iu.test(value)) &&
    options.some((value) => /^no$/iu.test(value));
  const input: NeedsYouTask["input"] =
    yesNo || question.answerControlType === "boolean"
      ? "boolean"
      : question.inputConstraints?.type === "number"
        ? "number"
        : question.answerControlType === "file"
          ? "file"
          : options.length > 0
            ? question.answerControlType === "multi_choice"
              ? "multi_choice"
              : "choice"
            : "text";
  return {
    input,
    options:
      input === "choice" || input === "multi_choice" || yesNo ? options : [],
  };
}

function sameAnswerFormat(
  a: NeedsYouAnswerFormat,
  b: NeedsYouAnswerFormat,
): boolean {
  return (
    a.input === b.input &&
    JSON.stringify([...new Set(a.options)].sort()) ===
      JSON.stringify([...new Set(b.options)].sort())
  );
}

function compatibleYesNoAnswerFormat(
  a: NeedsYouAnswerFormat,
  b: NeedsYouAnswerFormat,
): boolean {
  if (
    !["text", "boolean"].includes(a.input) ||
    !["text", "boolean"].includes(b.input) ||
    (a.input !== "boolean" && b.input !== "boolean")
  ) {
    return false;
  }
  const fits = (format: NeedsYouAnswerFormat) =>
    format.input === "text"
      ? format.options.length === 0
      : format.options.length === 0 ||
        (format.options.length === 2 &&
          format.options.some((choice) => choice.toLowerCase() === "yes") &&
          format.options.some((choice) => choice.toLowerCase() === "no"));
  return fits(a) && fits(b);
}

function isNeedsYouFormatCompatible(
  a: NeedsYouAnswerFormat,
  b: NeedsYouAnswerFormat,
): boolean {
  return sameAnswerFormat(a, b) || compatibleYesNoAnswerFormat(a, b);
}

function describeFormat(format: NeedsYouAnswerFormat): string {
  return `input=${JSON.stringify(format.input)}, options=${JSON.stringify(format.options)}`;
}

/**
 * ADR 0079 Mechanic #1 tool-contract validator for finish() question links.
 * Verifies every existingQuestionId / consolidateQuestionIds named by the model
 * against openNeedsYouQuestions and the emitted item's answer format so the
 * model self-corrects in-loop instead of crashing post-loop persistence.
 */
export function validateNeedsYouQuestionLinks(
  questions: readonly Pick<
    ApplicationAttemptQuestion,
    | "id"
    | "prompt"
    | "answerControlType"
    | "answerOptions"
    | "inputConstraints"
    | "existingQuestionId"
    | "consolidateQuestionIds"
  >[],
  openNeedsYouQuestions: ApplyAgentConfig["openNeedsYouQuestions"],
  settledQuestionIds?: readonly number[],
): string | null {
  const openTasks = openNeedsYouQuestions ?? [];
  const openById = new Map(openTasks.map((task) => [task.id, task]));
  const settledIds = new Set(settledQuestionIds ?? []);
  const errors: string[] = [];
  const consolidatedInto = new Map<number, number>();
  const keptSurvivorIds = new Set<number>();

  for (const question of questions) {
    const existingId = question.existingQuestionId;
    const consolidateIds = question.consolidateQuestionIds ?? [];
    if (existingId === undefined && consolidateIds.length === 0) continue;

    const emitted = answerFormatForQuestion(question);
    const isGroupedMultiRef =
      typeof question.id === "string" && question.id.startsWith("group_");
    const itemErrors: string[] = [];

    if (existingId === undefined) {
      itemErrors.push(
        "consolidateQuestionIds requires existingQuestionId naming the surviving open Needs you question.",
      );
    } else {
      if (keptSurvivorIds.has(existingId)) {
        itemErrors.push(
          `existingQuestionId=${existingId} is already used by another item in this finish call. Each distinct question item must link to a distinct open card or omit existingQuestionId.`,
        );
      } else {
        keptSurvivorIds.add(existingId);
      }
      if (settledIds.has(existingId)) {
        itemErrors.push(
          `existingQuestionId=${existingId} is also listed in settledQuestionIds in this finish call. A question cannot be both settled and kept open.`,
        );
      }
      const survivor = openById.get(existingId);
      if (!survivor) {
        itemErrors.push(
          `existingQuestionId=${existingId} is missing or no longer open in openNeedsYouQuestions.`,
        );
      } else {
        const survivorFormat: NeedsYouAnswerFormat = {
          input: survivor.input,
          options: [...survivor.options],
        };
        if (!isNeedsYouFormatCompatible(survivorFormat, emitted)) {
          itemErrors.push(
            `existingQuestionId=${existingId} is format-incompatible (open task ${existingId} has ${describeFormat(survivorFormat)}).`,
          );
        }

        const duplicateFormats: Array<{
          id: number;
          format: NeedsYouAnswerFormat;
        }> = [];
        for (const dupId of new Set(consolidateIds)) {
          if (dupId === existingId) continue;
          if (settledIds.has(dupId)) {
            itemErrors.push(
              `consolidateQuestionIds includes ${dupId}, which is also listed in settledQuestionIds in this finish call. A question cannot be both settled and consolidated.`,
            );
            continue;
          }
          const dup = openById.get(dupId);
          if (!dup) {
            itemErrors.push(
              `consolidateQuestionIds includes ${dupId}, which is missing or no longer open in openNeedsYouQuestions.`,
            );
            continue;
          }
          const priorSurvivor = consolidatedInto.get(dupId);
          if (priorSurvivor !== undefined) {
            itemErrors.push(
              `consolidateQuestionIds includes ${dupId}, which another item in this finish call already consolidates into ${priorSurvivor}.`,
            );
            continue;
          }
          consolidatedInto.set(dupId, existingId);
          duplicateFormats.push({
            id: dupId,
            format: { input: dup.input, options: [...dup.options] },
          });
        }

        const compatibleDuplicateFormats = duplicateFormats.filter(
          ({ format }) =>
            isNeedsYouFormatCompatible(format, survivorFormat) &&
            isNeedsYouFormatCompatible(format, emitted),
        );
        const effectiveTarget =
          [
            ...(isNeedsYouFormatCompatible(emitted, survivorFormat)
              ? [emitted]
              : []),
            survivorFormat,
            ...compatibleDuplicateFormats.map((d) => d.format),
          ].find((format) => format.input === "boolean") ?? survivorFormat;

        for (const { id: dupId, format: dupFormat } of duplicateFormats) {
          const compatibleWithSurvivor = isNeedsYouFormatCompatible(
            dupFormat,
            survivorFormat,
          );
          const compatibleWithTarget = isNeedsYouFormatCompatible(
            dupFormat,
            effectiveTarget,
          );
          const compatibleWithEmitted = isNeedsYouFormatCompatible(
            dupFormat,
            emitted,
          );
          if (
            !compatibleWithSurvivor ||
            !compatibleWithTarget ||
            !compatibleWithEmitted
          ) {
            itemErrors.push(
              `consolidateQuestionIds includes ${dupId} (open task ${dupId} has ${describeFormat(dupFormat)}), which is format-incompatible with existingQuestionId=${existingId} (${describeFormat(survivorFormat)}) or the emitted item (${describeFormat(emitted)}).`,
            );
          }
        }
      }
    }

    if (itemErrors.length > 0) {
      const groupedHint =
        isGroupedMultiRef && emitted.input === "text"
          ? ' Multi-ref grouped items emit input="text" unless all refs identify one radio group or one select/combobox picker.'
          : "";
      errors.push(
        `Invalid Needs you question link for ${JSON.stringify(question.prompt)} (emitted format: ${describeFormat(emitted)}):\n${itemErrors.map((line) => `- ${line}`).join("\n")}${groupedHint}`,
      );
    }
  }

  for (const survivorId of keptSurvivorIds) {
    const mergedInto = consolidatedInto.get(survivorId);
    if (mergedInto !== undefined) {
      errors.push(
        `Conflicting Needs you question links in the same finish call: open task ${survivorId} cannot be both kept as existingQuestionId and consolidated into ${mergedInto}.`,
      );
    }
  }

  if (errors.length === 0) return null;

  const openSummary =
    openTasks.length > 0
      ? `Open tasks in openNeedsYouQuestions: ${openTasks
          .map(
            (task) =>
              `id=${task.id} (${describeFormat({ input: task.input, options: [...task.options] })})`,
          )
          .join("; ")}.`
      : "openNeedsYouQuestions is empty.";

  return `${errors.join("\n\n")}\n\n${openSummary} Only open tasks with a compatible answer format (same input and options, or text <-> Yes/No boolean) may be linked or consolidated. Omit incompatible existingQuestionId/consolidateQuestionIds or choose a compatible open task and call finish again.`;
}
