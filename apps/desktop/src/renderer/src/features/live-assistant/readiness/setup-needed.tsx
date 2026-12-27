import { LIVE_NO_MODEL, type LiveInterview } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { TextLink } from "@renderer/components/ui/text-link";
import { ChooseModel } from "../models/model-switch";
import { openKeyWindow } from "../models/provider-dialog";
import { blockedMessage } from "./hearing";
import { Notice } from "./notice";
import { isAsked } from "../chat/shown-turns";
import { useLiveValue } from "../state/live-store";
import { answerRoute } from "../models/answer-route";
import { useOpenSettings } from "../shared/open-settings";
import { AllowSound, hearsMicrophone, soundAccess } from "./privacy-access";
import { LicenceWord, SpeechDownload, useSpeechDownload } from "./speech-model";

interface Needed {
  /** No speech model. */
  deaf: boolean;
  /** The call lost its speech model, and keeps the sound for the next one. */
  kept: boolean;
  /** The Mac doesn't let the call's sound in. */
  sound: ReturnType<typeof soundAccess>;
  /** Nothing keeps the microphone out. */
  microphone: boolean;
  /**
   * Why no AI answers: no company has a key, its model isn't chosen, or the
   * tool a development build uses instead can't.
   */
  unanswered: "key" | "model" | "tool" | null;
}

/** What is missing for that type of call, or null. */
export function useSetupNeeded(interview?: LiveInterview): Needed | null {
  const deaf = !!useLiveValue((view) => !view.status.transcription.ready);
  const kept = !!useLiveValue(
    (view) => view.sound?.captions?.state === "stopped",
  );
  const sound = useLiveValue(soundAccess) ?? null;
  const microphone = !!useLiveValue(hearsMicrophone);
  const unanswered =
    useLiveValue(({ status, session }) => {
      const route = answerRoute(status, interview ?? session?.interview);
      if (route.ready) return null;
      if (route.local) return "tool";
      return route.detail === LIVE_NO_MODEL ? "model" : "key";
    }) ?? null;
  return deaf || sound || unanswered
    ? { deaf, kept, sound, microphone, unanswered }
    : null;
}

/** The button that starts a call says what the call can't do yet. */
export function startLabel(needed: Needed | null) {
  if (!needed) return "Start call";
  const { deaf, sound, microphone, unanswered } = needed;
  if (deaf || (sound && !microphone))
    return unanswered
      ? "Start without sound or answers"
      : "Start without listening";
  if (sound)
    return unanswered
      ? "Start with microphone only"
      : "Start without call sound";
  return "Start without answers";
}

type Step = "sound" | "speech" | "key" | "model" | "tool";

/**
 * What is left to do, the next one first. The sound leads, because a Mac wants
 * Nestor opened again for it, which would end a download.
 */
function stepsOf({ deaf, sound, unanswered }: Needed, downloading: boolean) {
  const steps: (Step | null)[] = [
    sound && "sound",
    deaf && !downloading ? "speech" : null,
    unanswered,
  ];
  return steps.filter((step) => step !== null);
}

const LATER: Record<Step, string> = {
  sound: "allow call sound",
  speech: "download the speech model",
  key: "set up AI",
  model: "choose a model",
  tool: "check the AI in settings",
};

const WHY: Record<Exclude<Step, "sound">, string> = {
  speech: "Nestor can’t hear calls until its speech model is downloaded.",
  key: "Set up AI for practice questions and live answers.",
  model: LIVE_NO_MODEL,
  tool: "The AI chosen in settings can’t answer yet.",
};
const whyOf = (step: Step, { sound, kept }: Needed, soundMessage: string) => {
  if (step === "speech" && kept)
    return "Nestor keeps the sound, and writes it down once its speech model is downloaded.";
  if (step !== "sound") return WHY[step];
  return sound === "refused"
    ? soundMessage
    : "Nestor can’t hear the other side until your Mac allows it.";
};

/** What happens once the speech model is downloaded. */
function whenHere(calling: boolean, kept: boolean) {
  if (kept) return "Nestor keeps the sound, and writes it down once it’s here.";
  return calling
    ? "Nestor starts listening by itself once it’s here."
    : "You can start with sound once it’s here.";
}

type Ask = {
  /** Makes the Mac ask for the call's sound. Only before a call, which asks by itself. */
  ask?: () => void;
};

/** The notice shows the download, so nothing else on its page has to. */
export function useDownloadInNotice() {
  const needed = useSetupNeeded();
  const running = useSpeechDownload()?.state === "running";
  if (!needed?.deaf) return false;
  return running || stepsOf(needed, false)[0] === "speech";
}

const STEP_BUTTON = {
  key: "Set up AI",
  model: "Choose a model",
  tool: "Open settings",
};

/** The way to do one step. */
function StepButton(
  props: Ask & { step: Step; sound: Needed["sound"]; calling: boolean },
) {
  const { step, sound, calling, ask } = props;
  // In a call the filled button belongs to a question that waits. Unheard none
  // comes, and without an AI none has one.
  const asked = useLiveValue(isAsked);
  const lead = !calling || !asked || (step !== "sound" && step !== "speech");
  const openSettings = useOpenSettings();
  // The list sets the model for everything, not one that only technical calls have.
  const own = useLiveValue((view) => view.status.answer.ready);
  if (step === "sound")
    return sound && ask ? (
      <AllowSound access={sound} lead={lead} ask={ask} />
    ) : null;
  if (step === "speech")
    return (
      <>
        <SpeechDownload lead={lead} />
        <LicenceWord />
      </>
    );
  if (step === "model" && !own) return <ChooseModel lead={lead} />;
  return (
    <Button
      size="sm"
      variant={lead ? "primary" : "soft"}
      onClick={step === "key" ? openKeyWindow : () => openSettings("model")}
    >
      {STEP_BUTTON[step]}
    </Button>
  );
}

/** One that can be done already, before the next one, is a link. */
function LaterStep({ step }: { step: Step }) {
  const openSettings = useOpenSettings();
  if (step === "sound" || step === "speech") return LATER[step];
  return (
    <TextLink
      onClick={step === "key" ? openKeyWindow : () => openSettings("model")}
    >
      {LATER[step]}
    </TextLink>
  );
}

/** A call that isn't heard is the worst. Nothing is wrong while it downloads. */
function weightOf(
  { deaf, kept }: Needed,
  is: { calling: boolean; downloading: boolean },
) {
  if (is.downloading) return "quiet";
  return is.calling && deaf && !kept ? "problem" : "warning";
}

/**
 * What has to be set up before Nestor can hear a call and answer in it: the
 * next step with its button, and what comes after it in a few words. One
 * notice, the same everywhere.
 */
export function SetupNeeded(
  props: Ask & {
    /** The type of call it is for; the running call's own by default. */
    interview?: LiveInterview | undefined;
  },
) {
  const needed = useSetupNeeded(props.interview);
  const access = useLiveValue((view) => view.access);
  const calling = !!useLiveValue((view) => view.session);
  const download = useSpeechDownload()?.state;
  const downloading = download === "running";
  if (!needed) return null;
  const [next, ...later] = stepsOf(needed, downloading);
  return (
    <Notice
      weight={weightOf(needed, { calling, downloading })}
      className="py-2.5 popup-short:py-1.5"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-y-2 popup-short:gap-y-1">
        {needed.deaf && downloading ? <SpeechDownload /> : null}
        {/* After a failed download the button says why itself. */}
        {next === "speech" && download === "failed" ? null : (
          <span className="basis-full">
            {next
              ? whyOf(next, needed, blockedMessage(access, "them"))
              : whenHere(calling, needed.kept)}
          </span>
        )}
        {next ? (
          // What went wrong stands above the button.
          <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2 *:[[role=alert]]:order-first *:[[role=alert]]:basis-full">
            <StepButton
              {...props}
              step={next}
              sound={needed.sound}
              calling={calling}
            />
          </div>
        ) : null}
        {later.length ? (
          <span className="basis-full text-xs font-normal text-foreground-soft">
            {later.map((step) => (
              <span key={step} className="block">
                {step === "speech"
                  ? "For listening, "
                  : "For typed questions, "}
                <LaterStep step={step} />.
              </span>
            ))}
          </span>
        ) : null}
      </div>
    </Notice>
  );
}
