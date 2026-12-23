import type { LiveMeetingOptions, LiveSightProblem } from "@nestor/contracts";
import { AppWindow, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useAttempt } from "../shell/attempt";
import { WindowList } from "./window-list";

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
  const pick = fix === "choose-source";
  const refused = fix === "allow-access";
  const connect = (
    <Button
      size="xs"
      variant={pick || refused ? "ghost" : "secondary"}
      className={cn(pick && "order-1")}
      onClick={props.connect}
    >
      {failed ? "Connect again" : "Use it"}
    </Button>
  );
  if (!failed)
    return (
      <>
        <HintTip content={MEANS}>{connect}</HintTip>
        <HintTip content="Choose another">
          <Button
            size="icon-xs"
            variant="ghost"
            className="popup-small:hidden"
            aria-label="Choose another"
            onClick={props.choose}
          >
            <AppWindow />
          </Button>
        </HintTip>
      </>
    );
  return (
    <>
      {refused ? (
        <Button size="xs" variant="secondary" onClick={props.openPrivacy}>
          Open privacy settings
        </Button>
      ) : null}
      {connect}
      {refused ? null : (
        <Button
          size="xs"
          variant={pick ? "secondary" : "ghost"}
          onClick={props.choose}
        >
          {pick ? "Choose" : "Choose another"}
        </Button>
      )}
    </>
  );
}

/** "Use this meeting?" on one line, so the answers keep the room. A problem takes its own. */
export function Offer(props: {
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
      : `Use ${another ? "another" : "this"} ${title} call?`;
  return (
    <section
      aria-label="Use this meeting?"
      className="flex shrink-0 flex-wrap items-center gap-1 text-xs"
    >
      <p
        className={cn(
          "min-w-0 flex-1 text-xs text-foreground-soft",
          problem && "basis-full",
        )}
      >
        {problem ?? question}
      </p>
      <OfferButtons
        problem={props.problem}
        failed={!!failed}
        connect={() => meetingTab("connect")}
        choose={() => choose(true)}
        openPrivacy={() =>
          void attempt(() => window.nestor.liveAssistant.openPrivacy("screen"))
        }
      />
      <HintTip content="Not now">
        <Button
          size="icon-xs"
          variant="ghost"
          className="order-last"
          aria-label="Not now"
          onClick={() => meetingTab("dismiss")}
        >
          <X />
        </Button>
      </HintTip>
    </section>
  );
}
