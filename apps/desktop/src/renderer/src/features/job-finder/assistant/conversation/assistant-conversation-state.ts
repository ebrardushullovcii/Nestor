import type {
  AssistantActivity,
  AssistantConversation,
  AssistantEvent,
  AssistantMessage,
  AssistantStatus,
  AssistantTaskPlan,
  AssistantTurn,
} from "@nestor/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { describeFailure } from "../../shared/notices/describe-failure";

/**
 * The sidebar's view of the main-owned conversation. It reads the
 * conversation, then follows events from a sequence cursor; a gap or a
 * reload replays from the cursor, so nothing is lost or shown twice.
 */

export interface AssistantConversationState {
  status: AssistantStatus | null;
  conversations: AssistantConversation[];
  conversationId: string | null;
  messages: AssistantMessage[];
  hasOlder: boolean;
  activeTurn: AssistantTurn | null;
  activity: AssistantActivity | null;
  draftText: string | null;
  progress: string[];
  stall: string | null;
  plans: AssistantTaskPlan[];
  pendingMessageIds: string[];
  error: string | null;
  loading: boolean;
}

export const initialState: AssistantConversationState = {
  status: null,
  conversations: [],
  conversationId: null,
  messages: [],
  hasOlder: false,
  activeTurn: null,
  activity: null,
  draftText: null,
  progress: [],
  stall: null,
  plans: [],
  pendingMessageIds: [],
  error: null,
  loading: true,
};

export function upsertMessage(
  messages: readonly AssistantMessage[],
  message: AssistantMessage,
): AssistantMessage[] {
  const index = messages.findIndex((entry) => entry.id === message.id);
  if (index >= 0) {
    const next = [...messages];
    next[index] = message;
    return next;
  }
  return [...messages, message].sort((left, right) =>
    left.createdAt === right.createdAt
      ? left.id.localeCompare(right.id)
      : left.createdAt.localeCompare(right.createdAt),
  );
}

export function describeError(error: unknown): string {
  return describeFailure(error, {
    action: "reach the assistant",
    unknownSentence: "Try again in a moment.",
  }).userMessage;
}

function updateConversationList(
  state: AssistantConversationState,
  event: AssistantEvent,
): AssistantConversationState | null {
  const payload = event.payload;
  if (payload.type === "conversation_updated") {
    const exists = state.conversations.some(
      (entry) => entry.id === payload.conversation.id,
    );
    return {
      ...state,
      conversations: exists
        ? state.conversations.map((entry) =>
            entry.id === payload.conversation.id ? payload.conversation : entry,
          )
        : [payload.conversation, ...state.conversations],
    };
  }
  if (payload.type === "conversation_deleted") {
    return {
      ...state,
      conversations: state.conversations.filter(
        (entry) => entry.id !== event.conversationId,
      ),
      ...(state.conversationId === event.conversationId
        ? {
            conversationId: null,
            messages: [],
            activeTurn: null,
            activity: null,
            draftText: null,
            hasOlder: false,
            progress: [],
            stall: null,
            plans: [],
            pendingMessageIds: [],
            error: null,
          }
        : {}),
    };
  }
  return null;
}

export function applyAssistantEvent(
  state: AssistantConversationState,
  event: AssistantEvent,
): AssistantConversationState {
  const list = updateConversationList(state, event);
  if (list) return list;
  if (event.conversationId !== state.conversationId) return state;
  const payload = event.payload;
  switch (payload.type) {
    case "message_added":
    case "message_updated":
      return {
        ...state,
        messages: upsertMessage(state.messages, payload.message),
        ...(payload.message.role === "assistant" &&
        payload.type === "message_added"
          ? { draftText: null }
          : {}),
        pendingMessageIds: state.pendingMessageIds.filter(
          (id) => id !== payload.message.id,
        ),
      };
    case "turn_updated":
      return updateTurn(state, payload.turn);
    case "text_delta":
      return { ...state, draftText: payload.text, stall: null };
    case "activity":
      // Ignore stale non-watch turn activity arriving after the turn settled.
      if (
        payload.activity !== null &&
        payload.activity.toolName !== "watch_run" &&
        state.activeTurn === null
      )
        return state;
      return { ...state, activity: payload.activity, stall: null };
    case "progress":
      return {
        ...state,
        progress: [...state.progress, payload.text].slice(-4),
        stall: null,
      };
    case "stall":
      return { ...state, stall: payload.text };
    case "plan_updated":
      return {
        ...state,
        plans:
          payload.plan.status === "active"
            ? [
                payload.plan,
                ...state.plans.filter((plan) => plan.id !== payload.plan.id),
              ]
            : state.plans.filter((plan) => plan.id !== payload.plan.id),
      };
    default:
      return state;
  }
}

export interface ConversationAccess {
  bridge: NonNullable<Window["nestor"]["assistant"]> | undefined;
  stateRef: RefObject<AssistantConversationState>;
  selection: RefObject<number>;
  selectedId: RefObject<string | null>;
  cursor: RefObject<number>;
  setState: Dispatch<SetStateAction<AssistantConversationState>>;
}

function updateTurn(
  state: AssistantConversationState,
  turn: AssistantTurn,
): AssistantConversationState {
  const running = turn.status === "running";
  return {
    ...state,
    activeTurn: running ? turn : null,
    ...(running
      ? {}
      : { activity: null, draftText: null, stall: null, progress: [] }),
    ...(running && state.activeTurn?.id !== turn.id
      ? { progress: [], stall: null }
      : {}),
  };
}
