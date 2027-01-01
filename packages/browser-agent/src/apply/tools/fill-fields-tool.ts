import { randomUUID } from "node:crypto";
import type { AgentLoopTool } from "@nestor/agent-runtime";
import { fillFieldsDefinition, parseFillFields } from "../apply-tools";
import { FillBatch } from "../fill-fields/fill-batch";
import { fillFields } from "../fill-fields/fill-fields";
import type { ApplyRun } from "../run/apply-run";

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
