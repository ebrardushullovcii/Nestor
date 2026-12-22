import type { LiveHotkeyAction, LiveSession } from "@nestor/contracts";
import {
  Camera,
  CirclePause,
  CirclePlay,
  CircleStop,
  Eye,
  PictureInPicture2,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import { useContext, useState, type ComponentProps } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { OpenSettings } from "../settings/open-settings";
import { activeShortcut, shortcutHint } from "../settings/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";
import { EndSession } from "./end-session";
import { QuickSettings } from "./quick-settings";

function ControlButton({
  icon: Icon,
  hint,
  children,
  ...props
}: { icon: LucideIcon; hint: string } & ComponentProps<typeof Button>) {
  return (
    <HintTip content={hint}>
      <Button type="button" size="sm" variant="ghost" {...props}>
        <Icon />
        {children}
      </Button>
    </HintTip>
  );
}

/** Beside its button, so the answer stays in view while a setting changes. */
function CallSettings({ view }: { view: LiveViewState }) {
  const [open, show] = useState(false);
  const openAll = useContext(OpenSettings);
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        <Button type="button" size="sm" variant="ghost" className="ml-auto">
          <SlidersHorizontal />
          Quick settings
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Quick settings"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-popover-content-available-height) w-80 p-4",
          )}
        >
          <QuickSettings
            settings={view.settings}
            openAll={() => {
              show(false);
              openAll?.("questions");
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

/** The running call's buttons; the same actions as the popup and the shortcuts. */
export function CallControls({ view }: { view: LiveViewState }) {
  const { session } = view;
  const [problem, setProblem] = useState("");
  const attempt = (action: Promise<void>) => {
    setProblem("");
    void action.catch((reason: unknown) =>
      setProblem(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  const act = (action: LiveHotkeyAction) =>
    attempt(window.nestor.liveAssistant.runAction(action));
  const hint = (label: string, action: LiveHotkeyAction) =>
    shortcutHint(label, activeShortcut(view, action));
  const paused = session?.status === "paused";
  const hidden = !!view.layerHidden;
  return (
    <div className="grid min-w-0 flex-1 gap-1">
      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5"
        role="toolbar"
        aria-label="Call controls"
      >
        <ControlButton
          icon={Sparkles}
          variant="primary"
          hint={hint("Answer what they said so far", "answer_now")}
          onClick={() => act("answer_now")}
        >
          Answer now
        </ControlButton>
        <ControlButton
          icon={Camera}
          hint={
            "Adds a picture of your screen to the chat box. " +
            hint("Answer it right away", "screenshot_and_answer")
          }
          onClick={() => attempt(window.nestor.liveAssistant.addScreenshot())}
        >
          Screenshot
        </ControlButton>
        <ControlButton
          icon={paused ? CirclePlay : CirclePause}
          hint={hint(
            paused ? "Resume listening" : "Pause listening",
            "toggle_pause",
          )}
          onClick={() => act("toggle_pause")}
        >
          {paused ? "Resume" : "Pause"}
        </ControlButton>
        <ControlButton
          icon={hidden ? Eye : PictureInPicture2}
          hint={
            hidden
              ? hint("Show the popups again", "toggle_layer")
              : hint("Show or hide the popup", "toggle_popup")
          }
          onClick={() => act(hidden ? "toggle_layer" : "toggle_popup")}
        >
          {hidden ? "Show popups" : "Popup"}
        </ControlButton>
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
