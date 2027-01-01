import type { AgentLoopModel } from "@nestor/agent-runtime";
import { refreshAnswers } from "../needs-you/refresh-answers";
import type { ApplyConversation } from "./apply-conversation";
import {
  noteSavedAnswerChanges,
  restartAnswerUpdates,
} from "./saved-answer-updates";

/** One turn of the model, with the saved-answer changes since the last one. */
export function createApplyModel(chat: ApplyConversation): AgentLoopModel {
  const { run } = chat;
  const { modelCallIds } = chat.input;
  return {
    chatWithTools: async (messages, tools, options) =>
      run.modelActivity.runModel(options, async () => {
        run.pageObservationFresh = false;
        if (chat.historyLength) await refreshAnswers(run);
        // Compaction moved the update positions.
        if (messages.length < chat.historyLength) restartAnswerUpdates(chat);
        chat.historyLength = messages.length;
        noteSavedAnswerChanges(chat, messages.length);
        const reply = await run.modelActivity.client.chatWithTools(
          messages.flatMap((message, index) => [
            message,
            ...chat.answerUpdates
              .filter((update) => update.after === index + 1)
              .map((update) => ({
                role: "user" as const,
                content: update.content,
              })),
          ]),
          tools,
          {
            ...options,
            conversationKey: `apply:${run.config.sources.profile.id}`,
            stableLeadBreakpoints: chat.turnFacts.stableLeadBreakpoints,
          },
        );
        // A model round-trip can span seconds while the page changes on its
        // own. Reuse stays strictly inside one uninterrupted tool turn.
        run.pageObservationFresh = false;
        run.appendOnlyHistory ||= reply.appendOnlyHistory === true;
        for (const call of reply.toolCalls ?? []) {
          const key = `${call.function.name}|${call.function.arguments}`;
          modelCallIds.set(key, [...(modelCallIds.get(key) ?? []), call.id]);
        }
        return reply;
      }),
  };
}
