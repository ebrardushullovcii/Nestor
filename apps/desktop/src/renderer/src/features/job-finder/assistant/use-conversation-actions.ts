import type { AssistantContextReference } from "@nestor/contracts";
import { useCallback } from "react";
import type { ConversationAccess } from "./assistant-conversation-state";
import { describeError, upsertMessage } from "./assistant-conversation-state";

export function useConversationActions(
  access: ConversationAccess,
  loadConversation: (id: string | null, request?: number) => Promise<void>,
) {
  const { bridge, stateRef, selection, selectedId, setState } = access;
  const send = useCallback(
    async (input: {
      text: string;
      captureContext: () => Promise<AssistantContextReference>;
    }): Promise<boolean> => {
      if (!bridge) return false;
      const request = selection.current;
      const { conversationId } = stateRef.current;
      const clientMessageId = `client_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      try {
        const context = await input.captureContext();
        // Null means "current" to main. Never resolve that against a
        // different chat, or recreate a chat deleted during capture.
        if (
          request !== selection.current &&
          (!conversationId ||
            !stateRef.current.conversations.some(
              (entry) => entry.id === conversationId,
            ))
        )
          return false;
        const result = await bridge.sendMessage({
          conversationId,
          clientMessageId,
          text: input.text,
          context,
        });
        if (request !== selection.current) {
          // Main remembers the last send. Keep the person's later choice
          // on restart too, without loading the old transcript here.
          const selected = selectedId.current;
          if (selected && selected !== result.conversationId)
            await bridge.selectConversation(selected).catch(() => undefined);
          return true;
        }
        if (result.conversationId !== stateRef.current.conversationId) {
          await loadConversation(result.conversationId, request);
        } else {
          setState((current) => ({
            ...current,
            messages: upsertMessage(current.messages, result.message),
            pendingMessageIds: result.steering
              ? [...current.pendingMessageIds, result.message.id]
              : current.pendingMessageIds,
            error: null,
          }));
        }
        return true;
      } catch (error) {
        if (request === selection.current)
          setState((current) => ({ ...current, error: describeError(error) }));
        return false;
      }
    },
    [bridge, loadConversation],
  );

  const stop = useCallback(async () => {
    const conversationId = stateRef.current.conversationId;
    if (!bridge || !conversationId) return;
    await bridge.stop(conversationId).catch(() => undefined);
  }, [bridge]);

  const undo = useCallback(
    async (
      receiptId: string,
      context?: AssistantContextReference,
    ): Promise<string | null> => {
      const conversationId = stateRef.current.conversationId;
      if (!bridge || !conversationId) return null;
      try {
        const result = await bridge.undoChange({
          conversationId,
          receiptId,
          context,
        });
        return result.message;
      } catch (error) {
        return describeError(error);
      }
    },
    [bridge],
  );

  const resolveProposal = useCallback(
    async (input: {
      messageId: string;
      proposalId: string;
      action: "accept" | "reject";
    }) => {
      const conversationId = stateRef.current.conversationId;
      if (!bridge || !conversationId) return;
      try {
        const message = await bridge.resolveProposal({
          conversationId,
          ...input,
          itemIds: [],
        });
        setState((current) => ({
          ...current,
          messages: upsertMessage(current.messages, message),
        }));
      } catch (error) {
        setState((current) => ({ ...current, error: describeError(error) }));
      }
    },
    [bridge],
  );

  const answerQuestion = useCallback(
    async (input: {
      questionId: string;
      answer: string;
      context: AssistantContextReference;
    }) => {
      const conversationId = stateRef.current.conversationId;
      if (!bridge || !conversationId) return;
      try {
        const result = await bridge.answerQuestion({
          conversationId,
          questionId: input.questionId,
          answer: input.answer,
          clientMessageId: `client_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          context: input.context,
        });
        setState((current) => ({
          ...current,
          messages: upsertMessage(current.messages, result.message),
        }));
      } catch (error) {
        setState((current) => ({ ...current, error: describeError(error) }));
      }
    },
    [bridge],
  );

  return { send, stop, undo, resolveProposal, answerQuestion };
}
