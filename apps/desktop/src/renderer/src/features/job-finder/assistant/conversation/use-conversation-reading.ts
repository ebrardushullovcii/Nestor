import { useCallback, useRef } from "react";
import type { ConversationAccess } from "./assistant-conversation-state";
import {
  applyAssistantEvent,
  describeError,
} from "./assistant-conversation-state";
import { restoreCardReviews } from "../answers/card-review";

export function useConversationReading(access: ConversationAccess) {
  const { bridge, stateRef, selection, selectedId, cursor, setState } = access;
  const replaying = useRef(false);
  const loadingOlder = useRef(new Set<string>());
  const loadConversation = useCallback(
    async (conversationId: string | null, request = selection.current) => {
      if (!bridge || request !== selection.current) return;
      if (!conversationId) {
        cursor.current = 0;
        selectedId.current = null;
        setState((current) => ({
          ...current,
          conversationId: null,
          messages: [],
          activeTurn: null,
          activity: null,
          draftText: null,
          plans: [],
          progress: [],
          stall: null,
          hasOlder: false,
          pendingMessageIds: [],
          error: null,
          loading: false,
        }));
        return;
      }
      try {
        const view = await bridge.readConversation({ conversationId });
        if (request !== selection.current) return;
        restoreCardReviews(view);
        cursor.current = view.lastSequence;
        selectedId.current = conversationId;
        setState((current) => {
          const loaded =
            view.conversation?.id === conversationId ? view.conversation : null;
          const exists =
            loaded !== null &&
            current.conversations.some((entry) => entry.id === loaded.id);
          return {
            ...current,
            ...(loaded
              ? {
                  conversations: exists
                    ? current.conversations.map((entry) =>
                        entry.id === loaded.id ? loaded : entry,
                      )
                    : [loaded, ...current.conversations],
                }
              : {}),
            conversationId,
            messages: view.messages,
            hasOlder: view.hasOlderMessages,
            activeTurn: view.activeTurn,
            activity: view.activity,
            draftText: view.draftText,
            plans: view.plans,
            pendingMessageIds: view.pendingMessageIds,
            progress: [],
            stall: null,
            error: null,
            loading: false,
          };
        });
      } catch (error) {
        if (request !== selection.current) return;
        setState((current) => ({
          ...current,
          error: describeError(error),
          loading: false,
        }));
      }
    },
    [bridge],
  );

  const replayFromCursor = useCallback(async () => {
    const conversationId = stateRef.current.conversationId;
    const request = selection.current;
    if (!bridge || !conversationId || replaying.current) return;
    replaying.current = true;
    try {
      const result = await bridge.replayEvents({
        conversationId,
        afterSequence: cursor.current,
      });
      if (
        request !== selection.current ||
        conversationId !== stateRef.current.conversationId
      )
        return;
      if (result.reset) {
        await loadConversation(conversationId, request);
        return;
      }
      for (const event of result.events) {
        cursor.current = Math.max(cursor.current, event.sequence);
        setState((current) => applyAssistantEvent(current, event));
      }
    } finally {
      replaying.current = false;
    }
  }, [bridge, loadConversation]);

  const loadOlder = useCallback(async () => {
    const current = stateRef.current;
    if (!bridge || !current.conversationId || !current.hasOlder) return;
    const conversationId = current.conversationId;
    if (loadingOlder.current.has(conversationId)) return;
    const oldest = current.messages[0];
    if (!oldest) return;
    loadingOlder.current.add(conversationId);
    try {
      const view = await bridge.readConversation({
        conversationId,
        beforeMessageId: oldest.id,
      });
      if (stateRef.current.conversationId !== conversationId) return;
      restoreCardReviews(view);
      setState((previous) => {
        if (previous.conversationId !== conversationId) return previous;
        const existingIds = new Set(
          previous.messages.map((message) => message.id),
        );
        return {
          ...previous,
          messages: [
            ...view.messages.filter((message) => !existingIds.has(message.id)),
            ...previous.messages,
          ],
          hasOlder: view.hasOlderMessages,
          error: null,
        };
      });
    } catch (error) {
      setState((previous) =>
        previous.conversationId === conversationId
          ? { ...previous, error: describeError(error) }
          : previous,
      );
    } finally {
      loadingOlder.current.delete(conversationId);
    }
  }, [bridge]);

  const refreshStatus = useCallback(async () => {
    if (!bridge) return;
    const status = await bridge.getStatus().catch(() => null);
    if (status) setState((current) => ({ ...current, status }));
  }, [bridge]);

  return { loadConversation, replayFromCursor, loadOlder, refreshStatus };
}
