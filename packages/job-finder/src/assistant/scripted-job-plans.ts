import {
  call,
  contextResultSet,
  jsonOf,
  type ScriptedToolResult,
  type Step,
} from "./scripted-model-input";

import type { AgentLoopToolCall } from "@nestor/agent-runtime";

function shortlist(ids: readonly number[]): AgentLoopToolCall {
  return call("move_jobs", { selection: { ids }, to: "shortlisted" });
}

export function planSearchOrShortlist(
  text: string,
  context: string,
  last: ScriptedToolResult | undefined,
): Step | undefined {
  let match = /(?:find|search for|look for)\s+(.+?)(?:\s+jobs?)?\.?$/iu.exec(
    text,
  );
  if (match && !/apply/iu.test(text)) {
    if (!last) {
      return {
        toolCalls: [call("start_search", { note: match[1] })],
      };
    }
    return {
      content: last.content.startsWith("Error")
        ? last.content.split("\n")[0]!
        : "I started the search. I will tell you what it finds when it ends.",
    };
  }

  match = /shortlist (?:the )?(?:top|first|best) (\d+)/iu.exec(text);
  if (match) {
    const count = Number(match[1]);
    if (!last)
      return {
        toolCalls: [call("list_jobs", { stage: "found", limit: count })],
      };
    if (last.name === "list_jobs") {
      const data = jsonOf(last.content);
      const ids = ((data?.rows as { id: number }[] | undefined) ?? [])
        .map((job) => job.id)
        .slice(0, count);
      if (ids.length === 0)
        return { content: "There are no found jobs to shortlist yet." };
      return { toolCalls: [shortlist(ids)] };
    }
    return { content: last.content.split("\n")[0]! };
  }

  if (/shortlist (?:these|this|them|it|the ones i ticked)/iu.test(text)) {
    const resultSet =
      contextResultSet(context, "Rows the person ticked") ??
      contextResultSet(context, "Whole filtered set");
    const focused = /Open job: (\S+)/u.exec(context)?.[1];
    if (!last) {
      if (resultSet)
        return {
          toolCalls: [
            call("read_result", { resultSetId: resultSet, limit: 50 }),
          ],
        };
      if (focused) return { toolCalls: [shortlist([Number(focused)])] };
      return { content: "Which jobs? Select them on Find jobs first." };
    }
    if (last.name === "read_result") {
      const data = jsonOf(last.content);
      const ids = ((data?.items as { id: string }[] | undefined) ?? []).map(
        (item) => Number(item.id),
      );
      return { toolCalls: [shortlist(ids)] };
    }
    return { content: last.content.split("\n")[0]! };
  }
}

export function planApply(
  text: string,
  lower: string,
  context: string,
  last: ScriptedToolResult | undefined,
): Step | undefined {
  if (/\bapply\b/iu.test(lower)) {
    const send =
      /\bsend\b/iu.test(lower) &&
      !/i'?ll send|i will send|don'?t send/iu.test(lower);
    const prepareOnly =
      /i'?ll send|i will send|prepare (?:only|them)|don'?t send/iu.test(lower);
    const resultSet =
      contextResultSet(context, "Rows the person ticked") ??
      contextResultSet(context, "Whole filtered set");
    const focused = /Open job: (\S+)/u.exec(context)?.[1];
    if (!last) {
      return {
        toolCalls: [
          call("record_instruction", {
            action: send
              ? "prepare_and_send"
              : prepareOnly
                ? "prepare"
                : "apply_saved_mode",
            ...(resultSet
              ? { resultSetId: resultSet }
              : { jobIds: focused ? [focused] : [] }),
            quote: text.slice(0, 500),
          }),
        ],
      };
    }
    if (last.name === "record_instruction") {
      const data = jsonOf(last.content);
      const jobIds = (data?.jobIds as string[] | undefined) ?? [];
      if (jobIds.length === 0) return { content: last.content.split("\n")[0]! };
      return {
        toolCalls: [
          call("apply_to_jobs", { selection: { ids: jobIds.map(Number) } }),
        ],
      };
    }
    return { content: last.content.split("\n")[0]! };
  }
}
