import type { LiveHotkeyAction, LiveSession } from "@nestor/contracts";
import {
  Camera,
  CirclePause,
  CirclePlay,
  CircleStop,
  Eye,
  PictureInPicture2,
  SlidersHorizontal,
} from "lucide-react";
import { Popover } from "radix-ui";
import {
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { AnswerIcon } from "../questions/answer-button";
import { useBackToQuestion } from "../ask/cursor";
import { answerNowLeads } from "../chat/shown-turns";
import { canAnswer } from "../models/answer-route";
import { useOpenSettings } from "../shared/open-settings";
import {
  ANSWER_NOW,
  activeShortcut,
  shortcutHint,
} from "../shared/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";
import { useAttempt } from "../shared/attempt";
import { EndSession } from "./end-session";
import { QuickSettings } from "./quick-settings";

function ControlButton({
  icon: Icon,
  hint,
  children,
  ...props
}: {
  icon: ComponentType<{ className?: string }>;
  hint: string;
} & ComponentProps<typeof Button>) {
  return (
    <HintTip content={hint}>
      <Button type="button" size="sm" variant="ghost" {...props}>
        <Icon />
        {children}
      </Button>
    </HintTip>
  );
}

/** A name that gives way to its icon in a narrow window, so the row stays one. */
const Roomy = (props: { children: string }) => (
  <span className="@max-4xl:sr-only">{props.children}</span>
);

/** Beside its button, so the answer stays in view while a setting changes. */
function CallSettings({ view }: { view: LiveViewState }) {
  const [open, show] = useState(false);
  const openAll = useOpenSettings();
  const backToQuestion = useBackToQuestion();
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="aria-expanded:bg-accent aria-expanded:text-foreground"
        >
          <SlidersHorizontal />
          <Roomy>Quick settings</Roomy>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Quick settings"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          {...backToQuestion}
          // The mode that is on, or the ring beside it would look like a second one.
          onOpenAutoFocus={(event) => {
            const panel = event.currentTarget as HTMLElement;
            const chosen = panel.querySelector<HTMLElement>(
              '[aria-pressed="true"]',
            );
            if (!chosen) return;
            event.preventDefault();
            chosen.focus();
          }}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-popover-content-available-height) w-80 p-4 scroll-edge-shadow [--scroll-edge-inset:1rem]",
          )}
        >
          <QuickSettings
            settings={view.settings}
            openAll={() => {
              show(false);
              openAll("answers");
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function EndCall({ session }: { session: LiveSession }) {
  const [ending, end] = useState(false);
  return (
    <>
      <ControlButton
        icon={CircleStop}
        className="-mr-2.5 text-destructive hover:text-destructive"
        hint="End the call and save it"
        onClick={() => end(true)}
      >
        End call
      </ControlButton>
      {ending ? (
        <EndSession session={session} close={() => end(false)} />
      ) : null}
    </>
  );
}

/** Says what pressing it does: the popup may be hidden, or everything of Nestor's. */
function PopupSwitch(props: {
  view: LiveViewState;
  act: (action: LiveHotkeyAction) => void;
  hint: (label: string, action: LiveHotkeyAction) => string;
}) {
  const { view, act, hint } = props;
  const [icon, name, tip, action] = view.layerHidden
    ? ([Eye, "Show popups", "Show the popups again", "toggle_layer"] as const)
    : view.popupShown
      ? ([
          PictureInPicture2,
          "Hide popup",
          "Hide the popup",
          "toggle_popup",
        ] as const)
      : ([
          PictureInPicture2,
          "Show popup",
          "Show the popup over your meeting",
          "toggle_popup",
        ] as const);
  return (
    <ControlButton
      icon={icon}
      hint={hint(tip, action)}
      onClick={() => act(action)}
    >
      {name}
    </ControlButton>
  );
}

/** The running call's buttons; the same actions as the popup and the shortcuts. */
export function CallControls(props: {
  view: LiveViewState;
  /** The status, in the free space between the two groups of buttons. */
  children: ReactNode;
}) {
  const { view } = props;
  const { session } = view;
  const { attempt, problem } = useAttempt();
  const act = (action: LiveHotkeyAction) =>
    void attempt(() => window.nestor.liveAssistant.runAction(action));
  const hint = (label: string, action: LiveHotkeyAction) =>
    shortcutHint(label, activeShortcut(view, action));
  const paused = session?.status === "paused";
  return (
    <div className="@container grid min-w-0 flex-1 gap-1">
      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5"
        role="toolbar"
        aria-label="Call controls"
      >
        <ControlButton
          icon={AnswerIcon}
          variant={answerNowLeads(view) ? "primary" : "soft"}
          className="mr-1.5"
          hint={hint(ANSWER_NOW, "answer_now")}
          disabled={!canAnswer(view)}
          onClick={() => act("answer_now")}
        >
          Answer now
        </ControlButton>
        <ControlButton
          icon={Camera}
          hint={
            "Preview the front window, or the screen if unavailable. Press Enter to send. " +
            hint("Answer it right away", "screenshot_and_answer")
          }
          onClick={() =>
            void attempt(() => window.nestor.liveAssistant.addScreenshot())
          }
        >
          <Roomy>Screenshot</Roomy>
        </ControlButton>
        <ControlButton
          icon={paused ? CirclePlay : CirclePause}
          // One width for both names, so nothing beside it moves.
          className="min-w-25 justify-start"
          hint={hint(
            paused ? "Resume listening" : "Pause listening",
            "toggle_pause",
          )}
          onClick={() => act("toggle_pause")}
        >
          {paused ? "Resume" : "Pause"}
        </ControlButton>
        <PopupSwitch view={view} act={act} hint={hint} />
        <div className="ml-auto flex min-w-0 justify-end px-1">
          {props.children}
        </div>
        <CallSettings view={view} />
        {session ? <EndCall session={session} /> : null}
      </div>
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
