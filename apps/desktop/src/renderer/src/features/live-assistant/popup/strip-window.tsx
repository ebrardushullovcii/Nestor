import { GripHorizontal, MousePointerClick } from "lucide-react";
import { dragRegion } from "./popup-view";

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

/** All that is left to press while clicks go through to the meeting. */
export function RestoreToolbar() {
  return (
    <aside className="flex w-full flex-col items-center gap-3 py-2">
      <ToolbarGrip />
      <button
        type="button"
        aria-label="Turn off click-through"
        className="focus-ring mx-1 flex flex-1 flex-col items-center justify-center gap-3 rounded-lg bg-primary-fill px-2 text-primary-fill-foreground"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => void window.nestor.liveAssistant.setPopupView("restore")}
      >
        <MousePointerClick className="size-5" />
        <span className="text-center text-xs font-semibold">
          Stop clicking through
        </span>
      </button>
    </aside>
  );
}
