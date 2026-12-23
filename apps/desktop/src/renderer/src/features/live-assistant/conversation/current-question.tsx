import type { LiveSuggestion } from "@nestor/contracts";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import type { QuestionRoom } from "./answer-room";
import { hasInterviewer } from "./asked-by";
import { HeardQuestion } from "./heard-question";

/** A card shows its own words, and one being answered stands in the chat. */
export const standsAlone = ({ currentQuestion: question }: LiveViewState) =>
  !!question?.text && !question.card && !question.pressed;

/** A card with the words they are adding at this moment: what Answer sends. */
export const useCardText = ({ id, text }: LiveSuggestion) =>
  useLiveValue(({ currentQuestion }) =>
    currentQuestion?.card === id ? currentQuestion.text : text,
  ) ?? text;

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion({ room }: { room: QuestionRoom }) {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = useLiveValue((view) => hasInterviewer(view.session));
  const question = useLiveValue((view) => view.currentQuestion);
  if (!question) return null;
  const who = speaker ?? (interviewer ? "Interviewer" : null);
  return (
    <HeardQuestion
      waiting
      room={room}
      label={who ? who + " is saying" : "Heard now"}
      text={question.text}
    />
  );
}
