import type {
  AgentLoopToolOutcome,
  AgentLoopTool,
} from "@nestor/agent-runtime";
import { finish } from "../needs-you/finish-run";
import {
  describeBatch,
  finishNotHonored,
  nameEntries,
  FillBatch,
} from "./fill-batch";
import { fillEntry } from "./fill-entry";
import { settlePendingFills } from "./settle-fills";
import { randomUUID } from "node:crypto";
import type { ApplyRun } from "../run/apply-run";
import {
  fillFieldsDefinition,
  parseFillFields,
} from "../tools/fill-fields-tool";

/** Runs the entries in order, then says how the page took them. */
export async function fillFields(
  batch: FillBatch,
): Promise<AgentLoopToolOutcome> {
  const { run, request, failedEntries } = batch;
  for (const [index, entry] of batch.steps.entries()) {
    const ended = await fillEntry(batch, index, entry);
    if (ended) return ended;
  }
  await settlePendingFills(batch);
  const newErrors = newValidationErrors(batch);
  const failed = failedEntries.length > 0 || newErrors.length > 0;
  if (request.finishWhenReady && !failed) {
    const result = finish(run, "The model finished filling this form.");
    return result.kind === "finish"
      ? {
          ...result,
          finish: { ...result.finish, output: describeBatch(batch) },
        }
      : result;
  }
  if (failed)
    batch.lines.push(
      ...finishNotHonored(
        batch,
        `${[
          failedEntries.length ? `${nameEntries(failedEntries)} failed` : null,
          newErrors.length
            ? `new validation errors appeared: ${newErrors.map((error) => JSON.stringify(error)).join(", ")}`
            : null,
        ]
          .filter(Boolean)
          .join("; ")}.`,
      ),
    );
  return {
    kind: "ok",
    ...(failed ? { status: "failed" as const } : {}),
    content: describeBatch(batch),
    progress: true,
  };
}

/** Errors on the page now that were not there when the model planned the batch. */
function newValidationErrors({ run, plannedPage }: FillBatch) {
  const newMessages =
    run.page?.validationErrors.filter(
      (error) => !plannedPage?.validationErrors.includes(error),
    ) ?? [];
  const newlyInvalid =
    run.page?.controls.filter(
      (control) =>
        control.visible &&
        control.invalid &&
        !plannedPage?.controls.some(
          (prior) =>
            prior.ref === control.ref &&
            prior.visible &&
            prior.invalid &&
            prior.validationMessage === control.validationMessage,
        ),
    ) ?? [];
  return [
    ...newMessages,
    ...newlyInvalid.map(
      (control) =>
        `${control.ref} ${control.label.trim() || "(no label)"}: ${control.validationMessage.trim() || "invalid"}`,
    ),
  ];
}

/** Several answers in one step, with an optional Continue or finish at the end. */
export function createFillFieldsTool(
  run: ApplyRun,
  modelCallIds: Map<string, string[]>,
): AgentLoopTool {
  return {
    definition: fillFieldsDefinition(run.input.earlierQuestionAnswers),
    execute: async (raw, context) =>
      run.modelActivity.run(context, async () => {
        const parsed = parseFillFields(raw);
        if (!parsed.ok)
          return { kind: "ok", status: "failed", content: parsed.error };
        const callId =
          modelCallIds.get(`fill_fields|${raw}`)?.shift() ?? randomUUID();
        return fillFields(new FillBatch(run, parsed, callId, context));
      }),
  };
}
