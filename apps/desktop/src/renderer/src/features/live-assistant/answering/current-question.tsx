import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { hasInterviewer } from "./asked-by";
import { HeardQuestion } from "./heard-question";

/** What they are saying right now: what "Answer" would answer. */
export function CurrentQuestion() {
  const speaker = useLiveValue(captionSpeaker);
  const interviewer = useLiveValue((view) => hasInterviewer(view.session));
  const text = useLiveValue((view) => {
    if (view.questionPreview !== undefined)
      return view.questionPreview || view.pendingQuestion;
    if (view.captions.them) return view.captions.them;
    return view.lines.findLast((line) => line.speaker === "them")?.text;
  });
  if (!text?.trim()) return null;
  const who = speaker ?? (interviewer ? "Interviewer" : null);
  return (
    <HeardQuestion
      label={who ? who + " is saying" : "Heard now"}
      text={text}
      latest
    />
  );
}
