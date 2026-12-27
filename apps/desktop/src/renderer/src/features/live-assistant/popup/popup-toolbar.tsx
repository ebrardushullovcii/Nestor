import {
  Camera,
  CirclePause,
  CirclePlay,
  CircleStop,
  Ellipsis,
  Ghost,
  Minimize2,
} from "lucide-react";
import { Popover } from "radix-ui";
import {
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import type {
  LiveAssistantState,
  LiveHotkeyAction,
  LivePopupView,
} from "@nestor/contracts";
import { cva, type VariantProps } from "class-variance-authority";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { canAnswer } from "../models/answer-route";
import {
  ANSWER_NOW,
  activeShortcut,
  shortcutKeys,
} from "../shared/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";
import { MoreMenu } from "./more-menu";
import { AnswerIcon } from "../questions/answer-button";
import { useBackToQuestion } from "../ask/cursor";
import { answerNowLeads, answerNowLeadsAlone } from "../chat/shown-turns";
import { useLiveValue } from "../state/live-store";
import { StripColumn } from "./strip-window";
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

/** It comes back by itself, so it says when. */
const HIDE_TIP = "Hide popup until the next question or answer";

function More({ strip, names, ...props }: Props & Shown) {
  const { floating, layout, appearance } = props;
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  const back = useBackToQuestion();
  const stealth = appearance === "stealth";
  const button = (
    <StripButton
      icon={stealth ? Ghost : Ellipsis}
      label={stealth ? "More popup actions · Stealth on" : "More popup actions"}
      aria-haspopup="menu"
      aria-expanded={floating ? !!layout?.menu : open}
      tip={stealth ? "Stealth on" : "Notes, hiding and settings"}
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
          tip={HIDE_TIP}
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

// Unusable it is only fainter: a filled square would read as "on".
const FAINT = "disabled:border-transparent disabled:bg-transparent";
// The focus line stays inside: the column has no room for it before the window ends.
const stripButton = cva("[&_svg]:size-4.5 focus-visible:-outline-offset-2", {
  variants: {
    look: {
      main: FAINT,
      /** The main one, while something else is what to press. */
      second: FAINT,
      /** What it opened is still there. */
      quiet: "aria-expanded:bg-accent aria-expanded:text-foreground",
      end: "text-destructive hover:text-destructive",
    },
  },
  defaultVariants: { look: "quiet" },
});

const VARIANT = {
  main: "primary",
  second: "ghost",
  quiet: "ghost",
  end: "ghost",
} as const;

/** One button on the strip: its icon, with its name and shortcut in a tip. */
function StripButton({
  icon: Icon,
  label,
  tip,
  shortcut,
  names,
  look,
  ...props
}: {
  icon: ComponentType<{ className?: string }>;
  /** Its name, read aloud. */
  label: string;
  /** Said instead of the name, when that needs more words. */
  tip?: ReactNode;
  shortcut?: string | undefined;
  /** The floating strip has no room for a tip: pointed at, it shows its names on one side. */
  names: "none" | "left" | "right" | undefined;
} & Pick<VariantProps<typeof stripButton>, "look"> &
  Omit<ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <HintTip
      content={tip ?? label}
      shortcut={shortcut}
      side="left"
      delayDuration={100}
      disabled={!!names || !!props["aria-expanded"]}
    >
      <Button
        type="button"
        size="icon"
        variant={VARIANT[look ?? "quiet"]}
        aria-label={label}
        className={stripButton({ look })}
        {...props}
      >
        <Icon />
        {names === "left" || names === "right" ? (
          <span
            aria-hidden
            className={cn(
              "absolute text-(length:--text-small) whitespace-nowrap text-foreground",
              names === "left" ? "right-full mr-5" : "left-full ml-5",
            )}
          >
            {label}
            {shortcut ? (
              <span className="ml-2 text-xs text-muted-foreground">
                {shortcut}
              </span>
            ) : null}
          </span>
        ) : null}
      </Button>
    </HintTip>
  );
}
