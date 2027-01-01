import type { AssistantNavigationDisplay } from "@nestor/contracts";
import type { RefObject } from "react";
import { useEffect } from "react";
import { afterFirstScreen } from "../../shared/layout/after-first-screen";
import type { ConversationAccess } from "./assistant-conversation-state";
import {
  applyAssistantEvent,
  describeError,
} from "./assistant-conversation-state";
import { forgetAnswerReviews } from "../answers/suggested-answer-draft";

export function useConversationEvents(
  access: ConversationAccess,
  options: {
    onOpenRoute: RefObject<
      (route: string) => Promise<AssistantNavigationDisplay> | void
    >;
    loadConversation: (id: string | null, request?: number) => Promise<void>;
    replayFromCursor: () => Promise<void>;
  },
) {
  const { bridge, stateRef, selection, selectedId, setState } = access;
  const { onOpenRoute, loadConversation, replayFromCursor } = options;
  const { cursor } = access;
  useEffect(() => {
    if (!bridge) {
      setState((current) => ({ ...current, loading: false }));
      return undefined;
    }
    let disposed = false;
    const initialSelection = selection.current;
    const unsubscribe = bridge.onEvent((event) => {
      if (event.payload.type === "conversation_deleted") {
        forgetAnswerReviews(event.conversationId);
        if (event.conversationId === stateRef.current.conversationId) {
          selection.current++;
          selectedId.current = null;
        }
      }
      if (
        event.payload.type === "open_route" &&
        event.conversationId === stateRef.current.conversationId
      ) {
        const requestId = event.payload.navigationRequestId;
        if (requestId) {
          void Promise.resolve(onOpenRoute.current(event.payload.route))
            .then((display) => {
              if (display)
                return bridge.acknowledgeNavigation({
                  ...display,
                  conversationId: event.conversationId,
                  navigationRequestId: requestId,
                });
              return undefined;
            })
            .catch(() => undefined);
        } else
          void Promise.resolve(onOpenRoute.current(event.payload.route)).catch(
            () => undefined,
          );
      }
      if (event.sequence === 0) {
        // Live-only conversation_updated (sequence 0) is emitted by
        // selectConversation(id): sync any already-mounted sidebar to the
        // newly selected thread and reload its transcript and header.
        if (
          event.payload.type === "conversation_updated" &&
          event.conversationId !== selectedId.current &&
          event.conversationId !== stateRef.current.conversationId
        ) {
          const request = ++selection.current;
          selectedId.current = event.conversationId;
          setState((current) => applyAssistantEvent(current, event));
          void loadConversation(event.conversationId, request);
          return;
        }
        setState((current) => applyAssistantEvent(current, event));
        return;
      }
      if (event.conversationId === stateRef.current.conversationId) {
        if (event.sequence <= cursor.current) return;
        if (event.sequence > cursor.current + 1 && cursor.current > 0) {
          void replayFromCursor();
          return;
        }
        cursor.current = event.sequence;
      }
      setState((current) => applyAssistantEvent(current, event));
    });
    // The first read makes main load the Assistant; it waits for the
    // first screen so launch is not held behind it.
    afterFirstScreen(
      () =>
        void (async () => {
          try {
            if (disposed) return;
            const [status, list] = await Promise.all([
              bridge.getStatus(),
              bridge.listConversations(),
            ]);
            if (disposed) return;
            setState((current) => ({
              ...current,
              status,
              conversations: list.conversations,
            }));
            const current = list.conversations.find(
              (entry) =>
                entry.id === list.currentConversationId &&
                entry.status === "active",
            );
            await loadConversation(current?.id ?? null, initialSelection);
          } catch (error) {
            if (!disposed) {
              setState((current) => ({
                ...current,
                error: describeError(error),
                loading: false,
              }));
            }
          }
        })(),
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [bridge, loadConversation, replayFromCursor]);
}
