import { hashArguments } from "../session-state/session-operation-identity";
import { type LiveTurn, type SessionHostContext } from "../session-state/session-host-state";
import { type AssistantMessagePart } from "@nestor/contracts";
import { type AssistantTurnSession } from "./tool-kit";
import { captureLinkedNeed } from "../actions/remembered-need-lookup";

export function turnProgressTools(
  this: Pick<
    SessionHostContext,
    | "watch"
    | "repository"
    | "createId"
    | "now"
    | "linkedQuestions"
    | "ports"
    | "emit"
    | "log"
    | "searchConversation"
    | "profileReadDone"
  >,
  live: LiveTurn,
  conversationId: string,
): Pick<
  AssistantTurnSession,
  | "watchRun"
  | "askQuestion"
  | "reportProgress"
  | "reportGap"
  | "searchConversation"
  | "firstProfileRead"
> {
  return {
    watchRun: async (run, note, options) => {
      const follow = options?.follow === true;
      // Stop cancels what this turn started, never what it only follows.
      if (!follow) live.runsStarted.push(run);
      await this.watch({
        conversationId,
        run,
        note,
        sourceMessageId: live.sourceMessage?.id ?? null,
        turnId: live.turn.id,
        resumed: options?.resumed === true,
        follow,
      });
    },
    askQuestion: async (prompt, options, needsYouRequestId) => {
      const cleanOptions = options.slice(0, 8);
      const normalizedRequestId = needsYouRequestId?.trim() || null;
      const normalizedPrompt = prompt
        .replace(/\s+/gu, " ")
        .trim()
        .toLowerCase();
      const optionsSignature = JSON.stringify(cleanOptions);
      const matchesQuestion = (
        part: AssistantMessagePart,
      ): part is Extract<AssistantMessagePart, { type: "question" }> => {
        if (part.type !== "question" || part.status !== "open") return false;
        if (
          normalizedRequestId &&
          part.needsYouRequestId?.trim() === normalizedRequestId
        ) {
          return true;
        }
        return (
          part.prompt.replace(/\s+/gu, " ").trim().toLowerCase() ===
            normalizedPrompt &&
          JSON.stringify(part.options) === optionsSignature
        );
      };
      const existingInTurn = live.outputs.parts.find(matchesQuestion);
      if (existingInTurn) return existingInTurn.questionId;
      const recent = await this.repository.listMessages(conversationId, {
        limit: 40,
      });
      for (let i = recent.messages.length - 1; i >= 0; i -= 1) {
        const message = recent.messages[i]!;
        if (message.role !== "assistant") continue;
        const existing = message.parts.find(matchesQuestion);
        if (existing) return existing.questionId;
      }
      const questionId = this.createId("assistant_question");
      live.outputs.parts.push({
        type: "question",
        questionId,
        prompt,
        options: cleanOptions,
        status: "open",
        answer: null,
        needsYouRequestId: normalizedRequestId,
      });
      if (normalizedRequestId) {
        const needId = Number(normalizedRequestId);
        const askedAt = this.now();
        this.linkedQuestions.set(`${conversationId}:${questionId}`, {
          conversationId,
          questionId,
          requestId: normalizedRequestId,
          // Once answered the step is gone; keep its exact identity, scope
          // and pre-existing saved-answer baseline so we only report an
          // answer that was actually saved for this settled question.
          need:
            Number.isSafeInteger(needId) && needId > 0
              ? captureLinkedNeed(this.ports, needId, askedAt)
              : undefined,
        });
      }
      return questionId;
    },
    reportProgress: async (text) => {
      await this.emit(conversationId, live.turn.id, {
        type: "progress",
        text,
      });
    },
    reportGap: async (text) => {
      this.log(`Assistant capability gap: ${text}`);
      await this.repository.upsertOperation({
        id: this.createId("assistant_gap"),
        conversationId,
        turnId: live.turn.id,
        toolName: "report_missing_capability",
        argumentsHash: hashArguments(text),
        status: "committed",
        resultSummary: text.slice(0, 2_000),
        receiptId: null,
        run: null,
        startedAt: this.now(),
        endedAt: this.now(),
      });
    },
    searchConversation: (query, limit) =>
      this.searchConversation(conversationId, query, limit),
    firstProfileRead: () => {
      if (this.profileReadDone.has(conversationId))
        return Promise.resolve(false);
      this.profileReadDone.add(conversationId);
      return Promise.resolve(true);
    },
  };
}
