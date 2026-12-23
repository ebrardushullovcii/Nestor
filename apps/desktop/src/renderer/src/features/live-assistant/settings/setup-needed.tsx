import type { LiveInterview } from "@nestor/contracts";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { openKeyWindow } from "../models/provider-dialog";
import { useLiveValue } from "../state/live-store";
import { answerRoute } from "./answer-route";
import { AllowSound, SOUND_REFUSED, soundAccess } from "./privacy-access";
import {
  SpeechDownload,
  SpeechLicence,
  useSpeechDownload,
} from "./speech-model";

interface Needed {
  /** No speech model. */
  deaf: boolean;
  /** The Mac doesn't let the call's sound in. */
  sound: ReturnType<typeof soundAccess>;
  unanswered: boolean;
}

/** What is missing for that type of call, or null. */
export function useSetupNeeded(interview?: LiveInterview): Needed | null {
  const deaf = !!useLiveValue((view) => !view.status.transcription.ready);
  const sound = useLiveValue(soundAccess) ?? null;
  const unanswered = !!useLiveValue(
    ({ status, session }) =>
      !answerRoute(status, interview ?? session?.interview).ready,
  );
  return deaf || sound || unanswered ? { deaf, sound, unanswered } : null;
}

/** The button that starts a call says what the call can't do yet. */
export function startLabel(needed: Needed | null) {
  if (!needed) return "Start call";
  const missing = [
    needed.deaf ? "listening" : needed.sound && "call sound",
    needed.unanswered && "answers",
  ];
  return "Start without " + missing.filter(Boolean).join(" or ");
}

function unheard({ deaf, sound }: Needed, downloading: boolean) {
  if (!deaf)
    return sound === "ask"
      ? ["Nestor can’t hear the other side until your Mac allows it."]
      : [];
  if (sound) return ["Nestor can’t hear calls yet."];
  return [
    downloading
      ? "Nestor can’t hear calls yet. It starts by itself once the speech model is here."
      : "Nestor can’t hear calls until its speech model is downloaded.",
  ];
}

function said(needed: Needed, downloading: boolean) {
  const { deaf, sound, unanswered } = needed;
  const missing = !unanswered
    ? unheard(needed, downloading)
    : deaf || sound
      ? ["Nestor can’t hear calls or answer in them yet."]
      : ["Nestor can’t answer in calls until you set up an AI."];
  return sound === "refused" ? [...missing, SOUND_REFUSED] : missing;
}

/**
 * The step to take next. The sound comes first, because a Mac wants Nestor
 * opened again for it, which would end a download.
 */
function nextStep({ deaf, sound, unanswered }: Needed, downloading: boolean) {
  if (sound) return "sound";
  if (deaf && !downloading) return "speech";
  return unanswered ? "ai" : null;
}

/**
 * What has to be set up before Nestor can hear a call and answer in it, with
 * the ways to do it. One notice, the same everywhere. Before a call, the step
 * to take next is the filled button. In a call that belongs to the question.
 */
export function SetupNeeded(props: {
  /** The type of call it is for; the running call's own by default. */
  interview?: LiveInterview | undefined;
  /** Makes the Mac ask for the call's sound. Only before a call, which asks by itself. */
  ask?: () => void;
}) {
  const needed = useSetupNeeded(props.interview);
  const calling = !!useLiveValue((view) => view.session);
  const download = useSpeechDownload()?.state;
  if (!needed) return null;
  const { deaf, sound, unanswered } = needed;
  const downloading = download === "running";
  const next = calling ? null : nextStep(needed, downloading);
  return (
    <Alert variant="warning" size="compact" className="w-auto shrink-0">
      <AlertDescription className="gap-y-2">
        {said(needed, downloading).map((sentence) => (
          <span key={sentence} className="basis-full">
            {sentence}
          </span>
        ))}
        {/* What went wrong stands above the buttons, never between them. */}
        <div className="flex basis-full flex-wrap items-center gap-2 *:[[role=alert]]:order-first *:[[role=alert]]:basis-full">
          {sound && props.ask ? (
            <AllowSound
              access={sound}
              lead={next === "sound"}
              ask={props.ask}
            />
          ) : null}
          {deaf ? <SpeechDownload lead={next === "speech"} /> : null}
          {unanswered ? (
            <Button
              size="sm"
              variant={next === "ai" ? "primary" : "outline"}
              onClick={openKeyWindow}
            >
              Set up an AI
            </Button>
          ) : null}
        </div>
        {deaf && download === "idle" ? <SpeechLicence /> : null}
      </AlertDescription>
    </Alert>
  );
}
