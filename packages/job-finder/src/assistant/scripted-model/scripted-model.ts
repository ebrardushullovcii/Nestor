import { call, jsonOf, type Step } from "./scripted-model-input";
import { planProfileAction } from "./scripted-profile-plans";
import { planApply, planSearchOrShortlist } from "./scripted-job-plans";
import { planResumeEdit } from "./scripted-resume-plans";
import type {
  AgentLoopMessage,
  ConversationModel,
} from "@nestor/agent-runtime";
import { AssistantJobListPageSchema } from "@nestor/contracts";

/**
 * A deterministic stand-in for the sidebar's model, used when no live AI is
 * configured for tests and by the eval lane's regression runs. It handles a
 * fixed set of phrasings with real tool calls so the whole path (tools,
 * receipts, grants, background runs, events) runs without a network. It is
 * never offered as a product model.
 */

function stripContext(text: string): string {
  return text.replace(/<context>[\s\S]*?(?:<\/context>|$)/gu, "").trim();
}

function lastPersonText(messages: readonly AgentLoopMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && !message.content.startsWith("[Summary of")) {
      return stripContext(message.content).replace(
        /^\[New message from the person while you were working\]\s*/u,
        "",
      );
    }
  }
  return "";
}

function lastContextBlock(messages: readonly AgentLoopMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user") {
      const match = /<context>([\s\S]*?)<\/context>/u.exec(message.content);
      if (match) return match[1] ?? "";
    }
  }
  return "";
}

/** Tool results since the person's last message, newest last. */
function toolResultsThisTurn(messages: readonly AgentLoopMessage[]): {
  name: string;
  content: string;
}[] {
  const names = new Map<string, string>();
  const results: { name: string; content: string }[] = [];
  let lastUser = -1;
  messages.forEach((message, index) => {
    if (message.role === "user") lastUser = index;
  });
  messages.forEach((message, index) => {
    if (message.role === "assistant" && message.toolCalls) {
      for (const toolCall of message.toolCalls) {
        names.set(toolCall.id, toolCall.function.name);
      }
    }
    if (message.role === "tool" && index > lastUser) {
      results.push({
        name: names.get(message.toolCallId) ?? "",
        content: message.content,
      });
    }
  });
  return results;
}

function plan(messages: readonly AgentLoopMessage[]): Step {
  const text = lastPersonText(messages);
  const lower = text.toLowerCase();
  const results = toolResultsThisTurn(messages);
  const last = results.at(-1);
  const context = lastContextBlock(messages);

  if (/Has a resume been written for my shortlisted/iu.test(text)) {
    if (!last)
      return {
        toolCalls: [call("list_jobs", { stage: "shortlisted", limit: 10 })],
      };
    const data = AssistantJobListPageSchema.safeParse(jsonOf(last.content));
    return {
      content:
        data.success &&
        data.data.rows.some((row) => row.resumeStatus === "to_review")
          ? "Your resume draft is ready to review."
          : "No resume has been written yet.",
    };
  }
  if (/show my shortlisted jobs/iu.test(text)) {
    if (!last)
      return {
        toolCalls: [call("list_jobs", { stage: "shortlisted", limit: 10 })],
      };
    return { content: "Here are your shortlisted jobs." };
  }

  // Job Finder's own note about a finished run.
  if (/^\[Job Finder, not the person\]/u.test(text)) {
    if (
      results.length === 0 &&
      /checklist/iu.test(text) &&
      /search/iu.test(text)
    ) {
      return { toolCalls: [call("list_jobs", { stage: "found", limit: 5 })] };
    }
    return {
      content: text
        .replace(/^\[Job Finder, not the person\]\s*/u, "")
        .split("\n")[0]!
        .slice(0, 400),
    };
  }

  const action =
    planProfileAction({
      text,
      lower,
      last,
      resultCount: results.length,
      messages,
    }) ??
    planSearchOrShortlist(text, context, last) ??
    planApply(text, lower, context, last) ??
    planResumeEdit(lower, context, last);
  if (action) return action;

  if (/what(?:'s| is) blocking|needs me|needs you/iu.test(lower)) {
    if (!last) return { toolCalls: [call("list_needs_you", {})] };
    return { content: last.content.split("\n")[0]! };
  }

  if (
    /where (?:do|does) .*stand|summary of my search|how am i doing/iu.test(
      lower,
    )
  ) {
    if (!last) return { toolCalls: [call("get_workspace_summary", {})] };
    return { content: last.content.split("\n")[0]! };
  }

  return {
    content:
      "I can change your profile, work on resumes, find and shortlist jobs, and prepare or send applications. The live AI is switched off in this test build, so I only follow a few fixed phrasings.",
  };
}

export function createScriptedAssistantModel(
  options: {
    /** Simulated time per model call, to exercise progress and Stop. */
    delayMs?: number;
  } = {},
): ConversationModel {
  return {
    async chatWithTools(messages, _tools, callOptions) {
      if (options.delayMs) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, options.delayMs);
          callOptions?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      }
      callOptions?.signal?.throwIfAborted();
      const step = plan(messages);
      callOptions?.onStreamEvent?.({ type: "attempt_started", attempt: 0 });
      if (step.content) {
        for (const chunk of step.content.match(/.{1,24}/gsu) ?? []) {
          callOptions?.onStreamEvent?.({ type: "text_delta", text: chunk });
        }
      }
      return {
        ...(step.content ? { content: step.content } : {}),
        ...(step.toolCalls ? { toolCalls: step.toolCalls } : {}),
        usage: {
          inputTokens: Math.ceil(
            messages.reduce((sum, message) => sum + message.content.length, 0) /
              3.6,
          ),
          outputTokens: Math.ceil((step.content?.length ?? 40) / 3.6),
          cachedInputTokens: 0,
          reasoningTokens: 0,
        },
        finishReason: step.toolCalls ? "tool_calls" : "stop",
      };
    },
  };
}
