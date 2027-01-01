import type { AssistantConversation } from "@nestor/contracts";
import { useCallback } from "react";
import type { ConversationAccess } from "./assistant-conversation-state";
import { describeError } from "./assistant-conversation-state";
import { forgetAnswerReviews } from "../answers/suggested-answer-draft";

export function useConversationHistory(
  access: ConversationAccess,
  loadConversation: (id: string | null, request?: number) => Promise<void>,
) {
  const { bridge, stateRef, selection, selectedId, setState } = access;
  const newChat = useCallback(async () => {
    if (!bridge) return;
    // One empty chat at a time: "New chat" from an unused chat stays there,
    // and an unused chat already in the history is reopened, instead of
    // saving another identical "New chat · Empty" entry.
    const now = stateRef.current;
    const isEmpty = (entry: AssistantConversation) =>
      entry.status === "active" && entry.messageCount === 0;
    const current = now.conversations.find(
      (entry) => entry.id === now.conversationId,
    );
    if (current && isEmpty(current) && now.messages.length === 0) return;
    const unused = now.conversations.find(
      (entry) => entry.id !== now.conversationId && isEmpty(entry),
    );
    if (unused) {
      const request = ++selection.current;
      selectedId.current = unused.id;
      await bridge.selectConversation(unused.id).catch(() => undefined);
      await loadConversation(unused.id, request);
      return;
    }
    const request = ++selection.current;
    selectedId.current = null;
    try {
      const conversation = await bridge.createConversation();
      if (request !== selection.current) return;
      selectedId.current = conversation.id;
      setState((current) => ({
        ...current,
        conversations: [
          conversation,
          ...current.conversations.filter(
            (entry) => entry.id !== conversation.id,
          ),
        ],
      }));
      await loadConversation(conversation.id, request);
    } catch (error) {
      if (request !== selection.current) return;
      setState((current) => ({ ...current, error: describeError(error) }));
    }
  }, [bridge, loadConversation]);

  const selectConversation = useCallback(
    async (conversationId: string) => {
      if (!bridge) return;
      const request = ++selection.current;
      selectedId.current = conversationId;
      await bridge.selectConversation(conversationId).catch(() => undefined);
      await loadConversation(conversationId, request);
    },
    [bridge, loadConversation],
  );

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      if (!bridge) return;
      if (stateRef.current.conversationId === conversationId) {
        selection.current++;
        selectedId.current = null;
      }
      const request = selection.current;
      await bridge.deleteConversation(conversationId);
      forgetAnswerReviews(conversationId);
      setState((current) => ({
        ...current,
        conversations: current.conversations.filter(
          (entry) => entry.id !== conversationId,
        ),
      }));
      if (stateRef.current.conversationId === conversationId)
        await loadConversation(null, request);
    },
    [bridge, loadConversation],
  );

  return { newChat, selectConversation, deleteConversation };
}
