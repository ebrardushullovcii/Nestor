import type { LiveMeetingOptions, LiveMeetingState } from "@nestor/contracts";
import { MonitorUp, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useLiveValue } from "../state/live-store";
import { useAttempt } from "../shell/attempt";
import { SightFix } from "./sight-fix";
import { WindowList } from "./window-list";

const PROMPT =
  "grid shrink-0 gap-2 rounded-(--radius-button) border border-(--surface-panel-border) bg-(--surface-panel-raised) p-2.5 text-xs popup-tight:flex popup-tight:items-center popup-tight:gap-1 popup-tight:border-0 popup-tight:bg-transparent popup-tight:p-0";

/** "Use this meeting?": one button, and what pressing it means. */
function Offer(props: { title: string; problem?: string }) {
  const { title } = props;
  const [choosing, choose] = useState(false);
  const { attempt, problem: failed } = useAttempt();
  const problem = failed || props.problem;
  const meetingTab = (action: "connect" | "dismiss") =>
    void attempt(() => window.nestor.liveAssistant.meetingTab(action));
  if (choosing) return <WindowList close={() => choose(false)} />;
  return (
    <section aria-label="Use this meeting?" className={PROMPT}>
      {/* A tight popup keeps one line, so the answer has the room. */}
      <div className="flex items-start gap-1 popup-tight:contents">
        <p className="min-w-0 flex-1 text-(length:--text-small) leading-5 font-semibold popup-tight:hidden">
          Use this {title} call?
        </p>
        <p className="hidden min-w-0 flex-1 text-xs popup-tight:block">
          {problem ?? "Show your " + title + " call to your AI?"}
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
        <Button size="xs" onClick={() => meetingTab("connect")}>
          {problem ? "Try again" : "Use it"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="popup-tight:hidden"
          onClick={() => choose(true)}
        >
          Choose another
        </Button>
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
  if (offer)
    return <Offer title={offer.title} {...(problem ? { problem } : {})} />;
  return problem ? (
    <div className="shrink-0">
      <SightFix problem={{ message: problem, fix: "choose-source" }} />
    </div>
  ) : null;
}

/** The meeting at the top of the call: offered, connecting, seen, or not. */
export function MeetingBar() {
  const meeting = useLiveValue((view) => view.meeting);
  const options = useLiveValue((view) => view.meetingOptions);
  const paused = useLiveValue((view) => view.session?.status !== "active");
  if (options?.connecting) return <Connecting />;
  const state = meeting ? (
    <Connected meeting={meeting} />
  ) : options && !paused ? (
    offerOf(options)
  ) : null;
  return (
    <>
      {state}
      {options?.soundHint ? (
        <p role="status" className="shrink-0 text-xs text-foreground-soft">
          {options.soundHint}
        </p>
      ) : null}
    </>
  );
}
