import { type SessionHostContext } from "./session-host-state";
import {
  AssistantContextReferenceSchema,
  AssistantSendMessageInputSchema,
  type AssistantAnswerQuestionInput,
  type AssistantConversation,
  type AssistantMessage,
  type AssistantSendMessageInput,
  type AssistantSendMessageResult,
} from "@nestor/contracts";

export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length > 60
    ? `${clean.slice(0, 57).trimEnd()}…`
    : clean || "New chat";
}

export const sessionMessages = {
  // ---------------------------------------------------------------------------
  // Messages and turns
  // ---------------------------------------------------------------------------

  /**
   * Trusted ingress: only the IPC route for the app window calls this, so a
   * message here is one the person typed in the sidebar.
   */
  async sendMessage(
    rawInput: AssistantSendMessageInput,
  ): Promise<AssistantSendMessageResult> {
    const input = AssistantSendMessageInputSchema.parse(rawInput);
    let conversationId =
      input.conversationId ??
      (await this.repository.getCurrentConversationId());
    let conversation = conversationId
      ? await this.repository.getConversation(conversationId)
      : null;
    const archive = conversation?.status === "archived" ? conversation : null;
    if (!conversation || conversation.status === "archived") {
      conversation = await this.createConversation();
      conversationId = conversation.id;
      if (archive) await this.noteArchiveForNewChat(conversation.id, archive);
    }
    const id = conversation.id;
    const repeated = await this.repository.findMessageByClientId(
      id,
      input.clientMessageId,
    );
    if (repeated) {
      return {
        conversationId: id,
        message: repeated,
        steering: this.live.has(id),
        turnId: this.live.get(id)?.turn.id ?? null,
      };
    }
    const context = AssistantContextReferenceSchema.parse(input.context);
    const resultSetIds = await this.freezeContextLists(id, context);
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId: id,
      clientMessageId: input.clientMessageId,
      role: "user",
      origin: "sidebar",
      parts: [
        { type: "text", text: input.text },
        ...context.attachments.map((attachment) => ({
          type: "attachment" as const,
          attachment,
        })),
      ],
      turnId: null,
      context,
      contextResultSetIds: resultSetIds,
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation.lastMessageAt),
      updatedAt: null,
    };
    await this.repository.upsertMessage(message);
    await this.touchConversation(conversation, message, input.text);
    await this.emit(id, null, { type: "message_added", message });
    await this.repository.setCurrentConversationId(id);

    const live = this.live.get(id);
    if (live) {
      await this.repository.addPendingMessage(id, message.id);
      return {
        conversationId: id,
        message,
        steering: true,
        turnId: live.turn.id,
      };
    }
    const turn = await this.startTurn(id, message, "message");
    return {
      conversationId: id,
      message,
      steering: false,
      turnId: turn?.id ?? null,
    };
  },

  async answerQuestion(
    input: AssistantAnswerQuestionInput,
  ): Promise<AssistantSendMessageResult> {
    const page = await this.repository.listMessages(input.conversationId, {
      limit: 60,
    });
    let prompt: string | null = null;
    for (const message of page.messages) {
      const index = message.parts.findIndex(
        (part) =>
          part.type === "question" && part.questionId === input.questionId,
      );
      if (index < 0) continue;
      const part = message.parts[index]!;
      if (part.type !== "question") continue;
      prompt = part.prompt;
      const parts = [...message.parts];
      parts[index] = { ...part, status: "answered", answer: input.answer };
      const updated = { ...message, parts, updatedAt: this.now() };
      await this.repository.upsertMessage(updated);
      await this.emit(input.conversationId, null, {
        type: "message_updated",
        message: updated,
      });
    }
    return this.sendMessage({
      conversationId: input.conversationId,
      clientMessageId: input.clientMessageId,
      text: prompt
        ? `(Answer to "${prompt.slice(0, 200)}") ${input.answer}`
        : input.answer,
      context: input.context,
    });
  },

  async appendNotice(
    conversationId: string,
    turnId: string | null,
    kind: "compacted" | "continued" | "interrupted",
    text: string,
  ): Promise<void> {
    const conversation = await this.repository.getConversation(conversationId);
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId,
      clientMessageId: null,
      role: "assistant",
      origin: "host",
      parts: [{ type: "notice", kind, text }],
      turnId,
      context: null,
      contextResultSetIds: [],
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation?.lastMessageAt ?? null),
      updatedAt: null,
    };
    await this.repository.upsertMessage(message);
    if (conversation) await this.touchConversation(conversation, message, null);
    await this.emit(conversationId, turnId, { type: "message_added", message });
  },

  /**
   * A message typed while an archived chat was open starts a new chat; the
   * model is told what that archive still holds, so it does not deny it.
   */
  async noteArchiveForNewChat(
    conversationId: string,
    archive: AssistantConversation,
  ): Promise<void> {
    const { messages } = await this.repository.listMessages(archive.id, {
      limit: 200,
    });
    const pending = messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "proposal" && part.status === "pending"
          ? [part.summary]
          : [],
      ),
    );
    await this.repository.appendTranscript(conversationId, "archive_note", [
      {
        role: "user",
        content: `[Job Finder, not the person] The person wrote the next message while looking at the archived chat "${archive.title}". ${
          pending.length > 0
            ? `That archive still has ${pending.length} suggestion(s) waiting for their Apply or Dismiss: ${pending
                .slice(0, 8)
                .map((summary) => `"${summary}"`)
                .join(", ")}. They act on them in the archive.`
            : "It has no suggestions waiting."
        }`,
      },
    ]);
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "createConversation"
    | "createId"
    | "emit"
    | "freezeContextLists"
    | "live"
    | "monotonicNow"
    | "noteArchiveForNewChat"
    | "now"
    | "repository"
    | "sendMessage"
    | "startTurn"
    | "touchConversation"
  >
>;
