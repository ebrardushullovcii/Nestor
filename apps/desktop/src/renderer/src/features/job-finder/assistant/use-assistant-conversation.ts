import type { AssistantNavigationDisplay } from "@nestor/contracts";
import { useRef, useState } from "react";
import {
  initialState,
  type AssistantConversationState,
  type ConversationAccess,
} from "./assistant-conversation-state";
import { useConversationActions } from "./use-conversation-actions";
import { useConversationEvents } from "./use-conversation-events";
import { useConversationHistory } from "./use-conversation-history";
import { useConversationReading } from "./use-conversation-reading";

export function useAssistantConversation(options: {
  onOpenRoute: (route: string) => Promise<AssistantNavigationDisplay> | void;
}) {
  const bridge =
    typeof window === "undefined" ? undefined : window.nestor?.assistant;
  const [state, setState] = useState<AssistantConversationState>(initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  // A user selection wins over a slow initial read or send acknowledgement.
  const selection = useRef(0);
  const selectedId = useRef<string | null>(null);
  const cursor = useRef(0);
  const onOpenRoute = useRef(options.onOpenRoute);
  onOpenRoute.current = options.onOpenRoute;

  const access: ConversationAccess = {
    bridge,
    stateRef,
    selection,
    selectedId,
    cursor,
    setState,
  };
  const { loadConversation, replayFromCursor, loadOlder, refreshStatus } =
    useConversationReading(access);
  useConversationEvents(access, {
    onOpenRoute,
    loadConversation,
    replayFromCursor,
  });
  const actions = useConversationActions(access, loadConversation);
  const history = useConversationHistory(access, loadConversation);
  return {
    state,
    selection: selection.current,
    available: Boolean(bridge),
    ...actions,
    ...history,
    loadOlder,
    refreshStatus,
    clearError: () => setState((current) => ({ ...current, error: null })),
  };
}
