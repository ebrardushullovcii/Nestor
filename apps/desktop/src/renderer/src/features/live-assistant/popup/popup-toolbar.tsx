import {
  Camera,
  CircleStop,
  Ellipsis,
  Minus,
  Pause,
  Play,
  Sparkles,
} from "lucide-react";
import { Popover } from "radix-ui";
import { useRef, useState } from "react";
import type { LiveHotkeyAction, LivePopupView } from "@nestor/contracts";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { activeShortcut, shortcutHint } from "../settings/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";
import { MoreMenu } from "./more-menu";
import { RestoreToolbar, ToolbarGrip } from "./strip-window";
import { StripButton } from "./strip-button";
import { popupCommand, toolbarVariants } from "./popup-view";

type Props = {
  /** The strip is a window of its own. */
  floating: boolean;
  collapsed: boolean;
  /** The floating strip's menu is open, on this side of it. */
  menu: "left" | "right" | undefined;
  view: Pick<LiveViewState, "settings" | "session" | "status">;
  appearance: LivePopupView;
  /** Shows a failed action in the popup. */
  problem: (message: string) => void;
};

function useStrip({ view, problem }: Props) {
  const attempt = (action: Promise<void>) => {
    problem("");
    void action.catch((reason: unknown) =>
      problem(reason instanceof Error ? reason.message : "That didn’t work."),
    );
  };
  const shortcut = (action: LiveHotkeyAction) => activeShortcut(view, action);
  return {
    run: (action: LiveHotkeyAction) =>
      attempt(window.nestor.liveAssistant.runAction(action)),
    addScreenshot: () => attempt(window.nestor.liveAssistant.addScreenshot()),
    shortcut,
    hint: (label: string, action: LiveHotkeyAction) =>
      shortcutHint(label, shortcut(action)),
  };
}
type Strip = ReturnType<typeof useStrip>;

/** The call: take a picture, get an answer, pause. */
function CallButtons({ strip, ...props }: Props & { strip: Strip }) {
  const { floating, view } = props;
  const paused = view.session?.status === "paused";
  return (
    <>
      <StripButton
        icon={Camera}
        name="Screenshot"
        label="Add a screenshot to the chat box"
        hint={
          "Adds a picture of your screen to the chat box. " +
          strip.hint("Answer it right away", "screenshot_and_answer")
        }
        floating={floating}
        onClick={strip.addScreenshot}
      />
      <StripButton
        look="main"
        icon={Sparkles}
        name="Answer"
        label="Answer now"
        hint={strip.hint("Answer what they said so far", "answer_now")}
        floating={floating}
        onClick={() => strip.run("answer_now")}
      />
      <StripButton
        icon={paused ? Play : Pause}
        name={paused ? "Resume" : "Pause"}
        label={paused ? "Resume listening" : "Pause listening"}
        aria-pressed={paused}
        hint={strip.hint(
          paused ? "Resume listening" : "Pause listening",
          "toggle_pause",
        )}
        floating={floating}
        onClick={() => strip.run("toggle_pause")}
      />
    </>
  );
}

function More({ strip, ...props }: Props & { strip: Strip }) {
  const { floating, collapsed, appearance } = props;
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  const button = (
    <StripButton
      icon={Ellipsis}
      name="More"
      label="More popup actions"
      aria-haspopup="menu"
      aria-expanded={floating ? !!props.menu : open}
      hint="Job notes, dim, move and settings"
      floating={floating}
      {...(floating ? { onClick: () => popupCommand("menu") } : {})}
    />
  );
  if (floating) return button;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{button}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="left"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          // Back to the button after Escape, but not over what an item opened.
          onCloseAutoFocus={(event) => {
            if (chosen.current) event.preventDefault();
            chosen.current = false;
          }}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-popover-content-available-height) w-60",
          )}
        >
          <MoreMenu
            {...strip}
            collapsed={collapsed}
            notes={!!props.view.session?.job}
            detached={false}
            appearance={appearance}
            close={(picked) => {
              chosen.current = picked;
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function PopupToolbar(props: Props) {
  const { floating, menu, collapsed, appearance } = props;
  const strip = useStrip(props);
  if (floating && appearance === "click-through") return <RestoreToolbar />;
  return (
    <>
      <aside
        aria-label="Popup controls"
        role="toolbar"
        aria-orientation="vertical"
        className={cn(
          toolbarVariants({ layout: floating ? "floating" : "docked" }),
          menu === "left" && "order-last",
        )}
      >
        {floating ? <ToolbarGrip /> : null}
        <CallButtons {...props} strip={strip} />
        <div className="min-h-1 flex-1" />
        <StripButton
          icon={Minus}
          name="Hide"
          label="Hide popup"
          hint={strip.hint("Hide the popup", "toggle_popup")}
          floating={floating}
          onClick={() => strip.run("toggle_popup")}
        />
        <More {...props} strip={strip} />
        <StripButton
          look="end"
          icon={CircleStop}
          name="End"
          label="End call"
          hint="End the call and save it"
          floating={floating}
          onClick={() => popupCommand("end")}
        />
      </aside>
      {floating && menu ? (
        <div
          className={cn(
            "min-w-0 flex-1 overflow-y-auto border-(--surface-panel-border)",
            menu === "left" ? "border-r" : "border-l",
          )}
        >
          <MoreMenu
            {...strip}
            collapsed={collapsed}
            notes={!!props.view.session?.job}
            detached
            appearance={appearance}
            close={() => popupCommand("menu")}
          />
        </div>
      ) : null}
    </>
  );
}
