import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shared/attempt";
import { useOpenSettings } from "../shared/open-settings";
import { OpenPrivacy } from "./privacy-access";
import { isAsked } from "../chat/shown-turns";
import { useLiveValue } from "../state/live-store";
import { hearingProblem, PRIVACY_PAGE, saidByStatus } from "./hearing";
import { Notice, NOTICE_TEXT, type NoticeWeight } from "./notice";

export function useHearingProblem() {
  const sound = useLiveValue((view) => view.sound);
  const access = useLiveValue((view) => view.access);
  const settings = useLiveValue((view) => view.settings);
  const running = useLiveValue((view) => view.session?.status === "active");
  return running && settings
    ? hearingProblem({ sound, access, settings })
    : null;
}

type Hearing = NonNullable<ReturnType<typeof useHearingProblem>>;
type Attempt = ReturnType<typeof useAttempt>["attempt"];

export function AudioSettings({ children }: { children: string }) {
  const openSettings = useOpenSettings();
  return (
    <Button size="xs" variant="soft" onClick={() => openSettings("audio")}>
      {children}
    </Button>
  );
}

/** Hears every app instead of the chosen one. */
function UseAllSound({ attempt }: { attempt: Attempt }) {
  const chosen = useLiveValue((view) => view.settings.capture.application);
  if (!chosen) return null;
  return (
    <HintTip content="Hears every app on this computer, not only the call">
      <Button
        size="xs"
        variant="soft"
        onClick={() =>
          void attempt(() =>
            window.nestor.liveAssistant.updateSettings({
              capture: { application: null },
            }),
          )
        }
      >
        Use all computer sound
      </Button>
    </HintTip>
  );
}

/** The ways back to being heard. Only what helps there and then. */
function Fixes({ problem, attempt }: { problem: Hearing; attempt: Attempt }) {
  const { speaker, state } = problem;
  const refused = state === "refused";
  // Unheard, no question comes that the filled button would belong to.
  const asked = useLiveValue(isAsked);
  const lead = weightOf(problem) === "problem" && !asked ? "primary" : "soft";
  return (
    <div className="flex flex-wrap gap-1.5">
      {refused ? (
        <OpenPrivacy
          page={PRIVACY_PAGE[speaker]}
          label={
            "both" in problem && problem.both ? "Allow call audio" : undefined
          }
          size="xs"
          variant={lead}
        />
      ) : null}
      {"both" in problem && problem.both ? (
        <OpenPrivacy page="microphone" label="Allow microphone" size="xs" />
      ) : (
        <Button
          size="xs"
          variant={refused ? "soft" : lead}
          onClick={() =>
            void attempt(() => window.nestor.liveAssistant.retrySound(speaker))
          }
        >
          Listen again
        </Button>
      )}
      {refused ? null : speaker === "them" ? (
        <UseAllSound attempt={attempt} />
      ) : (
        <AudioSettings>Choose microphone</AudioSettings>
      )}
    </div>
  );
}

/** Not hearing the others is the worst there is; a silent call may be fine. */
function weightOf({ speaker, state }: Hearing): NoticeWeight {
  if (state === "silent") return "quiet";
  return speaker === "them" ? "problem" : "warning";
}

/**
 * What the person can do so the call is heard. The status has the short form,
 * its dot the colour, and alone it says what passes by itself.
 */
export function HearingNotice() {
  const problem = useHearingProblem();
  const { attempt, problem: failed } = useAttempt();
  if (!problem || saidByStatus(problem)) return null;
  // Nothing is broken: the source may be wrong, or people are only reading.
  const unsure = problem.state === "silent";
  return (
    <Notice
      weight={weightOf(problem)}
      role={unsure ? "status" : "alert"}
      aria-label={unsure ? "Sound" : "Sound problem"}
      data-popup-area={unsure ? undefined : "sound-problem"}
    >
      <p className={NOTICE_TEXT}>
        {unsure
          ? "Is the call’s sound on, and playing on this computer?"
          : problem.message}
      </p>
      {unsure ? (
        <UseAllSound attempt={attempt} />
      ) : (
        <Fixes problem={problem} attempt={attempt} />
      )}
      <Problem text={failed} />
    </Notice>
  );
}
