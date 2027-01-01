import type { ApplyAgentConfig, ApplyProposal } from "../types";
import { asRecord } from "./argument-values";
import {
  GROUNDED_IN_PARAMETER_COMPACT,
  STORED_FACT_PARAMETER_COMPACT,
  type ApplyToolDefinition,
} from "./tool-list";
import { parseProposalArguments, fieldArgumentError } from "./parse-proposal";

/** A batch carries the same proposals as the single-field tools. */
export const FILL_FIELDS_TOOL_DEFINITION = {
  type: "function",
  function: {
    name: "fill_fields",
    description:
      "Batch the visible step in one call. Keep correct committed answers and uploads. For each change pass tool, ref and only the relevant arguments. Use text for type, option for select, checked for set_checkbox, documentId for upload and reason for click. On each answer taken from a stored fact include its exact storedFactId inline—that already records the source, so do not repeat it with record_answer_source. Omit unused properties. Use thenContinue for Continue, Next, Save and continue, or a repeating modal's Save/Done button when no required answer on that step or modal is missing. Fields execute in the supplied order; clicks, uploads and writes to the same field or choice group retain their order. Click may dismiss a cookie banner or add a required history row on this step; use handles already observed and read the returned page for newly revealed handles. Choose a radio with set_checkbox on its option's ref. A planned field the page redraws is followed to its new ref; the batch stops when a planned ref's field is no longer on the page or when an upload fails or is rejected or cleared by the site. A pending upload returns the page before remaining entries, thenContinue or finishWhenReady. Wait for processing, verify the file and review parsed fields before resuming. A failed or site-rejected upload halts remaining batch entries (suppressing trailing actions such as thenContinue and finishWhenReady) and returns a fresh page read; other entries still run after an ordinary failed entry, but any failed entry leaves Continue unpressed (reported as \"Continue not pressed: entry N failed.\") and keeps finishWhenReady from finishing, with a one-line reason naming the failed entry or new validation errors. Ordinary upload buttons changing after a successful upload or a chore click revealing a row on this same page do not stop planned entries. Omit thenContinue when a question needs the person; fill everything else, then finish once. Never use this tool to send. Validation errors or an unchanged step are reported with one fresh page observation.",
    parameters: {
      type: "object",
      properties: {
        thenContinue: {
          type: "string",
          description:
            "Optional ref of this step’s Continue or Next control. Omit or leave blank to stay on this page. Use a ref only when every required field is answered. It is pressed only after every entry in the batch went through.",
        },
        finishWhenReady: {
          type: "boolean",
          description:
            "On the final page under Fill in for me, finish after a successful batch; never presses Send. A pending upload, failed entry or new site validation error returns the page, with a line saying which entry failed or which validation errors appeared, so you can correct it. Under Send for me, follow the submit_application instruction instead.",
        },
        fields: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              tool: {
                type: "string",
                enum: ["type", "select", "set_checkbox", "upload", "click"],
              },
              ref: { type: "string" },
              storedFactId: STORED_FACT_PARAMETER_COMPACT,
              text: {
                type: "string",
                description:
                  'For type: the text to enter (replaces existing value), or "" to clear a text or date field.',
              },
              option: {
                type: "string",
                description: "For select: the option's label.",
              },
              checked: {
                type: "boolean",
                description: "For set_checkbox: true or false.",
              },
              method: { type: "string", enum: ["input", "chooser", "drop"] },
              documentId: {
                type: "string",
                description:
                  "For upload: an id from the available document list, or letter for an observed cover-letter field. Job Finder writes a missing permitted letter locally; put that upload after the other fields so its writing can overlap their fills.",
              },
              reason: {
                type: "string",
                description: "For click: why this page chore is needed.",
              },
              groundedIn: GROUNDED_IN_PARAMETER_COMPACT,
            },
            required: ["tool", "ref"],
          },
        },
      },
      required: ["fields"],
    },
  },
} satisfies ApplyToolDefinition;

/** Put the available source argument beside the field actions, even if the
 * application opens several pages after the initial history was supplied. */
export function fillFieldsDefinition(
  answers: ApplyAgentConfig["earlierQuestionAnswers"],
): ApplyToolDefinition {
  const ids = new Set(
    answers?.flatMap((entry) =>
      entry.priorRole && entry.storedFactId && entry.withdrawnAt === undefined
        ? [entry.storedFactId]
        : [],
    ),
  );
  if (!ids.size) return FILL_FIELDS_TOOL_DEFINITION;
  const definition = FILL_FIELDS_TOOL_DEFINITION.function;
  const sources = [...ids].map((storedFactId) =>
    JSON.stringify({ storedFactId }),
  );
  return {
    type: "function",
    function: {
      ...definition,
      description:
        "When reusing an employer answer, copy its source into that same fields entry alongside tool and ref, before option, text or checked. Source arguments for this employer in earlierQuestionAnswers: " +
        sources.join(", ") +
        ". Use the matching ID even if you also explain it in groundedIn. " +
        definition.description,
    },
  };
}

export type FillFieldsEntry = Extract<
  ApplyProposal,
  { tool: "type" | "select" | "set_checkbox" | "upload" | "click" }
>;

export function parseFillFields(rawArguments: string):
  | {
      ok: true;
      fields: FillFieldsEntry[];
      thenContinue?: string;
      finishWhenReady?: boolean;
    }
  | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = rawArguments.trim() ? JSON.parse(rawArguments) : {};
  } catch {
    return {
      ok: false,
      error: "The arguments for fill_fields were not valid JSON.",
    };
  }
  const record = asRecord(parsed);
  if (
    record.thenContinue !== undefined &&
    typeof record.thenContinue !== "string"
  ) {
    return {
      ok: false,
      error: "thenContinue needs the ref of Continue or Next.",
    };
  }
  const thenContinue = record.thenContinue?.trim();
  if (
    (record.finishWhenReady !== undefined &&
      typeof record.finishWhenReady !== "boolean") ||
    (record.finishWhenReady === true && thenContinue)
  ) {
    return {
      ok: false,
      error:
        "Use finishWhenReady: true on the final page, or thenContinue on an earlier step, never both.",
    };
  }
  const entries = record.fields;
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      ok: false,
      error: "fill_fields needs a non-empty list of field actions.",
    };
  }
  const fields: FillFieldsEntry[] = [];
  const properties =
    FILL_FIELDS_TOOL_DEFINITION.function.parameters.properties.fields.items
      .properties;
  for (const [index, entry] of entries.entries()) {
    const record = asRecord(entry);
    const error = fieldArgumentError(
      `fill_fields.fields[${index}]`,
      record,
      properties,
    );
    if (error) return { ok: false, error };
    if (
      record.tool !== "type" &&
      record.tool !== "select" &&
      record.tool !== "set_checkbox" &&
      record.tool !== "upload" &&
      record.tool !== "click"
    ) {
      return {
        ok: false,
        error:
          "fill_fields accepts only type, select, set_checkbox, upload and page-chore click actions. Use separate tools for navigation and sending.",
      };
    }
    if (record.tool === "set_checkbox" && typeof record.checked !== "boolean") {
      return {
        ok: false,
        error: "A set_checkbox field action needs checked: true or false.",
      };
    }
    const result = parseProposalArguments(record.tool, record);
    if (!result.ok) return result;
    const proposal = result.proposal;
    if (
      proposal.tool === "type" ||
      proposal.tool === "select" ||
      proposal.tool === "set_checkbox" ||
      proposal.tool === "upload" ||
      proposal.tool === "click"
    ) {
      fields.push(proposal);
    }
  }
  return {
    ok: true,
    fields,
    ...(record.finishWhenReady === true ? { finishWhenReady: true } : {}),
    ...(thenContinue ? { thenContinue } : {}),
  };
}
