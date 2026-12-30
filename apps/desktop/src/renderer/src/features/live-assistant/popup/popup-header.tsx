import { ChevronDown, ChevronUp } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { CallDot } from "./call-dot";
import { callStatus, isDeaf, saidByStatus } from "../readiness/hearing";
import { useHearingProblem } from "../readiness/hearing-notice";
import { useBackToQuestion } from "../ask/cursor";
import { useSolidPopup } from "./use-popup-view";
import { answerModeName, CallAnswerSettings } from "../session/question-mode";
import { useLiveValue } from "../state/live-store";
import { movesWindow } from "./popup-view";
import { RecentTranscript } from "./recent-transcript";

/** What has no room goes to the line below, out of sight: never half a name. */
function CallNames({ names }: { names: readonly string[] }) {
  return (
    <span className="flex h-lh flex-wrap overflow-hidden">
      {names.map((name, index) => (
        <span key={index} className="max-w-full truncate">
          {index ? <span className="mx-1">·</span> : null}
          {name}
        </span>
      ))}
    </span>
  );
}

/** The call's name, and whether Nestor is listening: press that to read the last lines. */
export function PopupHeader({ names }: { names: readonly string[] }) {
  const title = names.join(" · ");
  const status = useLiveValue(callStatus);
  const problem = useHearingProblem();
  /** What the status has no room for, and nothing else says. */
  const more =
    problem && saidByStatus(problem)
      ? (("reason" in problem && problem.reason) || problem.message) + " · "
      : "";
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronUp : ChevronDown;
  const reconnecting = status?.startsWith("Reconnecting");
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <header className="flex shrink-0 items-center gap-2 [@media(width<384px)]:gap-1">
          <HintTip content={title}>
            <h1
              {...movesWindow}
              // Up to the window's edge, so there is nothing to miss above it.
              className="-mt-2.5 -ml-1.5 min-w-10 flex-1 rounded-(--radius-small) pt-3.5 pl-1.5 pb-1 text-(length:--text-small) font-semibold popup-short:-mt-1.5 popup-short:pt-2.5"
            >
              <CallNames names={names} />
            </h1>
          </HintTip>
          <HintTip
            content={
              open ? "Hide the transcript" : more + "Read the latest lines"
            }
            align="end"
          >
            <Popover.Trigger asChild>
              <Button
                size="xs"
                variant="ghost"
                aria-label={status + ". Latest transcript"}
                className="min-w-0 shrink [&>span]:min-w-0 [&>span]:gap-1"
              >
                <CallDot status={status} />
                <span className="truncate">
                  {reconnecting ? (
                    <>
                      <span className="[@media(width<384px)]:hidden">
                        {status}
                      </span>
                      <span className="[@media(width>=384px)]:hidden">
                        Reconnecting
                      </span>
                    </>
                  ) : (
                    status
                  )}
                </span>
                <Chevron className="[@media(width<384px)]:hidden" />
              </Button>
            </Popover.Trigger>
          </HintTip>
          <ModeMenu />
        </header>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          aria-label="Latest transcript"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static w-(--radix-popover-trigger-width) p-2.5",
          )}
        >
          <RecentTranscript off={isDeaf(status)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Changing how answers arrive should never open another window. */
function ModeMenu() {
  const questions = useLiveValue((view) => view.settings.questions);
  const [open, show] = useState(false);
  const back = useBackToQuestion();
  useSolidPopup(open);
  if (!questions) return null;
  const mode = answerModeName(questions.mode);
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        <Button
          size="xs"
          variant="soft"
          className="-mr-1.5"
          aria-label={"Answer mode: " + mode}
        >
          {mode}
          <ChevronDown />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          {...back}
          aria-label="Answer mode"
          align="end"
          collisionPadding={8}
          sideOffset={4}
          onOpenAutoFocus={(event) => {
            const chosen = (
              event.currentTarget as HTMLElement
            ).querySelector<HTMLElement>('[aria-pressed="true"]');
            if (!chosen) return;
            event.preventDefault();
            chosen.focus();
          }}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-popover-content-available-height) w-76 max-w-(--radix-popover-content-available-width) overflow-y-auto p-3",
          )}
        >
          <CallAnswerSettings questions={questions} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
