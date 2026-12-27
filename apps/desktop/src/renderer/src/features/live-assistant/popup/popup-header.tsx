import { ChevronDown, ChevronUp } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { CallDot } from "./call-dot";
import {
  callLook,
  callStatus,
  isDeaf,
  saidByStatus,
} from "../readiness/hearing";
import { useHearingProblem } from "../readiness/hearing-notice";
import { answerModeName } from "../session/question-mode";
import { useLiveValue } from "../state/live-store";
import { dragRegion } from "./popup-view";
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
  const mode = useLiveValue((view) => view.settings.questions.mode);
  /** Whether answers come by themselves. Not while the status has something to say. */
  const does =
    mode && status && callLook(status) === "heard"
      ? answerModeName(mode)
      : undefined;
  /** What the status has no room for, and nothing else says. */
  const more =
    problem && saidByStatus(problem)
      ? (("reason" in problem && problem.reason) || problem.message) + " · "
      : "";
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <header className="flex shrink-0 items-center gap-2">
          <HintTip content={title}>
            <h1
              style={dragRegion}
              // Up to the window's edge, so there is nothing to miss above it.
              className="-mt-2.5 min-w-0 flex-1 pt-3.5 pb-1 text-(length:--text-small) font-semibold popup-short:-mt-1.5 popup-short:pt-2.5"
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
                // The chevron ends where the conversation does.
                className="-mr-1.5"
                aria-label={
                  [status, does].filter(Boolean).join(", ") +
                  ". Latest transcript"
                }
              >
                <CallDot status={status} />
                <span>
                  {status}
                  {does ? (
                    <span className="font-normal text-muted-foreground [@media(width<384px)]:hidden">
                      {" · " + does}
                    </span>
                  ) : null}
                </span>
                <Chevron />
              </Button>
            </Popover.Trigger>
          </HintTip>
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
