import type { AgentLoopMessage } from "@nestor/agent-runtime";
import {
  call,
  findLast,
  jsonOf,
  type ScriptedToolResult,
  type Step,
} from "./scripted-model-input";

export function planProfileAction({
  text,
  lower,
  last,
  resultCount,
  messages,
}: {
  text: string;
  lower: string;
  last: ScriptedToolResult | undefined;
  resultCount: number;
  messages: readonly AgentLoopMessage[];
}): Step | undefined {
  if (/^Copy my headline so I can paste it\.?$/iu.test(text)) {
    if (!last)
      return { toolCalls: [call("read_profile", { section: "basics" })] };
    if (resultCount === 1) {
      const data = jsonOf(last.content);
      const basics = (data?.basics ?? {}) as Record<string, unknown>;
      return {
        toolCalls: [
          call("action_write_clipboard_text", {
            text: typeof basics.headline === "string" ? basics.headline : "",
          }),
        ],
      };
    }
    return { content: "Your headline was copied." };
  }
  let match =
    /(?:change|set|update) my headline to\s+["“]?(.+?)["”]?\.?$/iu.exec(text);
  if (match) {
    if (!last) {
      return {
        toolCalls: [
          call("edit_profile", {
            summary: "Change the headline",
            operations: [
              {
                operation: "replace_identity_fields",
                value: { headline: match[1] },
              },
            ],
            status: "Changing your headline",
          }),
        ],
      };
    }
    return { content: `Done. Your headline is now "${match[1]}".` };
  }

  match = /(?:change|set|update) my summary to\s+["“]?(.+?)["”]?\.?$/iu.exec(
    text,
  );
  if (match) {
    if (!last) {
      return {
        toolCalls: [
          call("edit_profile", {
            summary: "Change the summary",
            operations: [
              {
                operation: "replace_professional_summary_fields",
                value: { fullSummary: match[1] },
              },
            ],
          }),
        ],
      };
    }
    return { content: "Done. I updated your summary." };
  }

  match = /add\s+(.+?)\s+to my (?:skills|target roles)/iu.exec(text);
  if (match) {
    const field = /target roles/iu.test(text) ? "targetRoles" : "skills";
    if (!last)
      return { toolCalls: [call("read_profile", { section: "basics" })] };
    if (last.name === "read_profile") {
      const data = jsonOf(last.content);
      const basics = (data?.basics ?? {}) as Record<string, unknown>;
      const current = Array.isArray(basics[field])
        ? (basics[field] as string[])
        : [];
      return {
        toolCalls: [
          call("edit_profile", {
            summary: `Add ${match[1]} to ${field === "skills" ? "skills" : "target roles"}`,
            operations: [
              {
                operation: "replace_profile_list_fields",
                value: { [field]: [...current, match[1]] },
              },
            ],
          }),
        ],
      };
    }
    return { content: `Added ${match[1]}.` };
  }

  return planProfileReadOrUndo(text, lower, last, messages);
}

function planProfileReadOrUndo(
  text: string,
  lower: string,
  last: ScriptedToolResult | undefined,
  messages: readonly AgentLoopMessage[],
): Step | undefined {
  if (/\bundo\b/iu.test(lower)) {
    const receiptId = findLast(messages, /"receiptId":"([^"]+)"/u);
    if (!last) {
      if (!receiptId)
        return {
          content: "There is no change of mine to undo in this conversation.",
        };
      return { toolCalls: [call("undo_change", { receiptId })] };
    }
    return {
      content: last.content
        .split("\n")[0]!
        .replace(/^Error \([^)]+\):\s*/u, ""),
    };
  }

  if (/what(?:'s| is) my headline/iu.test(text)) {
    if (!last)
      return { toolCalls: [call("read_profile", { section: "basics" })] };
    const data = jsonOf(last.content);
    const basics = (data?.basics ?? {}) as Record<string, unknown>;
    return {
      content: `Your headline is "${typeof basics.headline === "string" ? basics.headline : "not set"}".`,
    };
  }
}
