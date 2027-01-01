import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import { citedStoredSource } from "../answers/cited-source";
import type { ApplyAgentConfig, ApplyFilledControl } from "../types";

/** Attribute an existing write without interacting with the site or amending a send snapshot. */
export function answerSourceTool(
  config: ApplyAgentConfig,
  current: (ref: string) => {
    key: string;
    review: Map<string, ApplyFilledControl>;
    writes: ApplyFilledControl[];
  } | null,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "record_answer_source",
        description:
          "Link an answer you already entered on this form to the stored fact you used. Only use this if you omitted storedFactId on the write—fields written with inline storedFactId in fill_fields, type, select, or set_checkbox are already recorded and do not need record_answer_source. No browser action. Pass the current field ref and the exact storedFactId.",
        parameters: {
          type: "object",
          properties: {
            ref: { type: "string" },
            storedFactId: { type: "string" },
          },
          required: ["ref", "storedFactId"],
          additionalProperties: false,
        },
      },
    },
    execute: (raw) => Promise.resolve(record(raw)),
  };

  function record(raw: string): AgentLoopToolOutcome {
    const { ref, storedFactId } = parseToolArguments(raw);
    const target = typeof ref === "string" ? current(ref) : null;
    const entry = target?.review.get(target.key);
    // The current review and the corresponding action share the answer
    // object, even after a redraw. A new or cleared site value breaks that
    // link. Neither earlier edits nor a different tab are valid targets.
    const index =
      target && entry
        ? target.writes.findIndex((write) => write.answer === entry.answer)
        : -1;
    const write = target?.writes[index];
    if (!target || !entry || !write)
      return {
        kind: "ok",
        status: "failed",
        content:
          "No current answer written by you for that field. The page and history are unchanged.",
      };
    const source =
      typeof storedFactId === "string" &&
      citedStoredSource(config, storedFactId);
    if (!source || typeof storedFactId !== "string")
      return {
        kind: "ok",
        status: "failed",
        content:
          "Unknown storedFactId. Use the exact ID supplied with the fact. No field needs retyping.",
      };
    const answer = { ...entry.answer, ...source, sourceId: storedFactId };
    target.writes[index] = { ...write, answer };
    target.review.set(target.key, { ...entry, answer });
    return {
      kind: "ok",
      content:
        "Source recorded for " +
        entry.ref +
        " (" +
        storedFactId +
        "). The form is unchanged. Continue from the last page view.",
      progress: entry.answer.sourceId !== storedFactId,
    };
  }
}
