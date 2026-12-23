import type { LivePrivacyPage } from "@nestor/contracts";
import { MicOff, VolumeX } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shell/attempt";
import { useOpenSettings } from "../settings/open-settings";
import { OpenPrivacy, useKeptOut } from "../settings/privacy-access";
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
function Fixes(props: {
  problem: Hearing;
  /** The computer refuses it, on this page of its settings. */
  page: LivePrivacyPage | undefined;
  attempt: Attempt;
}) {
  const { page, attempt } = props;
  const { speaker, state } = props.problem;
  return (
    <div className="flex flex-wrap gap-1.5">
      {page ? <OpenPrivacy page={page} size="xs" variant="secondary" /> : null}
      {/* It is already trying by itself. */}
      {state === "reconnecting" ? null : (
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
      {page ? null : speaker === "them" ? (
        <UseAllSound attempt={attempt} />
      ) : (
        <AudioSettings>Choose microphone</AudioSettings>
      )}
    </div>
  );
}

/** Nothing is broken: the source may be wrong, or people are only reading. */
function Silence({ problem, attempt }: { problem: Hearing; attempt: Attempt }) {
  const unheard = problem.state === "silent";
  return (
    <section
      aria-label="Sound"
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-soft",
        // The status above says as much where there is no room.
        !unheard && "popup-short:hidden popup-picking:hidden",
      )}
    >
      {/* The delay counts down, which would be read out every second. */}
      <p
        role={problem.state === "behind" ? undefined : "status"}
        className="min-w-0 flex-1 basis-40 text-xs"
      >
        {problem.message}
        {unheard ? " Is its sound on, and playing on this computer?" : null}
      </p>
      {unheard ? <UseAllSound attempt={attempt} /> : null}
    </section>
  );
}

/** Why the call isn’t heard, with the ways to fix it. Gone once it is heard again. */
export function HearingNotice() {
  const problem = useHearingProblem();
  const { attempt, problem: failed } = useAttempt();
  const out = useKeptOut(problem?.speaker ?? "them");
  if (!problem) return null;
  const { speaker, state } = problem;
  if (["silent", "quiet", "behind", "starting"].includes(state))
    return <Silence problem={problem} attempt={attempt} />;
  const refused = state === "lost" || state === "reconnecting" ? out : null;
  const reason = "reason" in problem ? problem.reason : undefined;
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
          <p className="min-w-0 text-xs">
            {refused?.message ?? problem.message}
          </p>
        </div>
      </HintTip>
      <Fixes problem={problem} page={refused?.page} attempt={attempt} />
      <Problem text={failed} />
    </section>
  );
}
