import {
  waitingQuestionKey,
  type AssistantMessagePart,
} from "@nestor/contracts";
import { useMemo, useRef } from "react";
import { useDraftField } from "../../job-sites/openings/opening-draft";
import { type AnswerRecipient } from "../../needs-you/progress/answer-progress";
import { type ReviewAddress } from "./card-review";
import { useAnswerDraft } from "./suggested-answer-draft";
import { groupSuggestions } from "./suggested-answer-review";

export type SuggestedAnswersPart = Extract<
  AssistantMessagePart,
  { type: "suggested_answers" }
>;
type Suggestion = SuggestedAnswersPart["suggestions"][number];

export function useAnswerReview(
  part: SuggestedAnswersPart,
  address?: ReviewAddress,
  cardId?: string,
) {
  const { draft, remember } = useAnswerDraft(part, address, cardId);
  const [selected, setSelected] = useDraftField(draft.selected);
  const [edits, setEdits] = useDraftField(draft.edits);
  const [batches, setBatches] = useDraftField(draft.batches);
  const [busy, setBusy] = useDraftField(draft.busy);
  const [notice, setNotice] = useDraftField(draft.notice);
  const [actionError, setActionError] = useDraftField(draft.error);
  const failedEditor = useRef<HTMLElement>(null);
  const failedKey =
    typeof actionError === "string" ? undefined : actionError?.key;

  return {
    draft,
    remember,
    selected,
    setSelected,
    edits,
    setEdits,
    batches,
    setBatches,
    busy,
    setBusy,
    notice,
    setNotice,
    actionError,
    setActionError,
    failedEditor,
    failedKey,
  };
}

export function useReviewedAnswers(
  part: SuggestedAnswersPart,
  review: ReturnType<typeof useAnswerReview>,
  reasons: Map<string, string | null> | null,
) {
  const { suggestions } = part;
  const { selected, edits, batches } = review;
  const { groups, groupFor } = useMemo(
    () => groupSuggestions(suggestions),
    [suggestions],
  );
  const answerFor = (row: Suggestion) => {
    const key = waitingQuestionKey(row);
    return edits.get(key) ?? edits.get(groupFor.get(key)!) ?? row.answer;
  };
  const eligible = reasons
    ? suggestions.filter((row) => reasons.get(waitingQuestionKey(row)) === null)
    : [];
  const picked = eligible.filter((row) =>
    selected.has(waitingQuestionKey(row)),
  );
  const undoId = batches.findLast((batch) => batch.undoId !== null)?.undoId;
  const recipients = useMemo(() => {
    const savedKeys = new Set(batches.flatMap((batch) => batch.saved));
    const roles = new Map<number, AnswerRecipient>();
    for (const row of suggestions) {
      if (savedKeys.has(waitingQuestionKey(row)))
        roles.set(row.applicationId, {
          id: row.applicationId,
          jobId: row.jobId,
          company: row.company,
          title: [row.title, row.location, `#${row.applicationId}`]
            .filter(Boolean)
            .join(" · "),
        });
    }
    return [...roles.values()];
  }, [batches, suggestions]);
  const finished = reasons !== null && eligible.length === 0;

  return {
    groups,
    groupFor,
    answerFor,
    eligible,
    picked,
    undoId,
    recipients,
    finished,
  };
}
