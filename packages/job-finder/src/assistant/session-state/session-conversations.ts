import { textOf } from "../turns/session-turn-context";
import { type SessionHostContext } from "./session-host-state";
import {
  type AssistantCardReview,
  type AssistantConversation,
  type AssistantConversationList,
  type AssistantConversationView,
  type AssistantMentionCandidate,
  type AssistantReadConversationInput,
  type AssistantReplayEventsInput,
  type AssistantReplayEventsResult,
  type AssistantStatus,
} from "@nestor/contracts";

export const sessionConversations = {
  // ---------------------------------------------------------------------------
  // Status, conversations
  // ---------------------------------------------------------------------------
  getStatus(): AssistantStatus {
    const resolution = this.options.resolveModel();
    return resolution.kind === "ready"
      ? {
          available: true,
          detail: null,
          model: resolution.handle.name,
          scripted: resolution.handle.scripted,
        }
      : {
          available: false,
          detail: resolution.detail,
          model: null,
          scripted: false,
        };
  },

  async listConversations(): Promise<AssistantConversationList> {
    const conversations = await this.repository.listConversations();
    return {
      conversations,
      currentConversationId: await this.repository.getCurrentConversationId(),
    };
  },

  async createConversation(): Promise<AssistantConversation> {
    const now = this.now();
    const conversation: AssistantConversation = {
      id: this.createId("assistant_conversation"),
      title: "New chat",
      status: "active",
      source: "assistant",
      jobId: null,
      createdAt: now,
      updatedAt: now,
      lastMessageAt: null,
      messageCount: 0,
    };
    await this.repository.upsertConversation(conversation);
    await this.repository.setCurrentConversationId(conversation.id);
    await this.emit(conversation.id, null, {
      type: "conversation_updated",
      conversation,
    });
    return conversation;
  },

  async selectConversation(conversationId: string): Promise<void> {
    const conversation = await this.repository.getConversation(conversationId);
    if (!conversation) throw new Error("That conversation no longer exists.");
    await this.repository.setCurrentConversationId(conversationId);
    // Live-only selection notice (sequence: 0): notifies mounted sidebars to
    // reload and paint the selected conversation without polluting event replay.
    await this.emit(
      conversationId,
      null,
      {
        type: "conversation_updated",
        conversation,
      },
      false,
    );
  },

  saveCardReview(input: AssistantCardReview): Promise<void> {
    return this.repository.saveCardReview(input);
  },

  async readConversation(
    input: AssistantReadConversationInput,
  ): Promise<AssistantConversationView> {
    const conversation = await this.repository.getConversation(
      input.conversationId,
    );
    if (!conversation) throw new Error("That conversation no longer exists.");
    const page = await this.repository.listMessages(input.conversationId, {
      beforeMessageId: input.beforeMessageId ?? null,
      limit: input.limit ?? 200,
    });
    const live = this.live.get(input.conversationId) ?? null;
    return {
      conversation,
      messages: page.messages,
      cardReviews: await this.repository.listCardReviews(
        input.conversationId,
        page.messages,
      ),
      hasOlderMessages: page.hasOlder,
      activeTurn: live?.turn ?? null,
      activity: live
        ? live.activity
        : this.activeWatchActivity(input.conversationId),
      draftText: live?.draftText || null,
      plans: await this.repository.listPlans({
        conversationId: input.conversationId,
        status: "active",
      }),
      lastSequence: await this.repository.getLastSequence(input.conversationId),
      pendingMessageIds: await this.repository.listPendingMessageIds(
        input.conversationId,
      ),
    };
  },

  async replayEvents(
    input: AssistantReplayEventsInput,
  ): Promise<AssistantReplayEventsResult> {
    const events = await this.repository.listEvents(
      input.conversationId,
      input.afterSequence,
      1_000,
    );
    const lastSequence = await this.repository.getLastSequence(
      input.conversationId,
    );
    const reset =
      events.length > 0 && events[0]!.sequence > input.afterSequence + 1;
    return { events: reset ? [] : events, lastSequence, reset };
  },

  async deleteConversation(conversationId: string): Promise<void> {
    // Stop cancels the runs this chat started and ends what it only follows.
    await this.stop(conversationId, "The conversation was deleted.");
    for (const lease of await this.repository.listLeases({
      conversationId,
      status: "active",
    })) {
      await this.repository.upsertLease({
        ...lease,
        status: "revoked",
        revokedReason: "conversation deleted",
      });
    }
    for (const grant of await this.repository.listGrants(conversationId)) {
      await this.repository.upsertGrant({
        ...grant,
        status: "revoked",
        updatedAt: this.now(),
      });
    }
    await this.repository.deleteConversation(conversationId);
    this.handles.delete(conversationId);
    this.contextParts.delete(conversationId);
    this.options.publish({
      conversationId,
      sequence: Number.MAX_SAFE_INTEGER,
      turnId: null,
      at: this.now(),
      payload: { type: "conversation_deleted" },
    });
  },

  // ---------------------------------------------------------------------------
  // Mentions, search
  // ---------------------------------------------------------------------------
  async searchMentions(query: string): Promise<AssistantMentionCandidate[]> {
    const candidates: AssistantMentionCandidate[] = [];
    const jobStages = ["found", "shortlisted", "resume", "applied"] as const;
    const [personal, applications, jobPages, resumePages] = await Promise.all([
      this.ports.readPersonalState(),
      this.ports.readCommand("list_applications", { text: query, limit: 10 }),
      Promise.all(
        jobStages.map((stage) =>
          this.ports.readCommand("list_jobs", {
            stage,
            text: query,
            limit: 10,
          }),
        ),
      ),
      Promise.all(
        (["shortlisted", "resume"] as const).map((stage) =>
          this.ports.readCommand("list_shortlisted", {
            stage,
            text: query,
            limit: 10,
          }),
        ),
      ),
    ]);
    const jobs = jobPages.flatMap((page) => page.rows);
    const resumes = resumePages.flatMap((page) => page.rows);
    const comparable = (name: string) =>
      name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/gu, " ")
        .trim();
    const excluded = new Set(
      personal.searchPreferences.companyBlacklist.map(comparable),
    );
    for (const job of jobs) {
      // Excluded employers stay out of suggestions unless already in play.
      if (job.stage === "found" && excluded.has(comparable(job.company)))
        continue;
      candidates.push({
        kind: "job",
        id: String(job.id),
        label: `${job.title} at ${job.company}`.slice(0, 300),
        detail: job.location,
      });
    }
    for (const row of applications.rows)
      candidates.push({
        kind: "application",
        id: String(row.id),
        label: `Application: ${row.title} at ${row.company}`.slice(0, 300),
        detail: row.status,
      });
    for (const row of resumes)
      candidates.push({
        kind: "resume",
        id: String(row.id),
        label: `Resume for ${row.title} at ${row.company}`.slice(0, 300),
        detail: row.resume?.state ?? "Not written",
      });
    const hit = (text: string) =>
      query
        .toLowerCase()
        .split(/\s+/u)
        .filter(Boolean)
        .every((word) => text.toLowerCase().includes(word));
    try {
      for (const document of await this.ports.listDocuments()) {
        if (!hit(document.originalName)) continue;
        candidates.push({
          kind: "file",
          id: document.id,
          label: document.originalName.slice(0, 300),
          detail: document.kind,
        });
      }
    } catch {
      // Files are optional in mentions.
    }
    return candidates.slice(0, 30);
  },

  async searchConversation(
    conversationId: string,
    query: string,
    limit: number,
  ): Promise<
    { messageId: string; createdAt: string; role: string; excerpt: string }[]
  > {
    const page = await this.repository.listMessages(conversationId, {
      limit: 400,
    });
    const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
    return page.messages
      .filter(
        (message) => message.origin !== "host" || message.role === "assistant",
      )
      .map((message) => ({ message, text: textOf(message) }))
      .filter(
        ({ text }) =>
          text && words.every((word) => text.toLowerCase().includes(word)),
      )
      .slice(-limit)
      .map(({ message, text }) => ({
        messageId: message.id,
        createdAt: message.createdAt,
        role: message.role,
        excerpt: text.slice(0, 800),
      }));
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "activeWatchActivity"
    | "contextParts"
    | "createId"
    | "emit"
    | "handles"
    | "live"
    | "now"
    | "options"
    | "ports"
    | "repository"
    | "stop"
  >
>;
