import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { hasInterviewer } from "./asked-by";
import { HeardQuestion } from "./heard-question";

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion({ brief }: { brief: boolean }) {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = useLiveValue((view) => hasInterviewer(view.session));
  const question = useLiveValue((view) => view.currentQuestion);
  // A card shows its own words, and one being answered stands in the chat.
  if (!question?.text || question.card || question.pressed) return null;
  const who = speaker ?? (interviewer ? "Interviewer" : null);
  return (
    <HeardQuestion
      waiting
      brief={brief}
      label={who ? who + " is saying" : "Heard now"}
      text={question.text}
    />
  );
}
