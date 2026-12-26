import {
  Camera,
  CirclePause,
  CirclePlay,
  CircleStop,
  Ellipsis,
  Minimize2,
} from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type {
  LiveAssistantState,
  LiveHotkeyAction,
  LivePopupView,
} from "@nestor/contracts";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { canAnswer } from "../settings/answer-route";
import {
  ANSWER_NOW,
  activeShortcut,
  shortcutKeys,
} from "../settings/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";
import { MoreMenu } from "./more-menu";
import { AnswerIcon } from "../conversation/answer-icon";
import { useBackToQuestion } from "../conversation/cursor";
import {
  answerNowLeads,
  answerNowLeadsAlone,
} from "../conversation/shown-turns";
import { useLiveValue } from "../state/live-store";
import { StripColumn } from "./strip-window";
import { StripButton } from "./strip-button";
import { popupAttempt, popupCommand } from "./popup-view";

type Props = {
  /** The strip is a window of its own. */
  floating: boolean;
  layout: LiveAssistantState["toolbar"];
  view: Pick<LiveViewState, "settings" | "session" | "status" | "ending">;
  appearance: LivePopupView;
};

function useStrip({ view }: Props) {
  const shortcut = (action: LiveHotkeyAction) => activeShortcut(view, action);
  return {
    run: (action: LiveHotkeyAction) =>
      popupAttempt(() => window.nestor.liveAssistant.runAction(action)),
    addScreenshot: () =>
      popupAttempt(() => window.nestor.liveAssistant.addScreenshot()),
    shortcut,
    keys(action: LiveHotkeyAction) {
      const combo = shortcut(action);
      return combo ? shortcutKeys(combo).join(" ") : undefined;
    },
  };
}
type Strip = ReturnType<typeof useStrip>;
type Shown = {
  strip: Strip;
  names: ComponentProps<typeof StripButton>["names"];
};

/** The call: take a picture, get an answer, pause. */
function CallButtons(props: Pick<Props, "view" | "layout"> & Shown) {
  const { strip, names, view } = props;
  const paused = view.session?.status === "paused";
  const alone = !!props.layout?.collapsed;
  const leads = useLiveValue(alone ? answerNowLeadsAlone : answerNowLeads);
  const both = strip.keys("screenshot_and_answer");
  return (
    <>
      <StripButton
        icon={Camera}
        label="Add a screenshot to the chat box"
        tip={both ? <ScreenshotTip keys={both} /> : undefined}
        names={names}
        onClick={strip.addScreenshot}
      />
      <StripButton
        look={leads ? "main" : "second"}
        icon={AnswerIcon}
        label="Answer now"
        tip={ANSWER_NOW}
        shortcut={strip.keys("answer_now")}
        names={names}
        disabled={!canAnswer(view)}
        onClick={() => {
          // An answer nobody sees is no use.
          if (alone) popupCommand("expand");
          strip.run("answer_now");
        }}
      />
      <StripButton
        icon={paused ? CirclePlay : CirclePause}
        label={paused ? "Resume listening" : "Pause listening"}
        aria-pressed={paused}
        shortcut={strip.keys("toggle_pause")}
        names={names}
        onClick={() => strip.run("toggle_pause")}
      />
    </>
  );
}

/** Its shortcut does more than the button, so it says what. */
function ScreenshotTip({ keys }: { keys: string }) {
  return (
    <>
      Add a screenshot to the chat box
      <span className="block text-xs text-muted-foreground">
        {keys} also answers it
      </span>
    </>
  );
}

function More({ strip, names, ...props }: Props & Shown) {
  const { floating, layout, appearance } = props;
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  const back = useBackToQuestion();
  const stealth = appearance === "stealth";
  // Nothing can be clicked in stealth: it closes, and focus stays where it is.
  useEffect(() => {
    if (!stealth || !open) return;
    chosen.current = true;
    setOpen(false);
  }, [stealth, open]);
  const button = (
    <StripButton
      icon={Ellipsis}
      label="More popup actions"
      aria-haspopup="menu"
      aria-expanded={floating ? !!layout?.menu : open}
      tip="Notes, hiding and settings"
      names={names}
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
          data-scroll-gutter="none"
          // Back to the question or the button after Escape, but not over what an item opened.
          onFocus={back.onFocus}
          onCloseAutoFocus={(event) => {
            if (chosen.current) event.preventDefault();
            else back.onCloseAutoFocus(event);
            chosen.current = false;
          }}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-popover-content-available-height) w-64",
          )}
        >
          <MoreMenu
            {...strip}
            collapsed={!!layout?.collapsed}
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
  const { floating, appearance, view } = props;
  const menu = floating ? props.layout?.menu : undefined;
  const strip = useStrip(props);
  const names = floating ? (props.layout?.names ?? "none") : undefined;
  const shown: Shown = { strip, names };
  return (
    <>
      <StripColumn floating={floating} layout={props.layout}>
        <fieldset disabled={!!view.ending} className="contents">
          <CallButtons {...shown} view={view} layout={props.layout} />
        </fieldset>
        <div className="flex-1" />
        <StripButton
          icon={Minimize2}
          label="Hide popup"
          shortcut={strip.keys("toggle_popup")}
          names={names}
          onClick={() => strip.run("toggle_popup")}
        />
        <More {...props} {...shown} />
        <hr className="my-1 w-6 shrink-0 border-(--surface-panel-border)" />
        <StripButton
          look="end"
          icon={CircleStop}
          label="End call"
          tip="End the call and save it"
          names={names}
          disabled={!!view.ending}
          onClick={() => popupCommand("end")}
        />
      </StripColumn>
      {menu ? (
        <div
          className={cn(
            "min-w-0 flex-1 overflow-y-auto border-(--surface-panel-border)",
            menu === "left" ? "border-r" : "border-l",
          )}
        >
          <MoreMenu
            {...strip}
            collapsed={!!props.layout?.collapsed}
            detached
            appearance={appearance}
            close={() => popupCommand("menu")}
          />
        </div>
      ) : null}
    </>
  );
}
