import type {
  LiveMeetingOptions,
  LiveMeetingState,
  LiveSightProblem,
} from "@nestor/contracts";
import { MonitorUp, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import { useAttempt } from "../shell/attempt";
import { SightFix } from "./sight-fix";
import { WindowList } from "./window-list";

const PROMPT =
  "grid shrink-0 gap-2 rounded-(--radius-button) border border-(--surface-panel-border) bg-(--surface-panel-raised) p-2.5 text-xs popup-tight:flex popup-tight:items-center popup-tight:gap-1 popup-tight:border-0 popup-tight:bg-transparent popup-tight:p-0";

/** The main one comes first. In a tight popup it is alone until something went wrong. */
function OfferButton(props: {
  main: boolean;
  alone: boolean;
  press: () => void;
  children: string;
}) {
  return (
    <Button
      size="xs"
      variant={props.main ? "primary" : "ghost"}
      className={cn(
        !props.main && "order-last",
        !props.main && props.alone && "popup-tight:hidden",
      )}
      onClick={props.press}
    >
      {props.children}
    </Button>
  );
}

/** "Use this meeting?": one button, and what pressing it means. */
function Offer(props: {
  offer: NonNullable<LiveMeetingOptions["offer"]>;
  problem?: LiveSightProblem;
}) {
  const { title, another } = props.offer;
  const which = another ? "another" : "this";
  const [choosing, choose] = useState(false);
  const { attempt, problem: failed } = useAttempt();
  const problem = failed || props.problem?.message;
  // Pressing the same again would only say the same.
  const pick = props.problem?.fix === "choose-source";
  const meetingTab = (action: "connect" | "dismiss") =>
    void attempt(() => window.nestor.liveAssistant.meetingTab(action));
  if (choosing) return <WindowList close={() => choose(false)} />;
  return (
    <section
      aria-label="Use this meeting?"
      className={cn(PROMPT, problem && "popup-tight:flex-wrap")}
    >
      {/* A tight popup keeps one line, so the answer has the room. */}
      <div className="flex items-start gap-1 popup-tight:contents">
        <p className="min-w-0 flex-1 text-(length:--text-small) leading-5 font-semibold popup-tight:hidden">
          Use {which} {title} call?
        </p>
        <p
          className={cn(
            "hidden min-w-0 flex-1 text-xs popup-tight:block",
            problem && "popup-tight:basis-full",
          )}
        >
          {problem ?? `Show ${which} ${title} call to your AI?`}
        </p>
        <HintTip content="Not now">
          <Button
            size="icon-xs"
            variant="ghost"
            className="popup-tight:order-last"
            aria-label="Not now"
            onClick={() => meetingTab("dismiss")}
          >
            <X />
          </Button>
        </HintTip>
      </div>
      <p className="text-xs text-foreground-soft popup-tight:hidden">
        {problem ??
          "Nestor sends a picture of it to your AI when they ask about something on screen."}
      </p>
      <div className="flex flex-wrap gap-1.5 popup-tight:contents">
        <OfferButton
          main={!pick}
          alone={!problem}
          press={() => meetingTab("connect")}
        >
          {problem ? "Try again" : "Use it"}
        </OfferButton>
        <OfferButton main={pick} alone={!problem} press={() => choose(true)}>
          {pick ? "Choose" : "Choose another"}
        </OfferButton>
      </div>
    </section>
  );
}

/** One plain line: whether Nestor can see the meeting, and what is on it. */
export function meetingStatus(meeting: LiveMeetingState, pictures: boolean) {
  if (meeting.checking) return "Checking " + meeting.title + "…";
  if (!pictures) return meeting.title + " · Pictures are off in settings";
  if (meeting.loading) return meeting.title + " · Their screen is loading";
  return (
    meeting.title + (meeting.sharing ? " · Shared screen" : " · Connected")
  );
}

function Connected({ meeting }: { meeting: LiveMeetingState }) {
  const pictures = !!useLiveValue(
    (view) => view.settings.questions.screenQuestions,
  );
  const { blocked, note, checking } = meeting;
  if (blocked)
    return (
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
            onClick={() => {
              // A picture that fails says why where failed pictures always do.
              window.nestor.liveAssistant
                .answerMeetingScreen()
                .catch(() => undefined);
            }}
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
function offerOf({ offer, problem }: LiveMeetingOptions) {
  if (offer) return <Offer offer={offer} {...(problem ? { problem } : {})} />;
  return problem ? (
    <div className="shrink-0">
      <SightFix problem={{ ...problem, fix: "choose-source" }} />
    </div>
  ) : null;
}

/** The meeting at the top of the call: offered, connecting, seen, or not. */
export function MeetingBar() {
  const meeting = useLiveValue((view) => view.meeting);
  const options = useLiveValue((view) => view.meetingOptions);
  const paused = useLiveValue((view) => view.session?.status !== "active");
  if (options?.connecting) return <Connecting />;
  // A meeting that can't be seen says why itself, and leaves room for another that is open.
  const open = options && !paused && (!meeting?.blocked || options.offer);
  return (
    <>
      {meeting ? <Connected meeting={meeting} /> : null}
      {open ? offerOf(options) : null}
      {options?.soundHint ? (
        <p role="status" className="shrink-0 text-xs text-foreground-soft">
          {options.soundHint}
        </p>
      ) : null}
    </>
  );
}
