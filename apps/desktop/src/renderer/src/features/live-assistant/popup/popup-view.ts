import { cva } from "class-variance-authority";
import type { LivePopupView } from "@nestor/contracts";

/** Docked beside the answers, or a floating toolbar of its own. */
export const toolbarVariants = cva(
  "flex shrink-0 flex-col items-center gap-1 bg-secondary/50 py-2",
  {
    variants: {
      layout: {
        floating:
          "w-full [@media(max-height:380px)]:gap-0.5 [@media(max-height:380px)]:py-1 [@media(max-height:380px)]:overflow-y-auto [@media(max-height:380px)]:[scrollbar-width:none]",
        docked:
          "w-11 border-l border-(--surface-panel-border) [@media(max-height:360px)]:gap-0.5",
      },
    },
    defaultVariants: { layout: "docked" },
  },
);

export const focusOutline =
  "relative after:absolute after:inset-0 after:rounded-[inherit] after:border-2 after:border-primary after:pointer-events-none";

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
