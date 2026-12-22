import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { hasInterviewer } from "./asked-by";
import { HeardQuestion } from "./heard-question";

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion() {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = useLiveValue((view) => hasInterviewer(view.session));
  const text = useLiveValue(
    (view) => view.questionPreview || view.pendingQuestion,
  );
  if (!text?.trim()) return null;
  const who = speaker ?? (interviewer ? "Interviewer" : null);
  return (
    <HeardQuestion label={who ? who + " is saying" : "Heard now"} text={text} />
  );
}
