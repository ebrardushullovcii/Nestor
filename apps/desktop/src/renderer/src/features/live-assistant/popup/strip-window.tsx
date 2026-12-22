import { GripHorizontal, MousePointerClick } from "lucide-react";
import { CallDot } from "../session/call-dot";
import { callStatus } from "../session/hearing";
import { useLiveValue } from "../state/live-store";
import { dragRegion, popupSend } from "./popup-view";

/** Moves the detached strip. */
export function ToolbarGrip() {
  return (
    <div
      aria-hidden
      className="grid h-5 w-full shrink-0 place-items-center text-muted-foreground"
      style={dragRegion}
    >
      <GripHorizontal className="size-4" />
    </div>
  );
}

/** Whether Nestor is listening, while the answers that say so are hidden. */
export function StripStatus() {
  const status = useLiveValue(callStatus);
  return (
    <p
      role="status"
      className="grid shrink-0 justify-items-center gap-1 text-center text-xs leading-4 text-foreground-soft"
    >
      <CallDot status={status} />
      {status}
    </p>
  );
}

/** All that is left to press while clicks go through to the meeting. */
export function RestoreToolbar() {
  return (
    <aside className="flex w-full flex-col items-center gap-3 py-2">
      <ToolbarGrip />
      <button
        type="button"
        aria-label="Turn off click-through"
        className="focus-ring mx-1 flex flex-1 flex-col items-center justify-center gap-3 rounded-lg bg-primary-fill px-2 text-primary-fill-foreground"
        onClick={() => popupSend("restore")}
      >
        <MousePointerClick className="size-5" />
        <span className="text-center text-xs font-semibold">
          Stop clicking through
        </span>
      </button>
    </aside>
  );
}
