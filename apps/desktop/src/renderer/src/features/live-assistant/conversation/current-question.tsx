import type { LiveSuggestion } from "@nestor/contracts";
import { addedWords } from "@nestor/live-assistant";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { activeShortcut } from "../settings/shortcut-labels";
import { Problem, useAttempt } from "../shell/attempt";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./answer-room";
import { hasInterviewer } from "./asked-by";
import { HeardQuestion } from "./heard-question";

/** A card shows its own words, and one being answered stands in the chat. */
export const standsAlone = ({ currentQuestion: question }: LiveViewState) =>
  !!question?.text && !question.card && !question.pressed;

/** Without a card it shows what "Answer" would answer: in Manual, or added too late to an answer. */
export const showsAlone = (view: LiveViewState) =>
  standsAlone(view) &&
  (view.settings.questions.mode === "manual" || !!view.currentQuestion?.adds);

/** What is new in it, when the question before it was answered. `at`: when it was asked. */
export const useAddedWords = (
  asked: Parameters<typeof addedWords>[0],
  at?: string,
) =>
  useLiveValue(({ turns }) =>
    addedWords(
      asked,
      at ? turns.filter(({ createdAt }) => createdAt < at) : turns,
    ),
  );

/** A card with the words they are adding at this moment: what Answer sends. */
export function useCardWords(card: LiveSuggestion) {
  const text =
    useLiveValue(({ currentQuestion }) =>
      currentQuestion?.card === card.id ? currentQuestion.text : card.text,
    ) ?? card.text;
  return { text, added: useAddedWords({ ...card, text }) };
}

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion(props: {
  room: QuestionRoom;
  /** A card waits below, with the filled button. */
  second: boolean;
}) {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = useLiveValue((view) => hasInterviewer(view.session));
  const question = useLiveValue((view) => view.currentQuestion);
  const shortcut = useLiveValue((view) => activeShortcut(view, "answer_now"));
  const { attempt, problem } = useAttempt();
  if (!question) return null;
  const who = speaker ?? (interviewer ? "Interviewer" : null);
  return (
    <HeardQuestion
      waiting
      // A reason it couldn't go out has to be read.
      room={problem ? { ...props.room, brief: false } : props.room}
      label={who ? who + " is saying" : "Heard now"}
      text={question.text}
    >
      <Problem text={problem} />
      <div className="flex shrink-0 pt-1.5 group-data-brief/heard:pt-0 popup-short:pt-0">
        <AnswerButton
          shortcut={shortcut}
          second={props.second}
          onClick={() =>
            void attempt(() =>
              window.nestor.liveAssistant.runAction("answer_now"),
            )
          }
        />
      </div>
    </HeardQuestion>
  );
}
