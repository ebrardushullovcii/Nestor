import { cva } from "class-variance-authority";
import type { CSSProperties } from "react";
import type { LivePopupCommand, LivePopupView } from "@nestor/contracts";
import { failureText } from "../shell/attempt";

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

const PROBLEM = "popup-problem";

/** Runs a button of the strip or its menu; the popup says when it didn’t work. */
export function popupAttempt(action: () => Promise<unknown>) {
  const say = (detail: string) =>
    window.dispatchEvent(new CustomEvent(PROBLEM, { detail }));
  say("");
  void Promise.resolve()
    .then(action)
    .catch((reason: unknown) => say(failureText(reason)));
}

export function watchPopupProblem(show: (message: string) => void) {
  const receive = (event: Event) => show((event as CustomEvent<string>).detail);
  window.addEventListener(PROBLEM, receive);
  return () => window.removeEventListener(PROBLEM, receive);
}

export const popupSend = (command: LivePopupCommand) =>
  popupAttempt(() => window.nestor.liveAssistant.setPopupView(command));

type ToolbarCommand = Extract<LivePopupCommand, { toolbar: string }>["toolbar"];
export const popupCommand = (toolbar: ToolbarCommand) => popupSend({ toolbar });

export function watchPopupView(setView: (view: LivePopupView) => void) {
  const api = window.nestor.liveAssistant;
  const unsubscribe = api.onPopupView(setView);
  // Only how the window looks; the next change brings it up to date.
  const look = (command: "read" | "restore") =>
    void api.setPopupView(command).catch(() => undefined);
  look("read");
  const restore = (event: KeyboardEvent) => {
    if (event.key === "Escape") look("restore");
  };
  window.addEventListener("keydown", restore, true);
  return () => {
    window.removeEventListener("keydown", restore, true);
    unsubscribe();
  };
}
