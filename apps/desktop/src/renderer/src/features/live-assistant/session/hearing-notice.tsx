import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shell/attempt";
import { useOpenSettings } from "../settings/open-settings";
import { OpenPrivacy } from "../settings/privacy-access";
import { useLiveValue } from "../state/live-store";
import { hearingProblem, PRIVACY_PAGE, saidByStatus } from "./hearing";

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
    <Button size="xs" variant="secondary" onClick={() => openSettings("audio")}>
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
        variant="secondary"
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
  return (
    <div className="flex flex-wrap gap-1.5">
      {refused ? (
        <OpenPrivacy
          page={PRIVACY_PAGE[speaker]}
          size="xs"
          variant="secondary"
        />
      ) : null}
      {/* Both have to be allowed first, and then it listens again by itself. */}
      {"both" in problem && problem.both ? null : (
        <Button
          size="xs"
          variant="secondary"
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
    <section
      aria-label={unsure ? "Sound" : "Sound problem"}
      data-popup-area={unsure ? undefined : "sound-problem"}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-foreground-soft popup-short:gap-y-1"
    >
      <p
        role={unsure ? "status" : "alert"}
        className={cn("min-w-0 text-xs", unsure && "flex-1 basis-40")}
      >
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
    </section>
  );
}
