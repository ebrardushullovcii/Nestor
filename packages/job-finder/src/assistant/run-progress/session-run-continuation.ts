import {
  type RunWatch,
  type SessionHostContext,
} from "../session-state/session-host-state";
import { type AssistantMessage } from "@nestor/contracts";
import { rememberedAnswerFor } from "../actions/remembered-need-lookup";

export const sessionRunContinuation = {
  /**
   * A question the chat asked about a Needs you step closes when that step
   * is settled anywhere else (the Needs you screen, the page itself), so
   * the chat never shows as open what the record says is done. The model is
   * told on its next turn.
   */
  async closeQuestionsAnsweredElsewhere(): Promise<void> {
    if (this.linkedQuestions.size === 0) return;
    for (const [key, link] of [...this.linkedQuestions]) {
      const id = Number(link.requestId);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      try {
        if (await this.ports.readCommand("get_need", { id })) continue;
      } catch {
        continue;
      }
      this.linkedQuestions.delete(key);
      const how = "The Needs you step is no longer waiting.";
      const kept = await rememberedAnswerFor(this.ports, await link.need);
      const page = await this.repository.listMessages(link.conversationId, {
        limit: 60,
      });
      for (const message of page.messages) {
        const index = message.parts.findIndex(
          (part) =>
            part.type === "question" &&
            part.questionId === link.questionId &&
            part.status === "open",
        );
        if (index < 0) continue;
        const part = message.parts[index]!;
        if (part.type !== "question") continue;
        const parts = [...message.parts];
        parts[index] = { ...part, status: "answered", answer: how };
        const updated = { ...message, parts, updatedAt: this.now() };
        await this.repository.upsertMessage(updated);
        await this.emit(link.conversationId, null, {
          type: "message_updated",
          message: updated,
        });
        const notes = this.answeredElsewhere.get(link.conversationId) ?? [];
        notes.push(
          `Your question "${part.prompt.slice(0, 160)}" is closed: ${how}${kept ? ` The person's answer is remembered for future forms: "${kept}" (list_form_answers has it).` : ""} Check the application's current state before saying it waits on anything.`,
        );
        this.answeredElsewhere.set(link.conversationId, notes);
      }
    }
  },

  async continueAfterRun(
    watch: RunWatch,
    summary: string,
    details: unknown,
    options?: { hasPendingHandoff?: boolean },
  ): Promise<void> {
    const conversation = await this.repository.getConversation(
      watch.conversationId,
    );
    if (!conversation) return;
    const plans = await this.repository.listPlans({
      conversationId: watch.conversationId,
      status: "active",
    });
    // A live instruction that covers this run's jobs is still the person's
    // standing request: an authorized send carries on without a nudge.
    const runJobs = new Set(watch.run.jobIds);
    const covering = (
      await this.repository.listGrants(watch.conversationId)
    ).filter(
      (grant) =>
        (grant.status === "active" || grant.status === "narrowed") &&
        grant.jobIds.some((jobId) => runJobs.size === 0 || runJobs.has(jobId)),
    );
    const instructionLine =
      covering.length > 0
        ? `The person's recorded instructions still in force: ${covering
            .map(
              (grant) =>
                `${grant.action.replaceAll("_", " ")} for ${grant.jobIds.join(", ")} (grant ${grant.id})`,
            )
            .join(
              "; ",
            )}. Carry on with what they ask for the jobs above (for example, send what is prepared and covered by a send instruction) until it is done or a step needs the person; don't ask again for what they already asked.`
        : null;
    const hasBatchNeedsYou = batchNeedsYou(watch, details);
    const handoffInstruction =
      options?.hasPendingHandoff || hasBatchNeedsYou
        ? "Present each waiting role/question with ask_person, passing its exact options and needsYouRequestId. If multiple waiting roles need a decision in this turn, pass all of them in ask_person's questions array so every waiting role gets its own inline action card — never bundle a second waiting role as plain trailing text without action buttons, and never repeat a question card already open earlier in this chat."
        : null;
    const note = [
      `${watch.note}: ${summary}`,
      details ? `Details: ${JSON.stringify(details).slice(0, 6_000)}` : null,
      instructionLine,
      handoffInstruction,
      plans.length > 0
        ? "Carry on with the checklist: do the next steps the person already asked for, then report."
        : instructionLine
          ? "Then tell the person what came of it in a few words, naming the site each application used."
          : "Tell the person what came of it in a few words.",
    ]
      .filter(Boolean)
      .join("\n");
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId: watch.conversationId,
      clientMessageId: null,
      role: "user",
      origin: "host",
      parts: [{ type: "text", text: note }],
      turnId: null,
      context: null,
      contextResultSetIds: [],
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation.lastMessageAt),
      updatedAt: null,
    };
    // Kept for the record and for steering, not shown as the person's words.
    await this.repository.upsertMessage(message);
    if (!options?.hasPendingHandoff) {
      await this.appendNotice(
        watch.conversationId,
        null,
        "continued",
        `${summary}`,
      );
    }
    if (this.live.has(watch.conversationId)) {
      if (watch.sourceMessageId)
        this.updateSources.set(message.id, watch.sourceMessageId);
      await this.repository.addPendingMessage(watch.conversationId, message.id);
      return;
    }
    // A continuation acts on the person's earlier instruction, so its grants
    // and context come from that message.
    const sourceMessage = watch.sourceMessageId
      ? await this.repository.getMessage(watch.sourceMessageId)
      : null;
    await this.startTurn(
      watch.conversationId,
      sourceMessage?.origin === "sidebar" ? sourceMessage : null,
      "continuation",
      note,
    );
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "answeredElsewhere"
    | "appendNotice"
    | "createId"
    | "emit"
    | "linkedQuestions"
    | "live"
    | "monotonicNow"
    | "now"
    | "ports"
    | "repository"
    | "startTurn"
    | "updateSources"
  >
>;

function batchNeedsYou(watch: RunWatch, details: unknown) {
  return (
    watch.run.kind === "apply_batch" &&
    typeof details === "object" &&
    details !== null &&
    "counts" in details &&
    typeof (details as { counts?: { needsYou?: unknown } }).counts?.needsYou ===
      "number" &&
    ((details as { counts: { needsYou: number } }).counts.needsYou ?? 0) > 0
  );
}
