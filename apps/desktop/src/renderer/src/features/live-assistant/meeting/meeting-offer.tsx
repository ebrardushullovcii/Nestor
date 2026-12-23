import type { LiveMeetingOptions, LiveSightProblem } from "@nestor/contracts";
import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useAttempt } from "../shell/attempt";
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
        !props.main && "order-1",
        !props.main && props.alone && "popup-tight:hidden",
      )}
      onClick={props.press}
    >
      {props.children}
    </Button>
  );
}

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
  return (
    <div className="flex flex-wrap gap-1.5 popup-tight:contents">
      {refused ? (
        <OfferButton main alone={false} press={props.openPrivacy}>
          Open privacy settings
        </OfferButton>
      ) : null}
      <OfferButton
        main={!pick && !refused}
        alone={!failed}
        press={props.connect}
      >
        {failed ? "Try again" : "Use it"}
      </OfferButton>
      {refused ? null : (
        <OfferButton main={pick} alone={!failed} press={props.choose}>
          {pick ? "Choose" : "Choose another"}
        </OfferButton>
      )}
    </div>
  );
}

/** "Use this meeting?": one button, and what pressing it means. */
export function Offer(props: {
  offer: NonNullable<LiveMeetingOptions["offer"]>;
  problem?: LiveSightProblem;
  /** Why it didn't work, unless the notice above has it. */
  reason: string | undefined;
}) {
  const { title, another } = props.offer;
  const which = another ? "another" : "this";
  const [choosing, choose] = useState(false);
  const { attempt, problem: failed } = useAttempt();
  const problem = failed || props.reason;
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
          {pick ? "Which meeting is yours?" : `Use ${which} ${title} call?`}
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
      <OfferButtons
        problem={props.problem}
        failed={!!failed}
        connect={() => meetingTab("connect")}
        choose={() => choose(true)}
        openPrivacy={() =>
          void attempt(() => window.nestor.liveAssistant.openPrivacy("screen"))
        }
      />
    </section>
  );
}
