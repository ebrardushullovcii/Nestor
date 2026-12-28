import type { ReactNode } from "react";
import type { LiveComingAnswer, LiveCurrentQuestion } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { hearsThem } from "../readiness/hearing";
import { HeardQuestion } from "./heard-question";
import { Writing } from "./chat-message";

type Wait = NonNullable<
  LiveComingAnswer["waitingFor"] | LiveCurrentQuestion["waitingFor"]
>;

const labels = {
  speech: "Still talking…",
  continuation: "Waiting for the rest of the question…",
  check: "Checking the question…",
  pause: "Waiting for a pause…",
  picture: "Taking screenshot…",
  ai: "Waiting for AI…",
} satisfies Record<Wait, string>;

export const waitLabel = (reason: Wait) => labels[reason];

/** A suggestion, a correction or a press already has its own question on screen. */
function liveWords(view: LiveViewState) {
  const question = view.currentQuestion;
  return (question?.unfinished || question?.waitingFor) &&
    !question.card &&
    !question.adds &&
    !question.pressed &&
    hearsThem(view)
    ? question
    : undefined;
}

function progressReason(
  live?: LiveCurrentQuestion,
  pending?: LiveComingAnswer,
) {
  return (
    live?.waitingFor ?? pending?.waitingFor ?? (live ? "speech" : undefined)
  );
}

/** The same question grows from the first words through the wait for a reply.
 * No additional message is stored or sent while it changes. */
export function AutomaticProgress(props: {
  pending: LiveComingAnswer | undefined;
  fallback?: ReactNode;
}) {
  const { pending, fallback } = props;
  const live = useLiveValue(liveWords);
  const speaker = useLiveValue(captionSpeaker);
  const text = live?.text || pending?.turn.question;
  const reason = progressReason(live, pending);
  if (!text || !reason) return fallback ?? null;
  return (
    <div className="grid min-w-0 shrink-0 gap-1" data-live-question="">
      <HeardQuestion live label={speaker || "Heard in the call"} text={text} />
      <div data-wait={reason}>
        <Writing says={waitLabel(reason)} />
      </div>
    </div>
  );
}
