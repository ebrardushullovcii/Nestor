import { cva } from "class-variance-authority";
import type { CSSProperties } from "react";
import type { LivePopupCommand, LivePopupView } from "@nestor/contracts";

/** Docked beside the answers, wider where its buttons can be named, or a floating strip of its own. */
export const toolbarVariants = cva(
  "flex shrink-0 flex-col items-stretch gap-1 bg-secondary/50 px-1.5 py-2 [scrollbar-width:none]",
  {
    variants: {
      layout: {
        floating: "w-22 overflow-y-auto",
        docked:
          "w-11 border-l border-(--surface-panel-border) [@media(min-width:400px)_and_(min-height:420px)]:w-22",
      },
    },
    defaultVariants: { layout: "docked" },
  },
);

/** Moves the window by an empty part of it. */
export const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties;

type ToolbarCommand = Extract<LivePopupCommand, { toolbar: string }>["toolbar"];
export const popupCommand = (toolbar: ToolbarCommand) =>
  void window.nestor.liveAssistant.setPopupView({ toolbar });

export function watchPopupView(setView: (view: LivePopupView) => void) {
  const api = window.nestor.liveAssistant;
  const unsubscribe = api.onPopupView(setView);
  void api.setPopupView("read");
  const restore = (event: KeyboardEvent) => {
    if (event.key === "Escape") void api.setPopupView("restore");
  };
  window.addEventListener("keydown", restore, true);
  return () => {
    window.removeEventListener("keydown", restore, true);
    unsubscribe();
  };
}
