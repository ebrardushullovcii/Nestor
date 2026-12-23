import { GripHorizontal, MousePointerClick } from "lucide-react";
import { useRef, type ReactNode } from "react";
import type { LiveAssistantState } from "@nestor/contracts";
import { CallDot } from "../session/call-dot";
import { callStatus } from "../session/hearing";
import { useLiveValue } from "../state/live-store";
import { cn } from "@renderer/lib/utils";
import {
  dragRegion,
  popupCommand,
  popupSend,
  toolbarVariants,
} from "./popup-view";

/** Moves the detached strip. */
function ToolbarGrip() {
  return (
    <div
      aria-hidden
      className="grid h-4 w-full shrink-0 place-items-center text-muted-foreground"
      style={dragRegion}
    >
      <GripHorizontal className="size-4" />
    </div>
  );
}

/** Words up the side of the strip, which is too slim for them across. */
const UPWARDS =
  "rotate-180 whitespace-nowrap [text-orientation:sideways] [writing-mode:vertical-rl]";

/** Whether Nestor is listening, while the answers that say so are hidden. */
function StripStatus() {
  const status = useLiveValue(callStatus);
  return (
    <p
      role="status"
      className="flex shrink-0 flex-col items-center gap-1.5 py-1 text-xs text-foreground-soft"
    >
      <span className={UPWARDS}>{status}</span>
      <CallDot status={status} />
    </p>
  );
}

const POINTED_MS = 300;

/** Resting the pointer on the floating strip shows its names. Passing over it doesn't. */
function usePointed(floating: boolean) {
  const timer = useRef<number>(undefined);
  const stop = () => clearTimeout(timer.current);
  if (!floating) return {};
  return {
    onPointerEnter: () => {
      stop();
      timer.current = window.setTimeout(
        () => popupCommand("names"),
        POINTED_MS,
      );
    },
    onPointerLeave: stop,
  };
}

/** The strip, on its own or beside the answers. Its window can go on beside it, with the menu or the names. */
export function StripColumn(props: {
  floating: boolean;
  layout: LiveAssistantState["toolbar"];
  children: ReactNode;
}) {
  const { floating } = props;
  const { menu, names, collapsed } = props.layout ?? {};
  return (
    <aside
      aria-label="Popup controls"
      role="toolbar"
      aria-orientation="vertical"
      className={cn(
        toolbarVariants({ layout: floating ? "floating" : "docked" }),
        (menu ?? names) === "left" && "order-last ml-auto",
        names && "overflow-visible",
      )}
      {...usePointed(floating)}
    >
      {floating ? <ToolbarGrip /> : null}
      {collapsed ? <StripStatus /> : null}
      {props.children}
    </aside>
  );
}

/** All that is left to press while clicks go through to the meeting. */
export function RestoreToolbar() {
  return (
    <aside
      className={cn(
        toolbarVariants({ layout: "floating" }),
        "items-stretch px-1",
      )}
    >
      <ToolbarGrip />
      <button
        type="button"
        aria-label="Stop clicking through to the meeting"
        className="focus-ring flex flex-1 flex-col items-center justify-center gap-3 rounded-(--radius-button) bg-primary-fill text-primary-fill-foreground hover:bg-(--primary-fill-hover)"
        onClick={() => popupSend("restore")}
      >
        <span className={UPWARDS + " text-sm font-semibold"}>
          Stop clicking through
        </span>
        <MousePointerClick className="size-4.5" />
      </button>
    </aside>
  );
}
