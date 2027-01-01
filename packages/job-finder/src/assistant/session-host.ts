import {
  type AssistantSessionHostOptions,
  SessionHostState,
} from "./session-state/session-host-state";
import { sessionBrowser } from "./session-state/session-browser";
import { sessionToolOperations } from "./turns/session-tool-operations";
import { sessionConversations } from "./session-state/session-conversations";
import { sessionMessages } from "./session-state/session-messages";
import { sessionCancellation } from "./session-state/session-cancellation";
import { sessionTurnContext } from "./turns/session-turn-context";
import { sessionTurn } from "./turns/session-turn";
import { sessionTurnEvents } from "./turns/session-turn-events";
import { sessionPersistence } from "./session-state/session-persistence";
import { sessionRunWatches } from "./run-progress/session-run-watches";
import { sessionRunContinuation } from "./run-progress/session-run-continuation";
import { sessionChanges } from "./session-state/session-changes";
import { sessionRecovery } from "./session-state/session-recovery";
import { sessionResultSets } from "./session-state/session-result-sets";
import {
  type AssistantNavigationAcknowledgment,
  type AssistantAnswerQuestionInput,
  type AssistantCardReview,
  type AssistantConversation,
  type AssistantConversationList,
  type AssistantConversationView,
  type AssistantMentionCandidate,
  type AssistantMessage,
  type AssistantReadConversationInput,
  type AssistantReplayEventsInput,
  type AssistantReplayEventsResult,
  type AssistantResolveProposalInput,
  type AssistantSendMessageInput,
  type AssistantSendMessageResult,
  type AssistantStatus,
  type AssistantUndoChangeResult,
} from "@nestor/contracts";

export type {
  AssistantModelHandle,
  AssistantModelResolution,
} from "./session-state/session-host-state";

/**
 * The assistant session host (ADR 0037).
 *
 * The main process owns every conversation: navigating, hiding the sidebar
 * or reloading the renderer never ends a running turn. The renderer sends
 * typed commands and replays events from a sequence cursor. One turn runs
 * per conversation; messages sent meanwhile are read at the next tool
 * boundary. Stop aborts the model call, cancels running tools through their
 * own signals, fences later writes and reaches the runs the turn started.
 */
export class AssistantSessionHost {
  private readonly session;

  constructor(options: AssistantSessionHostOptions) {
    this.session = Object.assign(new SessionHostState(options), {
      ...sessionBrowser,
      ...sessionToolOperations,
      ...sessionConversations,
      ...sessionMessages,
      ...sessionCancellation,
      ...sessionTurn,
      ...sessionTurnContext,
      ...sessionTurnEvents,
      ...sessionPersistence,
      ...sessionRunWatches,
      ...sessionRunContinuation,
      ...sessionChanges,
      ...sessionRecovery,
      ...sessionResultSets,
    });
  }

  acknowledgeNavigation(input: AssistantNavigationAcknowledgment): void {
    return this.session.acknowledgeNavigation(input);
  }

  // ---------------------------------------------------------------------------
  // Status, conversations
  // ---------------------------------------------------------------------------
  getStatus(): AssistantStatus {
    return this.session.getStatus();
  }

  listConversations(): Promise<AssistantConversationList> {
    return this.session.listConversations();
  }

  createConversation(): Promise<AssistantConversation> {
    return this.session.createConversation();
  }

  selectConversation(conversationId: string): Promise<void> {
    return this.session.selectConversation(conversationId);
  }

  saveCardReview(input: AssistantCardReview): Promise<void> {
    return this.session.saveCardReview(input);
  }

  readConversation(
    input: AssistantReadConversationInput,
  ): Promise<AssistantConversationView> {
    return this.session.readConversation(input);
  }

  replayEvents(
    input: AssistantReplayEventsInput,
  ): Promise<AssistantReplayEventsResult> {
    return this.session.replayEvents(input);
  }

  deleteConversation(conversationId: string): Promise<void> {
    return this.session.deleteConversation(conversationId);
  }

  // ---------------------------------------------------------------------------
  // Messages and turns
  // ---------------------------------------------------------------------------

  /**
   * Trusted ingress: only the IPC route for the app window calls this, so a
   * message here is one the person typed in the sidebar.
   */
  sendMessage(
    rawInput: AssistantSendMessageInput,
  ): Promise<AssistantSendMessageResult> {
    return this.session.sendMessage(rawInput);
  }

  answerQuestion(
    input: AssistantAnswerQuestionInput,
  ): Promise<AssistantSendMessageResult> {
    return this.session.answerQuestion(input);
  }

  stop(conversationId: string, reason?: string): Promise<void> {
    return this.session.stop(conversationId, reason);
  }

  /** Called by the host whenever the workspace changed. */
  notifyWorkspaceChanged(): void {
    return this.session.notifyWorkspaceChanged();
  }

  /**
   * A question the chat asked about a Needs you step closes when that step
   * is settled anywhere else (the Needs you screen, the page itself), so
   * the chat never shows as open what the record says is done. The model is
   * told on its next turn.
   */
  closeQuestionsAnsweredElsewhere(): Promise<void> {
    return this.session.closeQuestionsAnsweredElsewhere();
  }

  checkWatches(): Promise<void> {
    return this.session.checkWatches();
  }

  // ---------------------------------------------------------------------------
  // Proposals and undo
  // ---------------------------------------------------------------------------
  resolveProposal(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage> {
    return this.session.resolveProposal(input);
  }

  undoChange(
    conversationId: string,
    receiptId: string,
    context?: AssistantMessage["context"],
  ): Promise<AssistantUndoChangeResult> {
    return this.session.undoChange(conversationId, receiptId, context);
  }

  // ---------------------------------------------------------------------------
  // Mentions, search
  // ---------------------------------------------------------------------------
  searchMentions(query: string): Promise<AssistantMentionCandidate[]> {
    return this.session.searchMentions(query);
  }

  // ---------------------------------------------------------------------------
  // Recovery, migration, shutdown
  // ---------------------------------------------------------------------------

  /**
   * After a restart: turns that were running are marked interrupted, runs a
   * conversation waited on are watched again, and messages accepted but not
   * yet read start their turn. Nothing uncertain is replayed.
   */
  recover(): Promise<void> {
    return this.session.recover();
  }

  shutdown(): Promise<void> {
    return this.session.shutdown();
  }
}
