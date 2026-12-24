import type { LiveMeetingOptions, LiveMeetingState } from "@nestor/contracts";
import { MonitorUp } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shell/pressed";
import { useLiveValue } from "../state/live-store";
import { Offer } from "./meeting-offer";
import { SightFix } from "./sight-fix";
import { wayOut } from "../session/use-call-problem";

/** One plain line: whether Nestor can see the meeting, and what is on it. */
export function meetingStatus(meeting: LiveMeetingState, pictures: boolean) {
  if (meeting.checking) return "Checking " + meeting.title + "…";
  if (!pictures) return meeting.title + " · Pictures are off in settings";
  if (meeting.loading) return meeting.title + " · Their screen is loading";
  return (
    meeting.title + (meeting.sharing ? " · Shared screen" : " · Connected")
  );
}

function Connected(props: {
  meeting: LiveMeetingState;
  told: string | undefined;
}) {
  const { meeting, told } = props;
  const pictures = !!useLiveValue(
    (view) => view.settings.questions.screenQuestions,
  );
  const { blocked, note, checking } = meeting;
  if (blocked)
    return blocked.message === told ? null : (
      <div className="shrink-0">
        <SightFix problem={blocked} />
      </div>
    );
  const status = meetingStatus(meeting, pictures);
  const answerable =
    meeting.sharing && pictures && !meeting.loading && !checking;
  return (
    <div className="grid shrink-0 gap-0.5 text-xs text-foreground-soft">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p role="status" className="flex min-w-0 items-center gap-1.5 text-xs">
          {checking ? (
            <Spinner className="size-3 shrink-0" />
          ) : (
            <MonitorUp aria-hidden className="size-3 shrink-0 text-primary" />
          )}
          <HintTip content={status}>
            <span className="truncate">
              {answerable ? "Shared screen" : status}
            </span>
          </HintTip>
        </p>
        {answerable ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={pressed(() => {
              // A picture that fails says why where failed pictures always do.
              window.nestor.liveAssistant
                .answerMeetingScreen()
                .catch(() => undefined);
            })}
          >
            Answer this screen
          </Button>
        ) : null}
      </div>
      {note ? <p className="text-xs">{note}</p> : null}
    </div>
  );
}

function Connecting() {
  return (
    <p
      role="status"
      className="flex shrink-0 items-center gap-1.5 text-xs text-foreground-soft"
    >
      <Spinner className="size-3" />
      Connecting to the meeting…
    </p>
  );
}

/** The problem stays after "Try again" fails, also when no meeting is offered any more. */
function offerOf(
  { offer, problem }: LiveMeetingOptions,
  told: string | undefined,
) {
  const reason = problem?.message === told ? undefined : wayOut(problem);
  if (offer)
    return (
      <Offer
        offer={offer}
        reason={reason?.message}
        {...(problem ? { problem } : {})}
      />
    );
  return reason ? (
    <div className="shrink-0">
      <SightFix problem={reason} />
    </div>
  ) : null;
}

/**
 * The meeting at the top of the call: offered, connecting, seen, or not.
 * The reason that is `told` in the notice above isn't said again.
 */
export function MeetingBar({ told }: { told: string | undefined }) {
  const meeting = useLiveValue((view) => view.meeting);
  const options = useLiveValue((view) => view.meetingOptions);
  const paused = useLiveValue((view) => view.session?.status !== "active");
  if (options?.connecting) return <Connecting />;
  // A meeting that can't be seen says why itself, and leaves room for another that is open.
  const open = options && !paused && (!meeting?.blocked || options.offer);
  return (
    <>
      {meeting ? <Connected meeting={meeting} told={told} /> : null}
      {open ? offerOf(options, told) : null}
      {options?.soundHint ? (
        <p role="status" className="shrink-0 text-xs text-foreground-soft">
          {options.soundHint}
        </p>
      ) : null}
    </>
  );
}
