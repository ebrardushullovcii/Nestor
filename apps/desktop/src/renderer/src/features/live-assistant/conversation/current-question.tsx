import type { LiveSuggestion } from "@nestor/contracts";
import { addedWords } from "@nestor/live-assistant";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { activeShortcut } from "../settings/shortcut-labels";
import { Problem, useAttempt } from "../shell/attempt";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./answer-room";
import { hearsThem } from "../session/hearing";
import { hasInterviewer, heardLabel } from "./asked-by";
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

/** Their sentence in it goes on, as far as Nestor hears them. */
const goesOn = (view: LiveViewState) =>
  !!view.currentQuestion?.unfinished && hearsThem(view);

/** A card with the words they are adding at this moment: what Answer sends. */
export function useCardWords(card: LiveSuggestion) {
  const text =
    useLiveValue(({ currentQuestion }) =>
      currentQuestion?.card === card.id ? currentQuestion.text : card.text,
    ) ?? card.text;
  const unfinished = !!useLiveValue(
    (view) => view.currentQuestion?.card === card.id && goesOn(view),
  );
  return {
    words: { text, added: useAddedWords({ ...card, text }) },
    unfinished,
  };
}

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion(props: { room: QuestionRoom }) {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const unfinished = useLiveValue(goesOn);
  const question = useLiveValue((view) => view.currentQuestion);
  const shortcut = useLiveValue((view) => activeShortcut(view, "answer_now"));
  const { attempt, problem } = useAttempt();
  if (!question) return null;
  return (
    <HeardQuestion
      waiting
      onlyAnswer
      // A reason it couldn't go out has to be read.
      room={problem ? { ...props.room, form: "card" } : props.room}
      label={heardLabel(
        { speakerName: speaker ?? undefined },
        interviewer,
        unfinished,
      )}
      text={question.text}
    >
      <Problem text={problem} />
      <div className="ml-auto flex shrink-0 pt-1.5 group-data-brief/heard:pt-0 group-data-beside/heard:pt-0">
        <AnswerButton
          shortcut={shortcut}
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
