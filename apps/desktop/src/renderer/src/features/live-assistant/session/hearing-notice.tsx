import { MicOff, VolumeX } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shell/attempt";
import { useOpenSettings } from "../settings/open-settings";
import { useLiveValue } from "../state/live-store";
import { hearingProblem } from "./hearing";

export function useHearingProblem() {
  const sound = useLiveValue((view) => view.sound);
  const running = useLiveValue((view) => view.session?.status === "active");
  return running ? hearingProblem(sound) : null;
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

/** The ways back to being heard. */
function Fixes({ problem, attempt }: { problem: Hearing; attempt: Attempt }) {
  const chosen = useLiveValue((view) => view.settings.capture.application);
  const { speaker, state } = problem;
  const live = window.nestor.liveAssistant;
  return (
    <div className="flex flex-wrap gap-1.5">
      {/* It is already trying by itself. */}
      {state === "reconnecting" ? null : (
        <Button
          size="xs"
          variant="secondary"
          onClick={() => void attempt(() => live.retrySound(speaker))}
        >
          Try again
        </Button>
      )}
      {speaker === "them" && chosen ? (
        <HintTip content="Hears every app on this computer, not only the call">
          <Button
            size="xs"
            variant="secondary"
            onClick={() =>
              void attempt(() =>
                live.updateSettings({ capture: { application: null } }),
              )
            }
          >
            Use all computer sound
          </Button>
        </HintTip>
      ) : (
        <AudioSettings>Audio settings</AudioSettings>
      )}
    </div>
  );
}

/** Nothing is broken: the source may be wrong, or people are only reading. */
function Silence({ problem }: { problem: Hearing }) {
  return (
    <section
      aria-label="Sound"
      className={cn(
        "flex shrink-0 items-center gap-2 text-xs text-foreground-soft",
        // The status above says as much where there is no room.
        problem.state !== "silent" && "popup-short:hidden popup-picking:hidden",
      )}
    >
      {/* The delay counts down, which would be read out every second. */}
      <p
        role={problem.state === "behind" ? undefined : "status"}
        className="min-w-0 flex-1 text-xs"
      >
        {problem.message}
      </p>
      {problem.state === "silent" ? (
        <AudioSettings>Check the sound</AudioSettings>
      ) : null}
    </section>
  );
}

/** Why the call isn’t heard, with the ways to fix it. Gone once it is heard again. */
export function HearingNotice() {
  const problem = useHearingProblem();
  const { attempt, problem: failed } = useAttempt();
  if (!problem) return null;
  const { speaker, message, state } = problem;
  const reason = "reason" in problem ? problem.reason : undefined;
  if (["silent", "quiet", "behind", "starting"].includes(state))
    return <Silence problem={problem} />;
  const Icon = speaker === "me" ? MicOff : VolumeX;
  return (
    <section
      aria-label="Sound problem"
      data-popup-area="sound-problem"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-(--warning-text) popup-short:gap-y-1"
    >
      <HintTip content={reason}>
        <div role="alert" className="flex min-w-0 items-start gap-1.5">
          <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <p className="min-w-0 text-xs">{message}</p>
        </div>
      </HintTip>
      <Fixes problem={problem} attempt={attempt} />
      <Problem text={failed} />
    </section>
  );
}
