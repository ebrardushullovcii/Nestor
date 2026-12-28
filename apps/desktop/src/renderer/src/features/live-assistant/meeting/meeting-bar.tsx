import type {
  LiveMeetingOptions,
  LiveMeetingState,
  LiveSightProblem,
} from "@nestor/contracts";
import { MonitorUp, AppWindow, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shared/pressed";
import { useLiveValue } from "../state/live-store";
import { SightFix } from "./sight-fix";
import { wayOut } from "../readiness/call-problem";
import { Notice, NOTICE_TEXT } from "../readiness/notice";
import { useAttempt } from "../shared/attempt";
import { QuietButton } from "../shared/quiet-button";
import { WindowList } from "./window-list";

/** One plain line: whether Nestor can see the meeting, and what is on it. */
export function meetingStatus(meeting: LiveMeetingState, pictures: boolean) {
  if (meeting.checking) return "Checking " + meeting.title + "…";
  if (!pictures) return meeting.title + " · Automatic screenshots off";
  if (meeting.loading) return meeting.title + " · Their screen is loading";
  if (meeting.sharing) return meeting.title + " · Shared screen";
  const source =
    meeting.kind === "tab"
      ? "Tab connected"
      : meeting.kind === "window"
        ? "Window connected"
        : "Connected";
  return meeting.title + " · " + source;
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
      <Notice weight="warning">
        <SightFix problem={blocked} />
      </Notice>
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
              {answerable ? "Shared screen · " + meeting.title : status}
            </span>
          </HintTip>
        </p>
        {answerable ? (
          <Button
            size="xs"
            variant="soft"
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
    <Notice weight="warning">
      <SightFix problem={reason} />
    </Notice>
  ) : null;
}

/**
 * The meeting at the top of the call: offered, connecting, seen, or not.
 * The reason that is `told` in the notice above isn't said again.
 */
export function MeetingBar({ told }: { told: string | undefined }) {
  const meeting = useLiveValue((view) =>
    view.settings.questions.screenQuestions ? view.meeting : null,
  );
  const options = useLiveValue((view) => view.meetingOptions);
  const paused = useLiveValue((view) => view.session?.status !== "active");
  const pictures = useLiveValue(
    (view) => view.settings.questions.screenQuestions,
  );
  if (options?.connecting) return <Connecting />;
  // A meeting that can't be seen says why itself, and leaves room for another that is open.
  const open =
    pictures && options && !paused && (!meeting?.blocked || options.offer);
  return (
    <>
      {meeting ? <Connected meeting={meeting} told={told} /> : null}
      {open ? offerOf(options, told) : null}
      {options?.soundHint ? (
        <Notice weight="quiet">
          <p className={NOTICE_TEXT}>{options.soundHint}</p>
        </Notice>
      ) : null}
    </>
  );
}

/** What pressing it means, beside the button. */
const MEANS =
  "Nestor sends a picture of it to your AI when they ask about something on screen.";

/** What gets them further comes first. After a problem, pressing the same again may only say the same. */
function OfferButtons(props: {
  problem: LiveSightProblem | undefined;
  failed: boolean;
  connect: () => void;
  choose: () => void;
  openPrivacy: () => void;
}) {
  const fix = props.problem?.fix;
  const failed = props.failed || !!props.problem;
  const refused = fix === "allow-access";
  // Nestor can't tell which one is theirs, so trying again would only ask the same.
  if (fix === "choose-source")
    return (
      <Button size="xs" variant="soft" onClick={props.choose}>
        Choose meeting
      </Button>
    );
  const connect = (
    <Button
      size="xs"
      variant={refused ? "ghost" : "soft"}
      onClick={props.connect}
    >
      {failed ? "Try again" : "Allow"}
    </Button>
  );
  if (!failed)
    return (
      <>
        <HintTip content={MEANS}>{connect}</HintTip>
        <Button size="xs" variant="ghost" onClick={props.choose}>
          <AppWindow />
          Choose another
        </Button>
      </>
    );
  return (
    <>
      {refused ? (
        <Button size="xs" variant="soft" onClick={props.openPrivacy}>
          Open privacy settings
        </Button>
      ) : null}
      {connect}
      {refused ? null : (
        <Button size="xs" variant="ghost" onClick={props.choose}>
          Choose another
        </Button>
      )}
    </>
  );
}

/** Ask before taking meeting pictures on one line, so the answers keep the room. A problem takes its own. */
function Offer(props: {
  offer: NonNullable<LiveMeetingOptions["offer"]>;
  problem?: LiveSightProblem;
  /** Why it didn't work, unless the notice above has it. */
  reason: string | undefined;
}) {
  const [choosing, choose] = useState(false);
  const { attempt, problem: failed } = useAttempt();
  const problem = failed || props.reason;
  const meetingTab = (action: "connect" | "dismiss") =>
    void attempt(() => window.nestor.liveAssistant.meetingTab(action));
  if (choosing) return <WindowList close={() => choose(false)} />;
  const { title, another } = props.offer;
  const question =
    props.problem?.fix === "choose-source"
      ? "Which meeting is yours?"
      : `Let your AI see ${another ? "another" : "this"} ${title} call for screen questions?`;
  return (
    <Notice
      weight={problem ? "warning" : "quiet"}
      role="region"
      aria-label="Use this meeting?"
    >
      <div className="flex min-w-0 flex-1 items-start gap-1">
        {/* Without room for both, the buttons go under the question. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1">
          <p className={NOTICE_TEXT}>{problem || question}</p>
          <div className="flex flex-wrap items-center gap-1">
            <OfferButtons
              problem={props.problem}
              failed={!!failed}
              connect={() => meetingTab("connect")}
              choose={() => choose(true)}
              openPrivacy={() =>
                void attempt(() =>
                  window.nestor.liveAssistant.openPrivacy("screen"),
                )
              }
            />
          </div>
        </div>
        <QuietButton
          icon={X}
          aria-label="Not now"
          onClick={() => meetingTab("dismiss")}
        />
      </div>
    </Notice>
  );
}
