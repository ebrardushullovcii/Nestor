import { recordFullView } from "./view-history";
import { observedFormUrl, type ApplyConversation } from "./apply-conversation";
import { restartAnswerUpdates } from "./saved-answer-updates";
import { buildTurnFacts } from "./turn-facts";
import { formatApplyObservationView } from "../page/page-changes";

/**
 * Replace the complete history projection before context paging. Appending
 * changes would leave old confirmations in both the job and site facts.
 */
export async function refreshTurnFacts(chat: ApplyConversation) {
  const { run } = chat;
  const readHistory = run.config.readApplicationHistory;
  if (!chat.historyLength || !readHistory) return;
  const next = await readHistory(chat.origin);
  const url = observedFormUrl(run);
  if (next === chat.snapshot && chat.formUrl === url) return;
  chat.snapshot = next;
  chat.formUrl = url;
  const fresh = buildTurnFacts(
    chat,
    next,
    url,
    chat.openingFacts.unrelatedHistoryPrefix,
  );
  if (fresh.relevantFingerprint === chat.turnFacts.relevantFingerprint) return;
  // Link validation must see exactly the questions shown on this turn.
  run.config.openNeedsYouQuestions = fresh.openQuestions;
  // Answer deltas use message offsets. Rebase them if history grew
  // a block or a site gained its first receipt.
  const shift = fresh.messages.length - chat.turnFacts.messages.length;
  for (const update of chat.answerUpdates) update.after += shift;
  chat.historyLength += shift;
  chat.turnFacts = fresh;
}

/** What the model needs again once its earlier messages were archived. */
export function restoreAfterCompaction(chat: ApplyConversation) {
  const { run } = chat;
  if (!run.appendOnlyHistory) return null;
  // A recovery note and a full view can replace the archived messages
  // without reducing history length. Re-emit saved answers from opening.
  restartAnswerUpdates(chat);
  // The earlier delta bases may now live in read_context_history.
  const restoredView = run.lastView
    ? recordFullView(
        run.views,
        formatApplyObservationView(run.lastView),
        run.page,
        run.lastView,
      )
    : null;
  return (
    [
      restoredView && `Current page after history recovery:\n\n${restoredView}`,
      chat.lastSendFact,
      chat.lastLineageFact,
    ]
      .filter(Boolean)
      .join("\n\n") || null
  );
}
