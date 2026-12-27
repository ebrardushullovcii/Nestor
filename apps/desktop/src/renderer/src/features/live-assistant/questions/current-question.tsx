import type { LiveSuggestion } from "@nestor/contracts";
import { addedWords } from "@nestor/live-assistant";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { activeShortcut } from "../shared/shortcut-labels";
import { useAttempt } from "../shared/attempt";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./question-room";
import { hearsThem } from "../readiness/hearing";
import { hasInterviewer, heardLabel } from "../chat/asked-by";
import { CardCorner } from "./card-corner";
import { HeardQuestion } from "../chat/heard-question";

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

const bridge = () => window.nestor.liveAssistant;

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion(props: {
  room: QuestionRoom;
  dismissShortcut: string | null | undefined;
  setEditing: (id: string) => void;
}) {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const unfinished = useLiveValue(goesOn);
  const question = useLiveValue((view) => view.currentQuestion);
  const shortcut = useLiveValue((view) => activeShortcut(view, "answer_now"));
  // In the other modes it gets its own card in a moment.
  const stays = useLiveValue(
    ({ settings }) => settings.questions.mode === "manual",
  );
  const { attempt, problem } = useAttempt();
  if (!question) return null;
  /** It gets a card first, which can be edited and dismissed. */
  const onCard = (then: (id: string) => unknown) =>
    void attempt(async () => {
      const id = await bridge().holdQuestion();
      if (id) await then(id);
    });
  return (
    <HeardQuestion
      waiting
      room={props.room}
      problem={problem}
      label={heardLabel(
        { speakerName: speaker ?? undefined },
        interviewer,
        unfinished,
      )}
      at={unfinished ? undefined : question.heardAt}
      text={question.text}
      corner={
        stays && !unfinished ? (
          <CardCorner
            edit={() => onCard(props.setEditing)}
            dismiss={() => onCard((id) => bridge().dismissSuggestion(id))}
            dismissShortcut={props.dismissShortcut}
          />
        ) : null
      }
      answer={
        <AnswerButton
          shortcut={shortcut}
          onClick={() => void attempt(() => bridge().runAction("answer_now"))}
        />
      }
    />
  );
}
