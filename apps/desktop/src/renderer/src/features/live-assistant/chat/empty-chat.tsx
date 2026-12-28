import { CirclePlay } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import {
  callStatus,
  hearsThem,
  isDeaf,
  pausedNote,
} from "../readiness/hearing";
import { AudioSettings } from "../readiness/hearing-notice";
import { canAnswer } from "../models/answer-route";
import { Problem, useAttempt } from "../shared/attempt";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

const STILL = " You can still type a question or add a screenshot.";
/** Nothing is heard, so nothing can appear by itself. */
function notHearing(view: LiveViewState) {
  const status = callStatus(view);
  if (status === "Paused") return pausedNote(view) + STILL;
  const { microphone, systemAudio } = view.settings.capture;
  if (!microphone && !systemAudio)
    return "Audio is off. Type a question or add a screenshot.";
  return isDeaf(status) ? "Nestor isn’t listening." + STILL : null;
}
const MIC_ONLY =
  "Only your microphone is on, so Nestor can’t hear their questions. You can type one.";
const ASKS = "Their questions appear here, each with an Answer button.";
const EMPTY = {
  automatic: "Answers appear here by themselves when they ask something.",
  suggest: ASKS,
  manual: ASKS,
} as const;

/** An empty chat: what will appear. What has to be set up first stands above it. */
export function EmptyChat() {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const deaf = useLiveValue(notHearing);
  const paused = useLiveValue((view) => view.session?.status === "paused");
  const { attempt, problem } = useAttempt();
  const { systemAudio } = useLiveValue((view) => view.settings.capture) ?? {};
  const hears = useLiveValue(hearsThem);
  const ready = useLiveValue(canAnswer);
  if (!mode || !ready) return null;
  const line =
    deaf ??
    (systemAudio
      ? // What the notice above says is not heard can't appear here either.
        hears && EMPTY[mode]
      : MIC_ONLY);
  if (!line) return null;
  return (
    <div className="grid justify-items-start gap-2">
      <p className="text-sm text-muted-foreground">{line}</p>
      {/* The popup's strip has only a sign for it; the call page has the word. */}
      {paused ? (
        <Button
          size="xs"
          variant="soft"
          className="hidden in-[.call-popup]:inline-flex"
          onClick={() =>
            void attempt(() =>
              window.nestor.liveAssistant.runAction("toggle_pause"),
            )
          }
        >
          <CirclePlay />
          Resume
        </Button>
      ) : null}
      {deaf && !paused ? (
        <AudioSettings>Open audio settings</AudioSettings>
      ) : null}
      <Problem text={problem} />
    </div>
  );
}
